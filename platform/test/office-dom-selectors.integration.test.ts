import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  EDITOR_AREA,
  EDITOR_READY,
  editorFrame,
  editorProbe,
  editorReady,
  hintsFrame,
  KB_DATASETS,
  KB_ENTRY,
  KB_ENTRY_TARGET,
  KB_PAGE,
  KB_STATE,
  OFFICE_MOUNT,
  pageFacts,
  panelProbe,
  panelSettled,
} from './office-dom-selectors.ts';
import type { EditorProbe, PageFacts, PanelProbe } from './office-dom-selectors.ts';

// The stack fixtures' literal selectors before they moved here (office-hints-stack-fixture.ts,
// office-editor-stack-fixture.ts, knowledge-panel-stack-fixture.ts at ce8c6f1a).
describe('the moved selectors', () => {
  it('keep the stack fixtures strings byte for byte', () => {
    expect(OFFICE_MOUNT).toBe('/sidebar/onlyoffice/ds/');
    expect(hintsFrame('同写提示.docx')).toBe('[data-dsh-team-office-hints="docx"]');
    expect(hintsFrame('编辑写回.xlsx')).toBe('[data-dsh-team-office-hints="xlsx"]');
    expect(editorFrame('编辑写回.pptx')).toBe(
      '[data-dsh-team-office-hints="pptx"] iframe[src*="/sidebar/onlyoffice/ds/"]',
    );
    expect(EDITOR_AREA).toBe('#editor_sdk');
    expect(EDITOR_READY).toBe('body:not(:has(#loading-mask, .asc-loadmask))');
    expect(KB_ENTRY).toBe('button[aria-label="知识库"]');
    expect(KB_PAGE).toBe('[data-dsh-team-kb-page]');
    expect(KB_DATASETS).toBe('[data-dsh-team-kb-datasets]');
    expect(KB_STATE).toBe('data-dsh-team-kb-state');
  });
});

// A minimal DOM: elements answer the selectors listed for them, laid out unless `hidden`.
interface FakeElement {
  hidden?: boolean;
  text?: string;
  attributes?: Record<string, string>;
  contentDocument?: FakeDocument | null;
}
type FakeDocument = Record<string, FakeElement[]>;

function element(fake: FakeElement) {
  return {
    getBoundingClientRect: () =>
      fake.hidden === true ? { width: 0, height: 0 } : { width: 9, height: 9 },
    getAttribute: (name: string) => fake.attributes?.[name] ?? null,
    textContent: fake.text ?? '',
    contentDocument: fake.contentDocument === undefined ? null : documentOf(fake.contentDocument),
  };
}

function documentOf(fake: FakeDocument | null) {
  if (fake === null) return null;
  const all = (selector: string) => (fake[selector] ?? []).map(element);
  return {
    title: fake.title?.[0]?.text ?? '',
    querySelectorAll: all,
    querySelector: (selector: string) => all(selector)[0] ?? null,
  };
}

const evaluate = (expression: string, fake: FakeDocument, pathname = '/') =>
  runInNewContext(expression, { document: documentOf(fake), location: { pathname } }) as unknown;

const NAME = 'offline.docx';
const editorDocument = (inner: FakeDocument | null): FakeDocument => ({
  [editorFrame(NAME)]: [{ contentDocument: inner }],
});

describe('the editor readiness poll', () => {
  it.each<[string, FakeDocument, EditorProbe, boolean]>([
    [
      'a ready editor',
      editorDocument({ [EDITOR_AREA]: [{}], [EDITOR_READY]: [{}] }),
      { frames: 1, readable: true, area: true, ready: true },
      true,
    ],
    [
      'a loading editor',
      editorDocument({ [EDITOR_AREA]: [{}] }),
      { frames: 1, readable: true, area: true, ready: false },
      false,
    ],
    [
      'a hidden document area',
      editorDocument({ [EDITOR_AREA]: [{ hidden: true }], [EDITOR_READY]: [{}] }),
      { frames: 1, readable: true, area: false, ready: true },
      false,
    ],
    [
      'an unreadable frame',
      editorDocument(null),
      { frames: 1, readable: false, area: false, ready: false },
      false,
    ],
    [
      'two visible frames',
      { [editorFrame(NAME)]: [{ contentDocument: {} }, { contentDocument: {} }] },
      { frames: 2, readable: false, area: false, ready: false },
      false,
    ],
    ['no frame', {}, { frames: 0, readable: false, area: false, ready: false }, false],
  ])('reads %s', (_case, fake, probe, ready) => {
    const observed = evaluate(editorProbe(NAME), fake) as EditorProbe;

    expect(observed).toEqual(probe);
    expect(editorReady(observed)).toBe(ready);
  });
});

describe('the knowledge panel poll', () => {
  it.each<[string, FakeDocument, PanelProbe, boolean]>([
    [
      'the not-configured list',
      {
        [KB_ENTRY]: [{}],
        [KB_PAGE]: [{}],
        [KB_DATASETS]: [{ attributes: { [KB_STATE]: 'not-configured' } }],
      },
      { entry: true, page: true, state: 'not-configured' },
      true,
    ],
    [
      'a loading list',
      {
        [KB_ENTRY]: [{}],
        [KB_PAGE]: [{}],
        [KB_DATASETS]: [{ attributes: { [KB_STATE]: 'loading' } }],
      },
      { entry: true, page: true, state: 'loading' },
      false,
    ],
    [
      'a closed panel with a hidden entry',
      { [KB_ENTRY]: [{ hidden: true }] },
      { entry: false, page: false, state: null },
      false,
    ],
  ])('reads %s', (_case, fake, probe, settled) => {
    const observed = evaluate(panelProbe, fake) as PanelProbe;

    expect(observed).toEqual(probe);
    expect(panelSettled(observed)).toBe(settled);
  });

  it('targets the first visible entry button, or null', () => {
    const first = { [KB_ENTRY]: [{ hidden: true }, { text: 'second' }] };

    expect((evaluate(KB_ENTRY_TARGET, first) as { textContent: string }).textContent).toBe(
      'second',
    );
    expect(evaluate(KB_ENTRY_TARGET, { [KB_ENTRY]: [{ hidden: true }] })).toBeNull();
  });
});

describe('the page facts of a failed check', () => {
  it('names the title, the path, the selectors present and the visible banner texts only', () => {
    const fake: FakeDocument = {
      title: [{ text: 'DSH' }],
      [KB_PAGE]: [{}],
      '[role="alert"]': [
        { text: '  Office 编辑器未加载  ' },
        { hidden: true, text: 'stale' },
        { text: '' },
      ],
    };

    const facts = evaluate(pageFacts({ page: KB_PAGE, editor: editorFrame(NAME) }), fake, '/');

    expect(facts).toEqual({
      title: 'DSH',
      path: '/',
      present: { page: true, editor: false },
      banners: ['Office 编辑器未加载'],
    } satisfies PageFacts);
  });
});
