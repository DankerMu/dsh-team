import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { waitComposer, waitFor } from '../../scripts/probe-dsh-api-ui.mjs';
import { navigateReady } from '../../scripts/probe-mapped-host.mjs';
import { evaluate } from '../../scripts/probe-permission-ui.mjs';
import { readAgentManifest } from '../src/plugin-catalog/index.ts';

const CODE = 'office-general-disabled-catalog';

/** Runs one step; any failure becomes that step's code, so the case evidence names the step. */
async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    assert.fail(`${CODE}-${name}`);
  }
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
  readonly page: CdpPage;
  /** The browser's error ledger; any entry fails the switch, unfiltered. */
  readonly errors: readonly unknown[];
  /** The employee's container ID as the platform database holds it now. */
  readonly container: () => string;
}

/**
 * The real-model catalog switch, starting from no Agent disabled. Called with the current set it
 * only re-reads the overlay rows; otherwise it leaves the page, saves the catalog, restarts the
 * instance, requires a new container and a preset list without `disabled`, re-reads the overlay
 * and reloads the page. Returns the rows and the container ID the caller keeps.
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
      return { rows: await rows(), containerId };
    await step('page', async () => {
      await io.page.send('Page.navigate', { url: 'about:blank' });
      await waitFor(() => evaluate(io.page, "location.href==='about:blank'"), 10_000, 'blank');
    });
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
    await step('page', async () => {
      await navigateReady(io.page, io.origin, 30_000);
      await waitComposer(io.page, 30_000);
    });
    assert(io.errors.length === 0, `${CODE}-browser`);
    return { rows: overlay, containerId: next };
  };
}
