// @vitest-environment jsdom

import { act } from 'react';
import { expect, it, vi } from 'vitest';
import {
  button,
  click,
  createJsonReceipt,
  draft,
  element,
  renderSettledAccountPage,
  settle,
} from '../test/account-dom-fixture.tsx';
import { AdminPage } from './admin-page.tsx';

const ACTIVE = {
  id: 'abcdefghijkl',
  email: 'employee@example.com',
  role: 'employee',
  status: 'active',
  createdAt: 1_700_000_000_000,
};
const DISABLED = {
  id: 'mnopqrstuvwx',
  email: 'disabled@example.com',
  role: 'employee',
  status: 'disabled',
  createdAt: 1_700_000_000_001,
};
const LIST = { items: [ACTIVE, DISABLED], page: 1, pageSize: 20, total: 2 };
const AFTER = { items: [ACTIVE], page: 1, pageSize: 20, total: 1 };
const DELETE_URL = '/_platform/api/admin/users/mnopqrstuvwx';
const LIST_URL = '/_platform/api/admin/users?page=1&pageSize=20';
const GENERIC = '操作失败，状态可能已变更；请查看刷新后的账号状态，再决定是否重试。';
// Written from the task fixture, independently of the page's own reason table.
const REASONS = [
  ['self', '不能删除自己'],
  ['last-administrator', '不能删除最后一个管理员'],
  ['not-disabled', '账号已被重新启用，请先禁用'],
  ['instance-active', '实例仍在运行或仍保留容器，请等实例停止后重试'],
  ['creation-attempt', '实例创建尚未结束，请稍后重试'],
  ['email-unredactable', '该邮箱过长，暂不支持删除'],
  ['lifecycle-unsettled', '实例操作进行中，请稍后重试'],
  ['owner-mismatch', '员工卷或网络的归属异常，请联系维护者'],
  ['container-present', '员工容器仍然存在，请稍后重试'],
  ['network-endpoints', '员工网络仍在使用'],
  ['operation-in-progress', '该账号有操作正在进行，请稍后重试'],
] as const;

const receipt = createJsonReceipt(LIST);
function conflict(body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 409 });
}
async function dispatchSubmit(view: HTMLDivElement): Promise<void> {
  await act(async () => {
    element(view, 'dialog form', HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
  });
}
async function ready(...responses: (Response | Promise<Response>)[]) {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(receipt());
  for (const response of responses) request.mockReturnValueOnce(Promise.resolve(response));
  request.mockResolvedValue(receipt(AFTER));
  return renderSettledAccountPage(<AdminPage />, '/_platform/admin', request);
}
async function openDelete(view: HTMLDivElement, typed?: string): Promise<void> {
  await click(view, '删除');
  if (typed !== undefined) await draft(view, '#delete-email', typed);
}
function deleteCalls(request: ReturnType<typeof vi.fn<typeof fetch>>) {
  return request.mock.calls.filter(([, init]) => init?.method === 'DELETE');
}
function alertText(view: HTMLDivElement): string | null | undefined {
  return view.querySelector('[role="alert"]')?.textContent;
}
async function deleteWith(...responses: (Response | Promise<Response>)[]) {
  const rendered = await ready(...responses);
  await openDelete(rendered.view, DISABLED.email);
  await dispatchSubmit(rendered.view);
  return rendered;
}

it('offers deletion only on disabled rows', async () => {
  const { view } = await ready();

  const rows = [...view.querySelectorAll('tbody tr')];
  const labels = rows.map((row) =>
    [...row.querySelectorAll('button')].map((entry) => entry.textContent),
  );

  expect(labels).toEqual([
    ['禁用', '重置密码'],
    ['启用', '重置密码', '删除'],
  ]);
});

it('opens a confirmation that names the loss and focuses the email input', async () => {
  const { view, request } = await ready();

  await openDelete(view);

  const dialog = element(view, 'dialog', HTMLDialogElement);
  expect(dialog.textContent).toContain('确认删除账号');
  expect(dialog.textContent).toContain(DISABLED.email);
  expect(dialog.textContent).toContain('文件和 Session');
  expect(dialog.textContent).toContain('不可恢复');
  expect(document.activeElement).toBe(element(view, '#delete-email', HTMLInputElement));
  expect(element(view, '#delete-email', HTMLInputElement).value).toBe('');
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(['', 'other@example.com', 'disabled@example.co', 'disabled@example.com.'])(
  'keeps submission unavailable and sends nothing for the non-matching input %j',
  async (typed) => {
    const { view, request } = await ready();
    await openDelete(view, typed);

    await dispatchSubmit(view);

    expect(button(view, '确认').disabled).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(view.querySelector('dialog')).not.toBeNull();
  },
);

it('sends the typed value trimmed but not lower-cased and reloads the list after 200', async () => {
  const { view, request } = await ready(new Response(JSON.stringify({ id: DISABLED.id })));
  await openDelete(view, '  Disabled@Example.COM ');
  expect(button(view, '确认').disabled).toBe(false);

  await dispatchSubmit(view);

  expect(request.mock.calls[1]?.[0]).toBe(DELETE_URL);
  expect(request.mock.calls[1]?.[1]).toMatchObject({
    method: 'DELETE',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: '{"email":"Disabled@Example.COM"}',
  });
  expect(request.mock.calls[2]?.[0]).toBe(LIST_URL);
  expect(request).toHaveBeenCalledTimes(3);
  expect(view.querySelector('dialog')).toBeNull();
  expect(view.textContent).not.toContain(DISABLED.email);
  expect(alertText(view)).toBeUndefined();
});

it.each(['取消', 'Escape', 'cancel'] as const)(
  'sends nothing on %s and clears the typed email',
  async (cancel) => {
    const { view, request } = await ready();
    await openDelete(view, DISABLED.email);

    await act(async () => {
      if (cancel === '取消') button(view, '取消').click();
      else
        element(view, 'dialog', HTMLDialogElement).dispatchEvent(
          cancel === 'Escape'
            ? new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
            : new Event('cancel', { bubbles: true, cancelable: true }),
        );
      await Promise.resolve();
    });

    expect(view.querySelector('dialog')).toBeNull();
    await openDelete(view);
    expect(element(view, '#delete-email', HTMLInputElement).value).toBe('');
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it('clears the typed email when another action is chosen', async () => {
  const { view, request } = await ready();
  await openDelete(view, DISABLED.email);

  await click(view, '禁用');
  await openDelete(view);

  expect(element(view, '#delete-email', HTMLInputElement).value).toBe('');
  expect(request).toHaveBeenCalledTimes(1);
});

/** A real pointer click focuses the button first; jsdom's click() alone does not. */
async function clickRow(view: HTMLDivElement, email: string, label: string): Promise<void> {
  const row = [...view.querySelectorAll('tbody tr')].find((entry) =>
    entry.textContent.includes(email),
  );
  const found = [...(row?.querySelectorAll('button') ?? [])].find(
    (entry) => entry.textContent === label,
  );
  if (found === undefined) throw new Error(`Missing ${label} for ${email}`);
  await settle(() => {
    found.focus();
    found.click();
  });
}

it('moves the focus to an empty email input when delete replaces an open reset dialog', async () => {
  const { view, request } = await ready();
  await clickRow(view, DISABLED.email, '重置密码');
  await draft(view, '#reset-password', 'typed-secret');
  expect(document.activeElement).toBe(element(view, '#reset-password', HTMLInputElement));

  await clickRow(view, DISABLED.email, '删除');

  const input = element(view, '#delete-email', HTMLInputElement);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('');
  expect(request).toHaveBeenCalledTimes(1);
});

it('moves the focus to the new dialog when delete is chosen on another disabled row', async () => {
  const second = { ...DISABLED, id: 'secondrow123', email: 'second@example.com' };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(receipt({ ...LIST, items: [ACTIVE, DISABLED, second], total: 3 }));
  const { view } = await renderSettledAccountPage(<AdminPage />, '/_platform/admin', request);
  await clickRow(view, DISABLED.email, '删除');
  await draft(view, '#delete-email', DISABLED.email);

  await clickRow(view, second.email, '删除');

  const input = element(view, '#delete-email', HTMLInputElement);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('');
  expect(element(view, 'dialog', HTMLDialogElement).textContent).toContain(second.email);
  expect(element(view, 'dialog', HTMLDialogElement).textContent).not.toContain(DISABLED.email);
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(REASONS)('shows the reason %s as 「%s」 and reloads the list', async (reason, text) => {
  const { view, request } = await deleteWith(
    conflict({ statusCode: 409, error: 'Conflict', message: 'private message', reason }),
  );

  expect(alertText(view)).toBe(`${text}。`);
  expect(view.textContent).not.toContain('private');
  expect(request.mock.calls[2]?.[0]).toBe(LIST_URL);
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([
  { reason: 'unknown-reason' },
  { reason: 'constructor' },
  { reason: '__proto__' },
  { reason: 'toString' },
  { reason: 'hasOwnProperty' },
  { reason: 42 },
  { reason: null },
  {},
  ['self'],
  null,
  'self',
  '"self"',
  '{"reason":"self"',
  '',
])('shows the generic failure for the 409 body %j and reloads', async (body) => {
  const { view, request } = await deleteWith(conflict(body));

  expect(alertText(view)).toBe(GENERIC);
  expect(request.mock.calls[2]?.[0]).toBe(LIST_URL);
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([
  [400, '输入的邮箱与该账号不一致。'],
  [404, '该账号已不存在。'],
  [503, GENERIC],
  [500, GENERIC],
  [204, GENERIC],
] as const)('shows the delete status %i as 「%s」 and reloads', async (status, text) => {
  const response =
    status === 204 ? new Response(null, { status }) : receipt({ message: 'private' }, status);
  const { view, request } = await deleteWith(response);

  expect(alertText(view)).toBe(text);
  expect(request.mock.calls[2]?.[0]).toBe(LIST_URL);
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([200, 409])(
  'an unreadable delete response %i is never success and reloads',
  async (status) => {
    const response =
      status === 200
        ? new Response(JSON.stringify({ id: DISABLED.id }))
        : conflict({ reason: 'self' });
    vi.spyOn(response, 'arrayBuffer').mockRejectedValue(new Error('private transport body'));
    const { view, request } = await deleteWith(response);

    expect(alertText(view)).toBe(GENERIC);
    expect(view.querySelector('dialog')).toBeNull();
    expect(request.mock.calls[2]?.[0]).toBe(LIST_URL);
    expect(request).toHaveBeenCalledTimes(3);
  },
);

it('does not treat 200 as success for disabling', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(receipt())
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: ACTIVE.id })))
    .mockResolvedValueOnce(receipt());
  const { view } = await renderSettledAccountPage(<AdminPage />, '/_platform/admin', request);
  await click(view, '禁用');

  await dispatchSubmit(view);

  expect(alertText(view)).toBe(GENERIC);
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([401, 403])(
  'clears rows and the typed email after delete authority status %i',
  async (status) => {
    const { view, request, navigate } = await deleteWith(receipt({}, status));

    expect(view.textContent).toContain('无权限');
    expect(view.querySelector('table')).toBeNull();
    expect(view.querySelector('dialog')).toBeNull();
    expect(view.querySelector('#delete-email')).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
    expect(navigate.mock.calls).toEqual(status === 401 ? [['/_platform/login']] : []);
  },
);

it('fences a pending delete against duplicates and crossing actions, then clears the input', async () => {
  const held = Promise.withResolvers<Response>();
  const { view, request } = await ready(held.promise);
  await openDelete(view, DISABLED.email);

  await act(async () => {
    const form = element(view, 'dialog form', HTMLFormElement);
    for (let count = 0; count < 2; count++)
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  expect(button(view, '正在提交…').disabled).toBe(true);
  for (const label of ['禁用', '启用', '删除', '重置密码', '搜索', '取消'])
    expect(button(view, label).disabled).toBe(true);
  expect(element(view, '#delete-email', HTMLInputElement).disabled).toBe(true);
  await click(view, '禁用');
  await click(view, '搜索');
  await dispatchSubmit(view);
  expect(deleteCalls(request)).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(2);
  expect(element(view, 'dialog', HTMLDialogElement).textContent).toContain(DISABLED.email);
  await settle(() => {
    held.resolve(conflict({ reason: 'operation-in-progress' }));
  });
  expect(request).toHaveBeenCalledTimes(3);
  expect(view.querySelector('dialog')).toBeNull();

  await settle(() => {
    request.mockResolvedValueOnce(receipt());
  });
  await click(view, '搜索');
  await openDelete(view);

  expect(element(view, '#delete-email', HTMLInputElement).value).toBe('');
});
