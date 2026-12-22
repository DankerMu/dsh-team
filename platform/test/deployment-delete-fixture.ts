import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { record } from './docker-cleanup.ts';
import { disableEmployee, registerDeploymentEmployee } from './deployment-account-fixture.ts';
import type { Deployment } from './deployment-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

/** The compiled CLI inside the platform container without a terminal, as `exec -T` runs it. */
async function deployedCli(
  lifecycle: UserImageLifecycle,
  deployment: Pick<Deployment, 'compose'>,
  args: readonly string[],
) {
  const command = [...deployment.compose, 'exec', '-T', 'platform', 'node', 'platform/dist/cli.js'];
  // Above the command's own 30s deadline, so a hung deletion fails on its own text first.
  const result = await lifecycle.commandAsync([...command, ...args], 45_000);
  if (result.error !== undefined) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * `admin delete` through `docker compose exec -T` against the running service: a disabled employee
 * that never started is deleted with a null actor and source, an active one is refused and kept,
 * and the entry reached from the host through the published port, with any token, answers exactly
 * like an unknown `/_platform/` path: the published port never counts as this machine.
 */
export async function verifyDeployedDelete(
  lifecycle: UserImageLifecycle,
  deployment: Deployment,
  employee: { readonly email: string },
  admin: { readonly cookie: string },
) {
  const doomed = await registerDeploymentEmployee(
    lifecycle,
    deployment,
    'doomed@deployment.example.test',
  );
  await disableEmployee({ base: deployment.base, cookie: admin.cookie }, doomed.id);
  const read = async (path: string) => {
    const response = await deployment.request(`${deployment.base}/_platform/api/admin/${path}`, {
      headers: { cookie: admin.cookie },
    });
    expect(response.status).toBe(200);
    return record(await response.json());
  };
  const post = async (path: string) => {
    const response = await deployment.request(`${deployment.base}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${'a'.repeat(64)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email: employee.email }),
    });
    return { status: response.status, body: await response.text() };
  };

  const deleted = await deployedCli(lifecycle, deployment, ['admin', 'delete', doomed.email]);
  const refused = await deployedCli(lifecycle, deployment, ['admin', 'delete', employee.email]);
  const published = await post('/_platform/local/account-delete');
  const unknown = await post('/_platform/local/unknown');

  expect(deleted).toEqual({ status: 0, stdout: 'Account deleted\n', stderr: '' });
  expect(refused).toEqual({
    status: 1,
    stdout: '',
    stderr: 'Account must be disabled before deletion\n',
  });
  expect(unknown).toEqual({
    status: 404,
    body: '{"statusCode":404,"error":"Not Found","message":"Not Found"}',
  });
  expect(published).toEqual(unknown);
  // The response schema fixes this shape; only the inspected field is narrowed.
  const accounts = (await read('users?pageSize=100')).items as { email: string }[];
  const emails = accounts.map((item) => item.email);
  expect(emails).toContain(employee.email);
  expect(emails).not.toContain(doomed.email);
  // The response schema fixes this shape; only the inspected fields are narrowed.
  const events = (await read('audit-events?pageSize=100')).items as Record<string, unknown>[];
  expect(
    events
      .filter((event) => event.type === 'account.deleted')
      .map(({ actorEmail, target, sourceAddress }) => ({ actorEmail, target, sourceAddress })),
  ).toEqual([{ actorEmail: null, target: doomed.id, sourceAddress: null }]);
  // The service's token lives in the shared data directory, readable only by its owner.
  expect((await stat(join(deployment.dataDir, 'admin.token'))).mode & 0o777).toBe(0o600);
}
