import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { DatabaseHandle } from '../src/db/index.ts';
import {
  expectNoBrowserStorage,
  expectViewportLayout,
  observeAccountUi,
  withAccountUiRouteCleanup,
} from './account-ui-fixture.ts';
import {
  ADMIN_UI_PASSWORD,
  expectAuditUnchanged,
  expectPlatformLogin,
  failAdminList,
  holdAdminList,
  observeAuditUi,
  readAuditSnapshot,
  withAdminUi,
} from './admin-ui-fixture.ts';

const PAGE = '/_platform/admin/agents';
const HINT = '修改在每个实例下次启动时生效；保存不会重启正在运行的实例。';
const SAVED = '已保存，实例下次启动时生效。';
const COUNT = '保存时运行中的实例数：0（非实时统计）。';
const LOAD_FAILED = 'Agent 目录加载失败，请重试。';
const SAVE_FAILED = '保存失败，请重试。';
const AUDIT = 'agent-catalog.updated';

interface ManifestAgent {
  id: string;
  name: string;
  description: string;
  version: string;
  disableable: boolean;
}
async function readManifest(): Promise<ManifestAgent[]> {
  // The shipped image manifest is the independent source of truth for the displayed rows.
  const file = new URL('../../plugins/office-agents/agents.json', import.meta.url);
  const parsed = JSON.parse(await readFile(file, 'utf8')) as { agents: ManifestAgent[] };
  return parsed.agents;
}
function find(agents: ManifestAgent[], id: string): ManifestAgent {
  const agent = agents.find((candidate) => candidate.id === id);
  if (agent === undefined) throw new Error(`Manifest lacks ${id}`);
  return agent;
}
function observeAgents(page: Page, testInfo: Parameters<typeof observeAccountUi>[1], base: string) {
  const api = `${base}/_platform/api/admin/agent-catalog`;
  return { api, ...observeAccountUi(page, testInfo, base, [api]) };
}
function readRows(database: DatabaseHandle): unknown[] {
  return database.prepare('SELECT agent_id, enabled FROM agent_settings ORDER BY rowid').all();
}
function statusLine(page: Page) {
  return page.locator('#agents-status');
}
function catalog(page: Page) {
  return page.getByRole('form', { name: '办公 Agent', exact: true });
}
function toggle(page: Page, agent: ManifestAgent) {
  return page.getByLabel(`${agent.name} 的启用状态`, { exact: true });
}
async function save(page: Page, url: string) {
  const response = page.waitForResponse(
    (candidate) => candidate.url() === url && candidate.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: '保存 Agent 目录', exact: true }).click();
  return response;
}
async function expectNoCatalog(page: Page): Promise<void> {
  await expect(page.locator('form')).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(HINT);
  await expect(page.locator('body')).not.toContainText('office-general');
}

test('administrator sees the image manifest and disables 演示文稿 through the real API', async ({
  page,
  playwright,
}, testInfo) => {
  const agents = await readManifest();
  const slides = find(agents, 'office-slides');
  await withAdminUi(playwright, page, async ({ baseUrl, database, admin }) => {
    const observed = observeAgents(page, testInfo, baseUrl);
    const entry = await page.goto(`${baseUrl}${PAGE}`);
    expect(entry?.status()).toBe(200);
    await expect(page.getByText(HINT, { exact: true })).toBeVisible();
    await expect(page.locator('a[aria-current="page"]')).toHaveText('Agent 目录');
    const rows = catalog(page).locator('tbody tr');
    expect(agents.length).toBe(10);
    await expect(rows).toHaveCount(agents.length);
    for (const [index, agent] of agents.entries()) {
      const cells = rows.nth(index).locator('td');
      await expect(cells.nth(0)).toHaveText(agent.name);
      await expect(cells.nth(1)).toHaveText(agent.id);
      await expect(cells.nth(2)).toHaveText(agent.description);
      await expect(cells.nth(3)).toHaveText(agent.version);
      await expect(cells.nth(3).locator('input')).toHaveCount(0);
      await expect(toggle(page, agent)).toBeChecked();
      if (agent.disableable) {
        await expect(toggle(page, agent)).toBeEnabled();
        await expect(cells.nth(4)).toHaveText('');
      } else {
        await expect(toggle(page, agent)).toBeDisabled();
        await expect(cells.nth(4)).toHaveText('不可停用');
      }
    }
    expect(agents.filter((agent) => !agent.disableable).map((agent) => agent.id)).toEqual([
      'office-general',
    ]);
    expect(readRows(database)).toEqual([]);
    await observed.screenshot('admin-agents-ready');
    await expectViewportLayout(page, observed.screenshot, 'glass-admin-agents', async () => {
      await expect(catalog(page)).toBeVisible();
      await expect(toggle(page, slides)).toBeVisible();
    });

    await toggle(page, slides).uncheck();
    const saved = await save(page, observed.api);
    expect(saved.status()).toBe(200);
    const enabled = (agent: ManifestAgent) => agent.id !== slides.id;
    expect(saved.request().postDataJSON()).toEqual({
      entries: agents.map((agent) => ({ id: agent.id, enabled: enabled(agent) })),
    });
    expect(await saved.json()).toEqual({
      entries: agents.map(({ id, name, description, version, disableable }) => ({
        id,
        name,
        description,
        version,
        disableable,
        enabled: id !== slides.id,
      })),
      runningInstances: 0,
    });
    expect(readRows(database)).toEqual(
      agents.map((agent) => ({ agent_id: agent.id, enabled: enabled(agent) ? 1 : 0 })),
    );
    expect(
      database
        .prepare(
          'SELECT details, actor_email, target_email, target FROM audit_events WHERE event_type=?',
        )
        .all(AUDIT),
    ).toEqual([{ details: '{}', actor_email: admin.email, target_email: null, target: null }]);
    await expect(statusLine(page)).toHaveText(SAVED);
    await expect(page.getByText(COUNT, { exact: true })).toBeVisible();
    await expect(toggle(page, slides)).not.toBeChecked();
    await observed.screenshot('admin-agents-saved');

    await page.reload();
    await expect(rows).toHaveCount(agents.length);
    for (const agent of agents)
      if (enabled(agent)) await expect(toggle(page, agent)).toBeChecked();
      else await expect(toggle(page, agent)).not.toBeChecked();
    await expect(page.getByText(COUNT, { exact: true })).toHaveCount(0);
    await observed.screenshot('admin-agents-reloaded');
    await expectNoBrowserStorage(page);
    expect(observed.otherMutations).toEqual([]);
    observed.expectHealthy([]);
  });
});

test('a direct request cannot disable 综合办公 and the page keeps its switch locked', async ({
  page,
  playwright,
}, testInfo) => {
  const agents = await readManifest();
  await withAdminUi(playwright, page, async ({ baseUrl, database }) => {
    const observed = observeAgents(page, testInfo, baseUrl);
    await page.goto(`${baseUrl}${PAGE}`);
    const general = find(agents, 'office-general');
    await expect(toggle(page, general)).toBeDisabled();
    const rows = readRows(database);
    const audits = readAuditSnapshot(database);
    // Every manifest id exactly once, so only the lock rule can reject the body.
    const rejected = await page.context().request.put(observed.api, {
      headers: { Origin: baseUrl },
      data: { entries: agents.map(({ id }) => ({ id, enabled: id !== general.id })) },
    });
    expect(rejected.status()).toBe(400);
    expect(readRows(database)).toEqual(rows);
    expectAuditUnchanged(database, audits);
    await page.reload();
    await expect(toggle(page, general)).toBeChecked();
    await expect(toggle(page, general)).toBeDisabled();
    await expect(page.getByText('不可停用', { exact: true })).toHaveCount(1);
    expect(observed.actionRequests.every((request) => request.method === 'GET')).toBe(true);
    observed.expectHealthy([]);
  });
});

test('loading holds a real read and one controlled failure retries the real API', async ({
  page,
  playwright,
}, testInfo) => {
  await withAdminUi(playwright, page, async ({ baseUrl }) => {
    const observed = observeAgents(page, testInfo, baseUrl);
    await withAccountUiRouteCleanup(page, async (release) => {
      const held = await holdAdminList(page, observed.api, release.promise);
      const entry = await page.goto(`${baseUrl}${PAGE}`, { waitUntil: 'domcontentloaded' });
      expect(entry?.status()).toBe(200);
      await held.promise;
      await expect(page.getByRole('status')).toHaveText('加载中…');
      await expectNoCatalog(page);
      await expect(page.getByRole('button')).toHaveCount(0);
      await observed.screenshot('admin-agents-loading');
      release.resolve(undefined);
      await expect(catalog(page)).toBeVisible();
    });
    await withAccountUiRouteCleanup(page, async () => {
      await failAdminList(page, observed.api, 'private-agents-diagnostic');
      await page.reload({ waitUntil: 'networkidle' });
      await expect(page.getByRole('alert')).toHaveText(LOAD_FAILED);
      await expectNoCatalog(page);
      await expect(page.locator('body')).not.toContainText('private-agents-diagnostic');
      await observed.screenshot('admin-agents-failed');
      await page.getByRole('button', { name: '重试', exact: true }).click();
      await expect(catalog(page)).toBeVisible();
    });
    await expectNoBrowserStorage(page);
    expect(observed.actionRequests.every((request) => request.method === 'GET')).toBe(true);
    observed.expectHealthy([{ url: observed.api, status: 500 }]);
  });
});

test('a failed save keeps the selection and leaves settings and audits unchanged', async ({
  page,
  playwright,
}, testInfo) => {
  const agents = await readManifest();
  const writer = find(agents, 'office-writer');
  await withAdminUi(playwright, page, async ({ baseUrl, database }) => {
    const observed = observeAgents(page, testInfo, baseUrl);
    await page.goto(`${baseUrl}${PAGE}`);
    await expect(toggle(page, writer)).toBeChecked();
    const rows = readRows(database);
    const audits = readAuditSnapshot(database);
    await withAccountUiRouteCleanup(page, async () => {
      // Installed after the read settled, so only the PUT can reach this route.
      await failAdminList(page, observed.api, 'private-agents-diagnostic');
      await toggle(page, writer).uncheck();
      const failed = await save(page, observed.api);
      expect(failed.status()).toBe(500);
      await expect(page.getByRole('alert')).toHaveText(SAVE_FAILED);
    });
    await expect(toggle(page, writer)).not.toBeChecked();
    await expect(page.getByRole('button', { name: '保存 Agent 目录', exact: true })).toBeEnabled();
    await expect(page.getByText(COUNT, { exact: true })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('private-agents-diagnostic');
    await observed.screenshot('admin-agents-save-failed');
    expect(readRows(database)).toEqual(rows);
    expectAuditUnchanged(database, audits);
    expect(observed.actionRequests.filter((request) => request.method === 'PUT')).toEqual([
      { url: observed.api, method: 'PUT' },
    ]);
    observed.expectHealthy([{ url: observed.api, status: 500 }]);
  });
});

for (const status of [401, 403]) {
  test(`entry authority rejection ${String(status)} shows no catalog`, async ({
    page,
    playwright,
  }, testInfo) => {
    await withAdminUi(playwright, page, async ({ baseUrl, target }) => {
      const observed = observeAgents(page, testInfo, baseUrl);
      const context = page.context().request;
      if (status === 401) {
        const logout = await context.post(`${baseUrl}/_platform/api/logout`, {
          headers: { Origin: baseUrl },
          data: {},
        });
        expect(logout.status()).toBe(204);
      } else {
        const login = await context.post(`${baseUrl}/_platform/api/login`, {
          headers: { Origin: baseUrl },
          data: { email: target.email, password: ADMIN_UI_PASSWORD },
        });
        expect(login.status()).toBe(200);
      }
      const entry = await page.goto(`${baseUrl}${PAGE}`, { waitUntil: 'networkidle' });
      expect(entry?.status()).toBe(200);
      if (status === 401) await expectPlatformLogin(page, baseUrl);
      else {
        await expect(page.getByRole('alert')).toHaveText('无权限');
        await expectNoCatalog(page);
        await expect(page.getByRole('button')).toHaveCount(0);
      }
      await observed.screenshot(`admin-agents-entry-${String(status)}`);
      expect(observed.actionResponses).toEqual([{ url: observed.api, status }]);
      expect(observed.otherMutations).toEqual([]);
      await expectNoBrowserStorage(page);
      observed.expectHealthy([{ url: observed.api, status }]);
    });
  });
}

test('the audit filter names the agent catalog event', async ({ page, playwright }, testInfo) => {
  await withAdminUi(playwright, page, async ({ baseUrl }) => {
    const observed = observeAuditUi(page, testInfo, baseUrl);
    await page.goto(`${baseUrl}/_platform/admin/audit`, { waitUntil: 'networkidle' });
    const options = await page
      .getByLabel('事件类型', { exact: true })
      .locator('option')
      .allTextContents();
    expect(options).toContain('修改 Agent 目录');
    expect(observed.otherMutations).toEqual([]);
    observed.expectHealthy([]);
  });
});
