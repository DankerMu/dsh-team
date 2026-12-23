// The Office editor's and the knowledge panel's DOM selectors, shared by the local stack's
// Playwright fixtures and the offline install proof's CDP polls: strings and pure functions only,
// so the offline proof imports neither Playwright nor the stack lane's seeding.
import { extname } from 'node:path';

/** dsh-sidebar-onlyoffice's Document Server proxy mount. */
export const OFFICE_MOUNT = '/sidebar/onlyoffice/ds/';
/** The office-hints wrapper around the editor of `name`, by its extension. */
export const hintsFrame = (name: string) =>
  `[data-dsh-team-office-hints="${extname(name).slice(1)}"]`;
/** §48's one editor iframe of `name` inside that wrapper. */
export const editorFrame = (name: string) => `${hintsFrame(name)} iframe[src*="${OFFICE_MOUNT}"]`;
/** The editor's document area, inside that iframe. */
export const EDITOR_AREA = '#editor_sdk';
// DS 9.4 app:face drops #loading-mask and masks input with .asc-loadmask until the content is ready.
export const EDITOR_READY = 'body:not(:has(#loading-mask, .asc-loadmask))';
// The released 0.2.1-rc.2 sidebar PanelRow names its button by the row label.
export const KB_ENTRY = 'button[aria-label="知识库"]';
export const KB_PAGE = '[data-dsh-team-kb-page]';
export const KB_DATASETS = '[data-dsh-team-kb-datasets]';
/** plugins/knowledge-base/client.js `STATE`: loading, not-configured, failed, empty, no-match, list. */
export const KB_STATE = 'data-dsh-team-kb-state';

// Laid out with a box, as Playwright's visible(); every expression below declares it first.
const SHOWN = `const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };`;
const all = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})]`;

/** One Runtime.evaluate of the editor of `name`, by value. */
export interface EditorProbe {
  /** Visible editor iframes in the office-hints wrapper. */
  readonly frames: number;
  /** The one iframe's document is readable from the page (same origin). */
  readonly readable: boolean;
  readonly area: boolean;
  readonly ready: boolean;
}

/** The fixtures' readiness wait as one expression: the visible area, then the ready body. */
export const editorProbe = (name: string) => `(() => {
  ${SHOWN}
  const frames = ${all(editorFrame(name))}.filter(shown);
  const doc = frames.length === 1 ? frames[0].contentDocument : null;
  const area = doc === null ? null : doc.querySelector(${JSON.stringify(EDITOR_AREA)});
  return {
    frames: frames.length,
    readable: doc !== null,
    area: area !== null && shown(area),
    ready: doc !== null && doc.querySelector(${JSON.stringify(EDITOR_READY)}) !== null,
  };
})()`;

export const editorReady = (probe: EditorProbe) =>
  probe.frames === 1 && probe.readable && probe.area && probe.ready;

/** One Runtime.evaluate of the knowledge panel, by value. */
export interface PanelProbe {
  readonly entry: boolean;
  readonly page: boolean;
  /** The library list's state, or null while the list is absent. */
  readonly state: string | null;
}

/** The first visible entry button, for a physical click, or null. */
export const KB_ENTRY_TARGET = `(() => { ${SHOWN} return ${all(KB_ENTRY)}.find(shown) ?? null; })()`;

export const panelProbe = `(() => {
  ${SHOWN}
  const list = document.querySelector(${JSON.stringify(KB_DATASETS)});
  return {
    entry: ${all(KB_ENTRY)}.some(shown),
    page: document.querySelector(${JSON.stringify(KB_PAGE)}) !== null,
    state: list === null ? null : list.getAttribute(${JSON.stringify(KB_STATE)}),
  };
})()`;

export const panelSettled = (probe: PanelProbe) =>
  probe.state !== null && probe.state !== 'loading';

/** What a failed page check records: never a cookie, a token or a query string. */
export interface PageFacts {
  readonly title: string;
  /** The page's path without its query. */
  readonly path: string;
  /** Each named selector: present in the top document. */
  readonly present: Readonly<Record<string, boolean>>;
  /** The trimmed texts of the visible alert banners. */
  readonly banners: readonly string[];
}

export const pageFacts = (selectors: Readonly<Record<string, string>>) => `(() => {
  ${SHOWN}
  const selectors = ${JSON.stringify(selectors)};
  return {
    title: document.title.slice(0, 120),
    path: location.pathname,
    present: Object.fromEntries(Object.entries(selectors).map(([name, selector]) => [name, document.querySelector(selector) !== null])),
    banners: ${all('[role="alert"]')}.filter(shown).map((el) => (el.textContent || '').trim().slice(0, 200)).filter((text) => text !== '').slice(0, 10),
  };
})()`;
