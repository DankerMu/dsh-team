import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { waitComposer } from '../../scripts/probe-dsh-api-ui.mjs';
import { navigateReady } from '../../scripts/probe-mapped-host.mjs';
import { readAgentManifest } from '../src/plugin-catalog/index.ts';

const CODE = 'office-general-disabled-catalog';
/** The `errorCode` classes evidence may name; every other ledger entry is written as 'other'. */
const ERROR_CLASSES: readonly unknown[] = [
  'error',
  'TypeError',
  'ReferenceError',
  'SyntaxError',
  'net::ERR_ABORTED',
  'net::ERR_CONNECTION_CLOSED',
  'net::ERR_CONNECTION_RESET',
];
/** The viewport the Agent cases need: narrower layouts hide the Session rows. */
const VIEWPORT = { width: 1440, height: 1050, deviceScaleFactor: 1, mobile: false };

/** A browser error ledger as evidence holds it: allow-listed classes, never the entries' text. */
export const browserErrorClasses = (errors: readonly unknown[]) =>
  errors.map((value) =>
    typeof value === 'string' && ERROR_CLASSES.includes(value) ? value : 'other',
  );

/** Fails `-browser` on any ledger entry, unfiltered; the error carries the classified codes. */
function cleanLedger(errors: readonly unknown[]) {
  if (errors.length > 0)
    throw Object.assign(new Error(`${CODE}-browser`), { classes: browserErrorClasses(errors) });
}

/** Runs one step; any failure becomes that step's code, so the case evidence names the step. */
async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    assert.fail(`${CODE}-${name}`);
  }
}

/** A browser page and the error ledger its CDP listeners fill. */
interface CatalogBrowser {
  readonly page: CdpPage;
  readonly errors: readonly unknown[];
}

/** What the real-model provisioning hands the catalog switch. */
export interface CatalogIo {
  readonly base: string;
  readonly origin: string;
  readonly adminCookie: string;
  readonly employee: { readonly id: string; readonly cookie: string };
  readonly gateway: {
    readonly ready: (cookie: string) => Promise<void>;
    readonly rpc: (
      cookie: string,
      method: string,
      args: unknown,
    ) => Promise<Record<string, unknown>>;
  };
  /** The employee's managed overlay file on the host. */
  readonly overlay: string;
  /** The browser in use now and its error ledger; any entry fails the switch, unfiltered. */
  readonly browser: () => CatalogBrowser;
  /** Closes the browser in use (CDP, Chrome, receipt rescue). */
  readonly close: () => Promise<void>;
  /** Opens a new browser on a new profile directory; it is the one in use afterwards. */
  readonly open: () => Promise<CatalogBrowser>;
  /** The employee's container ID as the platform database holds it now. */
  readonly container: () => string;
}

/**
 * The real-model catalog switch, starting from no Agent disabled. Called with the current set it
 * only re-reads the overlay rows; otherwise it requires an empty ledger and closes the browser,
 * saves the catalog, restarts the instance, requires a new container and a preset list without
 * `disabled`, re-reads the overlay and opens a new browser up to the composer, whose ledger must
 * stay empty too: a page reloaded across the restart is what logged errors in real run 1/3.
 * Returns the rows, the container ID the caller keeps and the page in use.
 */
export function agentCatalogSwitch(io: CatalogIo) {
  let current: readonly string[] = [];
  const rows = () =>
    step('overlay', async () => {
      const parsed: unknown = JSON.parse(await readFile(io.overlay, 'utf8'));
      assert(Array.isArray(parsed));
      return parsed as readonly unknown[];
    });
  const admin = (name: string, method: string, path: string, body: unknown) =>
    step(name, async () => {
      const response = await fetch(`${io.base}${path}`, {
        method,
        headers: { cookie: io.adminCookie, origin: io.origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      await response.text();
      return response.status;
    });
  return async (disabled: readonly string[], containerId: string) => {
    if (disabled.length === current.length && disabled.every((id) => current.includes(id)))
      return { rows: await rows(), containerId, page: io.browser().page };
    cleanLedger(io.browser().errors);
    await step('page', io.close);
    const entries = readAgentManifest().agents.map(({ id }) => ({
      id,
      enabled: !disabled.includes(id),
    }));
    const saved = await admin('put', 'PUT', '/_platform/api/admin/agent-catalog', { entries });
    assert(saved === 200, `${CODE}-put`);
    current = [...disabled];
    const restart = `/_platform/api/admin/instances/${io.employee.id}/restart`;
    assert((await admin('restart', 'POST', restart, {})) === 200, `${CODE}-restart`);
    await step('ready', () => io.gateway.ready(io.employee.cookie));
    const next = await step('container', () => Promise.resolve(io.container()));
    assert(next !== containerId, `${CODE}-container`);
    const presets = await step('list', async () => {
      const listed = await io.gateway.rpc(io.employee.cookie, 'agentPresets/list', {});
      assert(Array.isArray(listed.presets));
      return listed.presets.map((preset: unknown) => (preset as Record<string, unknown>).id);
    });
    assert(
      presets.includes('office-general') && !disabled.some((id) => presets.includes(id)),
      `${CODE}-list`,
    );
    const overlay = await rows();
    const opened = await step('page', async () => {
      const browser = await io.open();
      await browser.page.send('Emulation.setDeviceMetricsOverride', VIEWPORT);
      await navigateReady(browser.page, io.origin, 30_000);
      await waitComposer(browser.page, 30_000);
      return browser;
    });
    cleanLedger(opened.errors);
    return { rows: overlay, containerId: next, page: opened.page };
  };
}
