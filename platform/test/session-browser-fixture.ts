import { writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { writeManagedConfig } from '../src/managed-config/index.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';
import {
  docker,
  parseJsonRecord,
  qualifyHostSession,
  requireStringField,
} from './managed-policy-fixture.ts';
import { runWebStartup, type WebNetwork } from './web-startup-fixture.ts';
import { record } from './docker-cleanup.ts';
import {
  mappedFlags,
  navigateReady,
  openMappedPage,
  type MappedPageHandle,
} from '../../scripts/probe-mapped-host.mjs';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { SEND_BTN } from '../../scripts/probe-dsh-api-ui.mjs';
import { rescueChrome, type BrowserRuntime } from '../../scripts/probe-browser-runtime.mjs';

/**
 * CDP browser steps on a DSH Web start of a user-image home: open a Session from the sidebar, read
 * the notice and English error text, try a send, and the Web and browser lifetimes around them.
 */

type Row = Readonly<Record<string, unknown>>;

// qualifyHostSession's mapped host contract.
const HOST = 'dsh-team-managed.invalid';
export const MS = 30_000;

export async function evaluate(page: CdpPage, expression: string): Promise<unknown> {
  const options = { expression, returnByValue: true, awaitPromise: true };
  const result = record(await page.send('Runtime.evaluate', options));
  if (result.exceptionDetails !== undefined)
    throw new Error(`Browser evaluation failed: ${JSON.stringify(result.exceptionDetails)}`);
  return record(result.result).value;
}

export async function until(check: () => Promise<boolean>, milliseconds: number): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await delay(250);
  }
  return false;
}

export async function capture(page: CdpPage, path: string): Promise<string> {
  const shot = record(await page.send('Page.captureScreenshot', { format: 'png' }));
  if (typeof shot.data !== 'string') throw new Error('Screenshot returned no data');
  writeFileSync(path, Buffer.from(shot.data, 'base64'));
  return path;
}

/** Physical click at the element's centre, as an employee's pointer would land. */
async function click(page: CdpPage, selector: string): Promise<void> {
  const point = record(
    await evaluate(
      page,
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return {}; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    ),
  );
  if (typeof point.x !== 'number' || typeof point.y !== 'number')
    throw new Error(`No click target ${selector}`);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point });
}

/** Opens the Session from the sidebar and waits until its recorded turns render. */
export async function openSession(page: CdpPage, sessionId: string): Promise<true> {
  const row = `[data-row-key="session:${sessionId}"]`;
  const expand = `document.querySelectorAll('[data-row-key^="workspace:"][aria-expanded="false"]').forEach((el) => el.click())`;
  const listed = await until(async () => {
    await evaluate(page, expand);
    return (
      (await evaluate(page, `Boolean(document.querySelector(${JSON.stringify(row)}))`)) === true
    );
  }, MS);
  if (!listed) throw new Error('timed out waiting for the Session row');
  await click(page, row);
  const turns = `[data-conversation-session="${sessionId}"] [data-chat-turn]`;
  const rendered = await until(
    async () =>
      (await evaluate(page, `Boolean(document.querySelector(${JSON.stringify(turns)}))`)) === true,
    MS,
  );
  if (!rendered) throw new Error('timed out waiting for the Session history to render');
  return true;
}

/** Notice and English error text as rendered text, attributes (placeholders) and script-free DOM. */
export const domFacts = (page: CdpPage, notice: string, english: readonly string[]) =>
  evaluate(
    page,
    `(() => {
  const notice = ${JSON.stringify(notice)}, english = ${JSON.stringify(english)};
  const text = document.body.innerText;
  const attrs = [...document.querySelectorAll('[placeholder],[aria-placeholder],[data-placeholder],[aria-label],[title]')]
    .flatMap((el) => ['placeholder', 'aria-placeholder', 'data-placeholder', 'aria-label', 'title'].map((name) => el.getAttribute(name) ?? ''));
  const body = document.body.cloneNode(true);
  body.querySelectorAll('script,style').forEach((el) => el.remove());
  const html = body.outerHTML;
  const seen = (value) => text.includes(value) || attrs.some((attr) => attr.includes(value)) || html.includes(value);
  return {
    notice: { innerText: text.includes(notice), attribute: attrs.some((attr) => attr.includes(notice)), html: html.includes(notice) },
    english: english.filter(seen),
    lines: text.split('\\n').map((line) => line.trim()).filter((line) => line.includes(notice) || /gateway\\/|agent-preset|resume failed|Unknown agent preset/.test(line)),
  };
})()`,
  );

/** Types into the composer and presses Send when the UI lets an employee do so. */
export async function sendAttempt(page: CdpPage): Promise<{ typed: boolean; clicked: boolean }> {
  const focused = await evaluate(
    page,
    `(() => { const el = document.querySelector('[contenteditable="true"]'); if (!el || el.closest('[inert]')) return false; el.focus(); return true; })()`,
  );
  if (focused !== true) return { typed: false, clicked: false };
  await page.send('Input.insertText', { text: 'agent-disable-probe browser send' });
  const enabled = `(() => { const el = document.querySelector(${JSON.stringify(SEND_BTN)}); return Boolean(el && !el.disabled && !el.closest('[inert]')); })()`;
  if (!(await until(async () => (await evaluate(page, enabled)) === true, 5000)))
    return { typed: true, clicked: false };
  await click(page, SEND_BTN);
  return { typed: true, clicked: true };
}

export const consoleErrors = (browser: MappedPageHandle) =>
  browser.errors.map((error) => (typeof error === 'string' ? error : JSON.stringify(error)));

/** One DSH Web start of `rows` on the lifecycle's home; its container is stopped afterwards (④). */
export async function withWeb<T>(
  lifecycle: UserImageLifecycle,
  container: string,
  network: WebNetwork,
  rows: readonly Row[],
  user: string,
  use: (origin: string, cookie: string) => Promise<T>,
): Promise<T> {
  const overlay = await writeManagedConfig(lifecycle.overlayDirectory, user, JSON.stringify(rows));
  lifecycle.registerContainer(container);
  try {
    const startup = parseJsonRecord(
      await runWebStartup(lifecycle.command, {
        container,
        imageId: lifecycle.imageId,
        runId: lifecycle.runId,
        stateVolume: lifecycle.stateVolume,
        workVolume: lifecycle.workVolume,
        overlay,
        seccomp: lifecycle.seccomp,
        network,
        trustedHost: HOST,
        env: { DSH_TEAM_TEST_KEY: 'owned-nonsecret', DSH_TELEMETRY_DISABLED: '1' },
      }),
    );
    if (typeof startup.hostPort !== 'number') throw new Error('Web startup reported no port');
    const logs = docker(lifecycle.command, ['logs', container]);
    const announced = requireStringField(startup, 'announcedHost');
    const { origin, cookie } = await qualifyHostSession(startup.hostPort, logs, announced);
    return await use(origin, cookie);
  } finally {
    // Only the DSH process stops here; the lifecycle removes the registered container.
    lifecycle.command(['stop', '--time', '10', container], 30_000);
  }
}

/** Browser on the isolated runtime; closed in permission-browser-fixture's finally order (④). */
export async function withBrowser<T>(
  runtime: BrowserRuntime,
  origin: string,
  cookie: string,
  use: (browser: MappedPageHandle) => Promise<T>,
): Promise<T> {
  const profile = await mkdtemp(join(tmpdir(), 'agent-disable-probe-'));
  let browser: MappedPageHandle | undefined;
  try {
    browser = await openMappedPage({
      origin,
      cookie,
      extraFlags: mappedFlags(HOST),
      composition: true,
      runtime,
      profile: join(profile, 'profile'),
      receiptFile: join(profile, 'chrome.receipt.json'),
    });
    await browser.page.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1050,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await navigateReady(browser.page, origin, MS);
    return await use(browser);
  } finally {
    try {
      if (browser !== undefined) {
        try {
          browser.page.close();
        } finally {
          await browser.chrome.stop();
        }
      }
    } finally {
      await rescueChrome(join(profile, 'chrome.receipt.json'));
      await rm(profile, { recursive: true, force: true });
    }
  }
}
