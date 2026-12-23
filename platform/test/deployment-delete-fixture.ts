import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { record } from './docker-cleanup.ts';
import { disableEmployee, registerDeploymentEmployee } from './deployment-account-fixture.ts';
import type { Deployment } from './deployment-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

const CLI = ['exec', '-T', 'platform', 'node', 'platform/dist/cli.js', 'admin', 'delete'];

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

  // Above the command's own 30s deadline, so a hung deletion fails on its own deadline first.
  const deleted = await lifecycle.commandAsync(
    [...deployment.compose, ...CLI, doomed.email],
    45_000,
  );
  // Exit 1 is declared so custody settles this submission; the effects below prove the refusal.
  // The bounded boundary projects any nonzero compose result to its closed failure category, so
  // the command's own sentence is not observable here; `pnpm test:cli` covers that fixed text.
  const refused = lifecycle.command([...deployment.compose, ...CLI, employee.email], 45_000, 1);
  const published = await post('/_platform/local/account-delete');
  const unknown = await post('/_platform/local/unknown');

  // An exit-0 result is returned unprojected; compose's own warnings may share stderr.
  expect({ status: deleted.status, stdout: deleted.stdout }).toEqual({
    status: 0,
    stdout: 'Account deleted\n',
  });
  expect(refused).toEqual({
    status: 1,
    stdout: '',
    stderr: 'Web Docker operation failed\ncompose-failure: unknown',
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
