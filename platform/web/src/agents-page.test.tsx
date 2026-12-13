// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { AccountPage } from './account-page.tsx';
import {
  button,
  click,
  element,
  holdResponseBody,
  renderAccountPage,
  settle,
} from '../test/account-dom-fixture.tsx';

const PATH = '/_platform/admin/agents';
const API = '/_platform/api/admin/agent-catalog';
const HINT = '修改在每个实例下次启动时生效；保存不会重启正在运行的实例。';
const SAVED = '已保存，实例下次启动时生效。';
const LOAD_FAILED = 'Agent 目录加载失败，请重试。';
const SAVE_FAILED = '保存失败，请重试。';
const INVALID = 'Agent 目录状态无效，请刷新后重试。';
const GENERAL = {
  id: 'office-general',
  name: '综合办公',
  description: '理解办公任务、选择专业能力、核对并汇总结果',
  version: '1.2.0',
  disableable: false,
  enabled: true,
};
const WRITER = {
  id: 'office-writer',
  name: '公文与材料写作',
  description: '起草和修订中文通知、请示、说明及材料，遵循用户提供的模板',
  version: '1.2.0',
  disableable: true,
  enabled: true,
};
const SLIDES = {
  id: 'office-slides',
  name: '演示文稿',
  description: '<b>幻灯片</b>结构与讲稿',
  version: '1.0.0',
  disableable: true,
  enabled: false,
};
const CATALOG = { entries: [GENERAL, WRITER, SLIDES] };
type Reply = Response | Promise<Response> | (() => Promise<Response>);
const offline = () => Promise.reject(new Error('private-data'));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const saved = (body: object, runningInstances: unknown = 0) => json({ ...body, runningInstances });

/** Fetch stub keyed by `<method> <url>`; each key replays its queued replies in order. */
function serve(load: Reply[], puts: Reply[] = []) {
  const queues = new Map<string, Reply[]>([
    [`GET ${API}`, load],
    [`PUT ${API}`, puts],
  ]);
  return vi.fn<typeof fetch>((input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const key = `${init?.method ?? 'GET'} ${url}`;
    const next = queues.get(key)?.shift();
    if (next === undefined) return Promise.reject(new Error(`Unexpected ${key}`));
    return typeof next === 'function' ? next() : Promise.resolve(next);
  });
}
async function flush(): Promise<void> {
  for (let round = 0; round < 4; round++) await settle();
}
async function render(load: Reply = json(CATALOG), ...puts: Reply[]) {
  const request = serve([load], puts);
  // The routed shell is the system under test, so the path dispatch is proved by every case.
  const rendered = renderAccountPage(<AccountPage />, PATH, request);
  await flush();
  return { ...rendered, request };
}
function status(view: HTMLDivElement): { role: string | null; text: string } {
  const line = element(view, '#agents-status', HTMLElement);
  return { role: line.getAttribute('role'), text: line.textContent };
}
function toggle(view: HTMLDivElement, name: string): HTMLInputElement {
  return element(view, `input[aria-label="${name} 的启用状态"]`, HTMLInputElement);
}
async function flip(view: HTMLDivElement, name: string): Promise<void> {
  await settle(() => {
    toggle(view, name).click();
  });
}
function rows(view: HTMLDivElement): string[][] {
  return [...view.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent),
  );
}
function checks(view: HTMLDivElement): [boolean, boolean][] {
  return [...view.querySelectorAll<HTMLInputElement>('tbody input')].map((box) => [
    box.checked,
    box.disabled,
  ]);
}
function sent(request: ReturnType<typeof serve>, index: number): unknown {
  const init = request.mock.calls[index]?.[1];
  expect(request.mock.calls[index]?.[0]).toBe(API);
  expect(init?.method).toBe('PUT');
  if (typeof init?.body !== 'string') throw new Error('Missing JSON payload');
  return JSON.parse(init.body);
}
function buttons(view: HTMLDivElement): string[] {
  return [...view.querySelectorAll('button')].map((entry) => entry.textContent);
}
function expectNoCatalog(view: HTMLDivElement, controls: string[] = []): void {
  expect(view.querySelector('form, table, input, fieldset')).toBeNull();
  expect(buttons(view)).toEqual(controls);
  expect(view.textContent).not.toContain(HINT);
  expect(view.textContent).not.toContain(GENERAL.name);
  expect(view.innerHTML).not.toContain('private-data');
}

it('shows only the loading status, without the catalog or controls, until the read settles', async () => {
  const held = Promise.withResolvers<Response>();
  const { view, request } = await render(held.promise);

  expect(status(view)).toEqual({ role: 'status', text: '加载中…' });
  expectNoCatalog(view);
  expect(request.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([[API, 'GET']]);
  await settle(() => {
    held.resolve(json(CATALOG));
  });
  await flush();
  expect(view.querySelectorAll('form')).toHaveLength(1);
});

it('lists every entry in answer order with a read-only version and a locked 综合办公', async () => {
  const { view } = await render();

  expect(view.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe(PATH);
  expect(element(view, 'h1', HTMLElement).textContent).toBe('Agent 目录');
  expect([...view.querySelectorAll('p')].some((line) => line.textContent === HINT)).toBe(true);
  expect(status(view)).toEqual({ role: 'status', text: '' });
  expect([...view.querySelectorAll('thead th')].map((cell) => cell.textContent)).toEqual([
    '中文名',
    '标识',
    '职责',
    '版本',
    '启用',
  ]);
  expect(rows(view)).toEqual([
    [GENERAL.name, GENERAL.id, GENERAL.description, '1.2.0', '不可停用'],
    [WRITER.name, WRITER.id, WRITER.description, '1.2.0', ''],
    [SLIDES.name, SLIDES.id, SLIDES.description, '1.0.0', ''],
  ]);
  // Only the switches are inputs: the version is text, and markup in an answer stays text.
  expect(view.querySelectorAll('input')).toHaveLength(3);
  expect(view.querySelector('tbody b')).toBeNull();
  expect(checks(view)).toEqual([
    [true, true],
    [true, false],
    [false, false],
  ]);
  expect(toggle(view, GENERAL.name).type).toBe('checkbox');
  expect(buttons(view)).toEqual(['保存 Agent 目录']);
  expect(view.querySelector('#agents-count')).toBeNull();
});

it('locks by the disableable field, not by id, and always submits a locked entry enabled', async () => {
  const locked = { ...WRITER, disableable: false };
  const answer = { entries: [{ ...GENERAL, disableable: true, enabled: false }, locked] };
  const { view, request } = await render(json({ entries: [GENERAL, locked] }), saved(answer));
  await flip(view, WRITER.name);
  await flip(view, GENERAL.name);

  expect(toggle(view, WRITER.name).checked).toBe(true);
  expect(toggle(view, GENERAL.name).checked).toBe(true);
  await click(view, '保存 Agent 目录');
  await flush();

  expect(sent(request, 1)).toEqual({
    entries: [
      { id: GENERAL.id, enabled: true },
      { id: WRITER.id, enabled: true },
    ],
  });
  expect(checks(view)).toEqual([
    [false, false],
    [true, true],
  ]);
  expect(rows(view).map((row) => row[4])).toEqual(['', '不可停用']);
});

it('submits the whole catalog and then shows the PUT answer, its success and running count', async () => {
  const answer = { entries: [GENERAL, { ...WRITER, version: '1.3.0', enabled: false }, SLIDES] };
  const { view, request } = await render(json(CATALOG), saved(answer, 2));
  await flip(view, WRITER.name);
  await flip(view, SLIDES.name);

  await click(view, '保存 Agent 目录');
  await flush();

  expect(sent(request, 1)).toEqual({
    entries: [
      { id: GENERAL.id, enabled: true },
      { id: WRITER.id, enabled: false },
      { id: SLIDES.id, enabled: true },
    ],
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(rows(view)[1]?.[3]).toBe('1.3.0');
  expect(checks(view)).toEqual([
    [true, true],
    [false, false],
    [false, false],
  ]);
  expect(status(view)).toEqual({ role: 'status', text: SAVED });
  expect(element(view, '#agents-count', HTMLElement).textContent).toBe(
    '保存时运行中的实例数：2（非实时统计）。',
  );
});

it('fences every control while a save is pending and never submits concurrently', async () => {
  const held = Promise.withResolvers<Response>();
  const { view, request } = await render(json(CATALOG), held.promise);
  await flip(view, WRITER.name);
  await settle(() => {
    button(view, '保存 Agent 目录').click();
    button(view, '保存 Agent 目录').click();
  });

  expect(status(view)).toEqual({ role: 'status', text: '正在保存…' });
  expect(element(view, 'fieldset', HTMLFieldSetElement).disabled).toBe(true);
  expect(element(view, 'form', HTMLFormElement).getAttribute('aria-busy')).toBe('true');
  for (const control of view.querySelectorAll('input, button'))
    expect(control.matches(':disabled')).toBe(true);
  await settle(() => {
    element(view, 'form', HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    toggle(view, SLIDES.name).click();
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(toggle(view, SLIDES.name).checked).toBe(false);
  await settle(() => {
    held.resolve(json({}, 500));
  });
  await flush();

  expect(status(view)).toEqual({ role: 'alert', text: SAVE_FAILED });
  for (const control of view.querySelectorAll('button')) expect(control.disabled).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([
  ['a 400', json({ message: 'private-data' }, 400), INVALID],
  ['a 500', json({ message: 'private-data' }, 500), SAVE_FAILED],
  ['a network failure', offline, SAVE_FAILED],
  ['a missing count', json(CATALOG), SAVE_FAILED],
  ['a negative count', saved(CATALOG, -1), SAVE_FAILED],
  ['a fractional count', saved(CATALOG, 0.5), SAVE_FAILED],
  ['a string count', saved(CATALOG, '2'), SAVE_FAILED],
  ['an extra field', saved({ ...CATALOG, secret: 'private-data' }), SAVE_FAILED],
  ['an invalid entry', saved({ entries: [{ ...WRITER, enabled: 'yes' }] }), SAVE_FAILED],
  ['an unreadable body', new Response('private-data'), SAVE_FAILED],
])('a save answered with %s shows its error and keeps the selection', async (_n, reply, text) => {
  const { view } = await render(json(CATALOG), reply);
  await flip(view, WRITER.name);
  await flip(view, SLIDES.name);

  await click(view, '保存 Agent 目录');
  await flush();

  expect(status(view)).toEqual({ role: 'alert', text });
  expect(checks(view)).toEqual([
    [true, true],
    [false, false],
    [true, false],
  ]);
  expect(view.querySelector('#agents-count')).toBeNull();
  expect(view.innerHTML).not.toContain('private-data');
  for (const control of view.querySelectorAll('button')) expect(control.disabled).toBe(false);
});

it('clears an earlier running count when a later save fails', async () => {
  const { view } = await render(json(CATALOG), saved(CATALOG, 2), json({}, 500));
  await click(view, '保存 Agent 目录');
  await flush();
  expect(view.querySelector('#agents-count')).not.toBeNull();

  await click(view, '保存 Agent 目录');
  await flush();

  expect(status(view)).toEqual({ role: 'alert', text: SAVE_FAILED });
  expect(view.querySelector('#agents-count')).toBeNull();
});

it.each([
  ['500', json({ message: 'private-data' }, 500)],
  ['network', offline],
  ['extra envelope field', json({ ...CATALOG, secret: 'private-data' })],
  ['saved count on read', json({ ...CATALOG, runningInstances: 0 })],
  ['extra entry field', json({ entries: [{ ...WRITER, digest: 'private-data' }] })],
  ['missing entry field', json({ entries: [{ ...WRITER, version: undefined }] })],
  ['string flag', json({ entries: [{ ...WRITER, enabled: 'true' }] })],
  ['numeric version', json({ entries: [{ ...WRITER, version: 1 }] })],
  ['locked but disabled', json({ entries: [{ ...GENERAL, enabled: false }] })],
  ['entries not a list', json({ entries: {} })],
  ['entry not an object', json({ entries: [null] })],
  ['array body', json([])],
  ['null body', json(null)],
  ['unreadable', new Response('private-data')],
])('fails the whole page on a %s read and retries the read', async (_name, first) => {
  const request = serve([first, json(CATALOG)]);
  const { view } = renderAccountPage(<AccountPage />, PATH, request);
  await flush();

  expect(status(view)).toEqual({ role: 'alert', text: LOAD_FAILED });
  expectNoCatalog(view, ['重试']);
  await click(view, '重试');
  await flush();

  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]?.[1]?.method).toBe('GET');
  expect(rows(view)).toHaveLength(3);
});

it('navigates to login exactly once only after the rejected read body has been read', async () => {
  const rejected = new Response('private-data', { status: 401 });
  const body = holdResponseBody(rejected);
  const { view, navigate } = await render(rejected);

  expect(navigate).not.toHaveBeenCalled();
  await settle(() => {
    body.resolve(new ArrayBuffer(0));
  });
  await flush();

  expect(navigate.mock.calls).toEqual([['/_platform/login']]);
  expectNoCatalog(view);
});

it('shows only 无权限 when the read is forbidden', async () => {
  const { view, navigate } = await render(new Response('private-data', { status: 403 }));

  expect(status(view)).toEqual({ role: 'alert', text: '无权限' });
  expectNoCatalog(view);
  expect(navigate).not.toHaveBeenCalled();
});

it.each([401, 403])(
  'a save denied with %i removes the catalog and obeys redirect policy',
  async (code) => {
    const { view, request, navigate } = await render(
      json(CATALOG),
      new Response('private-data', { status: code }),
    );
    await flip(view, WRITER.name);

    await click(view, '保存 Agent 目录');
    await flush();

    expect(status(view)).toEqual({ role: 'alert', text: '无权限' });
    expectNoCatalog(view);
    expect(navigate.mock.calls).toEqual(code === 401 ? [['/_platform/login']] : []);
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it.each(['load', 'save'] as const)(
  'unmounting aborts the in-flight %s and its stale completion changes nothing',
  async (stage) => {
    const pending = Promise.withResolvers<Response>();
    const request =
      stage === 'load' ? serve([pending.promise]) : serve([json(CATALOG)], [pending.promise]);
    const { view, unmount, navigate } = renderAccountPage(<AccountPage />, PATH, request);
    await flush();
    if (stage === 'save') await click(view, '保存 Agent 目录');
    const signal = request.mock.calls.at(-1)?.[1]?.signal;

    unmount();
    await settle(() => {
      pending.resolve(new Response('private-data', { status: 401 }));
    });
    await flush();

    expect(signal?.aborted).toBe(true);
    expect(view.innerHTML).toBe('');
    expect(navigate).not.toHaveBeenCalled();
  },
);
