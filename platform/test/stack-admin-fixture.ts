/** The platform's administrator API, as the stack lanes drive it over HTTP. */
export const ADMIN = '/_platform/api/admin';

export type Admin = Readonly<Record<'base' | 'cookie', string>>;
type InstanceRow = Readonly<{ email: string; status: string; lastStartedAt: number | null }>;

/** One administrator request; a non-200 answer throws with the method, path and status only. */
export async function request<T>(
  { base, cookie }: Admin,
  method: string,
  path: string,
  body?: unknown,
) {
  const sent = body === undefined ? {} : { origin: base, 'content-type': 'application/json' };
  const response = await fetch(`${base}${path}`, {
    ...{ method, headers: { cookie, ...sent } },
    body: body === undefined ? null : JSON.stringify(body),
  });
  if (response.status !== 200) {
    await response.arrayBuffer();
    throw new Error(`Administrator ${method} ${path} answered ${String(response.status)}`);
  }
  // The platform's JSON crosses an HTTP boundary; callers assert each field they consume.
  return (await response.json()) as T;
}

/** `email`'s one row in the administrator's instance list. */
export async function instanceRow(admin: Admin, email: string) {
  const { items } = await request<{ items: InstanceRow[] }>(admin, 'GET', `${ADMIN}/instances`);
  const rows = items.filter((row) => row.email === email);
  const [row] = rows;
  if (row === undefined || rows.length > 1)
    throw new Error(`${email} has ${String(rows.length)} instance rows`);
  return row;
}
