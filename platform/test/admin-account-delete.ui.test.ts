import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import type { DatabaseHandle } from '../src/db/index.ts';
import { observeAccountUi } from './account-ui-fixture.ts';
import { readAuditSnapshot, withAdminUi } from './admin-ui-fixture.ts';
import { startupUnixOwnerFixture, type StartupDaemon } from './container-start-fixture.ts';

const PAGE = '/_platform/admin';
const LIST = '/_platform/api/admin/users?page=1&pageSize=20';

/** Two labelled volumes and an endpoint-free owned bridge, as a stopped instance leaves them. */
function seedResources(daemon: StartupDaemon, userId: string): void {
  for (const kind of ['home', 'work']) {
    const name = `dsh-team-${kind}-${userId}`;
    daemon.volumes.set(name, { Name: name, Labels: { 'dsh-team.user': userId } });
  }
  daemon.reply({
    method: 'POST',
    path: '/networks/create',
    body: {
      Name: `dsh-team-net-${userId}`,
      Driver: 'bridge',
      Labels: { 'dsh-team.user': userId },
      IPAM: { Driver: 'default', Config: [{ Subnet: '172.30.0.0/28' }] },
    },
  });
}

function dockerResources(daemon: StartupDaemon, userId: string) {
  return {
    volumes: [...daemon.volumes.keys()].filter((name) => name.endsWith(userId)),
    networks: [...daemon.networks.values()]
      .filter(({ Name }) => Name.endsWith(userId))
      .map(({ Name }) => Name),
  };
}

function accountRows(database: DatabaseHandle, userId: string) {
  return {
    user: database.prepare('SELECT * FROM users WHERE id=?').get(userId),
    instance: database.prepare('SELECT * FROM instances WHERE user_id=?').get(userId),
  };
}

test('deletion needs the typed email: mismatch, Enter, Escape and cancel send nothing, then a real delete removes the employee', async ({
  page,
  playwright,
}, testInfo) => {
  const engine = await startupUnixOwnerFixture({
    rootPrefix: 'dsh-account-delete-ui-',
    users: {},
    userImage: 'dsh-team-user:local',
    subnetPool: '172.30.0.0/16',
    transport: { upstreamMode: 'published-loopback', platformContainerName: 'dsh-team-platform' },
  });
  try {
    await withAdminUi(
      playwright,
      page,
      async ({ baseUrl, database, admin, target }) => {
        database.prepare("UPDATE users SET status='disabled' WHERE id=?").run(target.id);
        database
          .prepare("INSERT INTO instances(user_id,status,container_id) VALUES (?,'stopped',NULL)")
          .run(target.id);
        seedResources(engine.daemon, target.id);
        const listUrl = `${baseUrl}${LIST}`;
        const deleteUrl = `${baseUrl}/_platform/api/admin/users/${target.id}`;
        const observed = observeAccountUi(page, testInfo, baseUrl, [listUrl, deleteUrl]);
        const targetRow = page.getByRole('row').filter({ hasText: target.email });
        const adminRow = page.getByRole('row').filter({ hasText: admin.email });
        const emailInput = page.getByLabel('账号邮箱');
        const submit = page.getByRole('button', { name: '确认', exact: true });
        await page.goto(`${baseUrl}${PAGE}`, { waitUntil: 'networkidle' });
        await expect(targetRow).toContainText('已禁用');
        await expect(adminRow).toContainText('已启用');
        await expect(adminRow.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);
        const resources = dockerResources(engine.daemon, target.id);
        expect(resources).toEqual({
          volumes: [`dsh-team-home-${target.id}`, `dsh-team-work-${target.id}`],
          networks: [`dsh-team-net-${target.id}`],
        });
        const rows = accountRows(database, target.id);
        const audit = readAuditSnapshot(database);

        await targetRow.getByRole('button', { name: '删除', exact: true }).click();
        await expect(page.getByRole('dialog')).toContainText(target.email);
        await expect(page.getByRole('dialog')).toContainText('文件和 Session');
        await expect(page.getByRole('dialog')).toContainText('不可恢复');
        await expect(emailInput).toBeFocused();
        await emailInput.fill('other-browser@example.com');
        await expect(submit).toBeDisabled();
        await emailInput.press('Enter');
        await expect(page.getByRole('dialog')).toBeVisible();
        await observed.screenshot('admin-delete-mismatch');
        await emailInput.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await targetRow.getByRole('button', { name: '删除', exact: true }).click();
        await expect(emailInput).toHaveValue('');
        await emailInput.fill(target.email.slice(0, -1));
        await expect(submit).toBeDisabled();
        await page.getByRole('button', { name: '取消', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(observed.actionRequests).toEqual([{ url: listUrl, method: 'GET' }]);
        expect(dockerResources(engine.daemon, target.id)).toEqual(resources);
        expect(accountRows(database, target.id)).toEqual(rows);
        expect(readAuditSnapshot(database)).toEqual(audit);

        const typed = `  ${target.email.toUpperCase()} `;
        await targetRow.getByRole('button', { name: '删除', exact: true }).click();
        await emailInput.fill(typed);
        await expect(submit).toBeEnabled();
        await observed.screenshot('admin-delete-confirmation');
        const reloaded = page.waitForResponse(
          (response) => response.url() === listUrl && response.request().method() === 'GET',
        );
        const [deleted] = await Promise.all([
          page.waitForResponse((response) => response.url() === deleteUrl),
          submit.click(),
        ]);

        expect(deleted.status()).toBe(200);
        expect(deleted.request().method()).toBe('DELETE');
        expect(deleted.request().postDataJSON()).toEqual({ email: typed.trim() });
        expect(await deleted.json()).toEqual({ id: target.id });
        expect((await reloaded).status()).toBe(200);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(targetRow).toHaveCount(0);
        await expect(adminRow).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(0);
        expect(dockerResources(engine.daemon, target.id)).toEqual({ volumes: [], networks: [] });
        expect(accountRows(database, target.id)).toEqual({ user: undefined, instance: undefined });
        expect(readAuditSnapshot(database)).toHaveLength(audit.length + 1);
        expect(
          database
            .prepare(
              "SELECT actor_email,target_email,target,details FROM audit_events WHERE event_type='account.deleted'",
            )
            .all(),
        ).toEqual([
          {
            actor_email: admin.email,
            target_email: 'e***@example.com',
            target: target.id,
            details: '{}',
          },
        ]);
        expect(observed.actionRequests).toEqual([
          { url: listUrl, method: 'GET' },
          { url: deleteUrl, method: 'DELETE' },
          { url: listUrl, method: 'GET' },
        ]);
        expect(observed.otherMutations).toEqual([]);
        await observed.screenshot('admin-account-deleted');
        observed.expectHealthy([]);
      },
      { canonicalInstanceService: true, dockerSocketPath: join(engine.root, 'engine.sock') },
    );
  } finally {
    await engine.close();
  }
});

test('a target re-enabled while the dialog is open answers 409 not-disabled and the reload shows it active', async ({
  page,
  playwright,
}, testInfo) => {
  await withAdminUi(
    playwright,
    page,
    async ({ baseUrl, database, target }) => {
      database.prepare("UPDATE users SET status='disabled' WHERE id=?").run(target.id);
      const listUrl = `${baseUrl}${LIST}`;
      const deleteUrl = `${baseUrl}/_platform/api/admin/users/${target.id}`;
      const observed = observeAccountUi(page, testInfo, baseUrl, [listUrl, deleteUrl]);
      const targetRow = page.getByRole('row').filter({ hasText: target.email });
      await page.goto(`${baseUrl}${PAGE}`, { waitUntil: 'networkidle' });
      await targetRow.getByRole('button', { name: '删除', exact: true }).click();
      await page.getByLabel('账号邮箱').fill(target.email);
      database.prepare("UPDATE users SET status='active' WHERE id=?").run(target.id);
      const audit = readAuditSnapshot(database);

      const reloaded = page.waitForResponse(
        (response) => response.url() === listUrl && response.request().method() === 'GET',
      );
      const [rejected] = await Promise.all([
        page.waitForResponse((response) => response.url() === deleteUrl),
        page.getByRole('button', { name: '确认', exact: true }).click(),
      ]);

      expect(rejected.status()).toBe(409);
      expect((await rejected.json()) as unknown).toMatchObject({ reason: 'not-disabled' });
      expect((await reloaded).status()).toBe(200);
      await expect(page.getByRole('alert')).toHaveText('账号已被重新启用，请先禁用。');
      await expect(targetRow).toContainText('已启用');
      await expect(targetRow.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);
      expect(database.prepare('SELECT status FROM users WHERE id=?').get(target.id)).toEqual({
        status: 'active',
      });
      expect(readAuditSnapshot(database)).toEqual(audit);
      expect(observed.actionRequests).toEqual([
        { url: listUrl, method: 'GET' },
        { url: deleteUrl, method: 'DELETE' },
        { url: listUrl, method: 'GET' },
      ]);
      expect(observed.otherMutations).toEqual([]);
      await observed.screenshot('admin-delete-rejected');
      observed.expectHealthy([{ url: deleteUrl, status: 409 }]);
    },
    { canonicalInstanceService: true },
  );
});
