# Split the office Agent verification test files by responsibility

## Why

Issue #914. ESLint `max-lines` (800 effective lines: blank lines and comments skipped; `constraints.yaml:84-87`, `eslint.config.mjs:25`) measures on `main` 25db808a:

| File                                                      | Effective lines             |
| --------------------------------------------------------- | --------------------------- |
| `platform/test/managed-policy-fixture.ts`                 | 798                         |
| `platform/test/office-writer.integration.test.ts`         | 767                         |
| `platform/test/managed-policy-oracle.integration.test.ts` | 730 (760 with PR #908, 7.3) |

Every remaining specialist Agent (7.4 `office-event`, 8.1–8.4) appends cases to the oracle test, about 30–44 effective lines each. The fixture file has 2 lines of headroom, so any change that touches it fails lint. Splitting inside a feature PR would mix hundreds of moved lines into a one-Agent change. So the three files are split first, one PR per file, before #794 (7.4) starts.

## What Changes

Behavior-preserving moves only. Assertions, case titles, messages, generated scripts and values do not change.

### Slice 1: `managed-policy-fixture.ts` → new `managed-policy-scenario.ts`

- Only `managed-policy.docker.test.ts` calls `runManagedPolicyScenario`. The other 12 importers use shared host and container helpers only.
- The scenario-exclusive chain moves to `platform/test/managed-policy-scenario.ts`:
  - `RESTART_EXPECTED`;
  - `seedHashScript`, `editAfterStopScript`, `hashAfterEditScript`;
  - `publishTransportOverlay`, `inertReadLimit`;
  - `prepareState`, `editThenControl`, `proveRestartHashes`, `runManagedPolicyScenario`.
- Rule for every other top-level symbol: it moves when every reference to it is in moved code. Otherwise it stays in `managed-policy-fixture.ts` and is exported for the scenario module. Measured on 25db808a, this moves:
  - `CANONICAL_SEED`, `LIVE_PATCH`, `PROFILE_PATCH`, `HOME_PATCH`, `TAMPERED_LIVE`;
  - `ALT_ADDRESS`, `EMPLOYEE_HOME`, `CUSTOM_PRESET_ID`, `CUSTOM_DESCRIPTION`, `CUSTOM_INSERT`;
  - `hashBytes`, `repositoryCanonicalHash`, `adapterPresetIds`;
  - the imports used only by these.

  `startWeb`, `STATE_MARKER`, `STATE_MARKER_BODY`, `API_KEY_ENV`, `API_KEY_VALUE`, `INVALID`, `MIGRATION_OVERLAY_SETTINGS`, `docker`, `parseJsonRecord`, `requireStringField`, `sameSet` and the `PublishedOverlay` type stay, because shared code also uses them; the ones the scenario module needs are exported. The implementer re-derives both lists with the same rule.

- Dependency direction: `managed-policy-scenario.ts` imports from `managed-policy-fixture.ts`, never the reverse, so `no-circular` passes.
- Importers: only the import line of `managed-policy.docker.test.ts` changes. The other 12 importers are untouched, including the two at 800/800: `managed-policy.integration.test.ts` and `permission-browser-fixture.mjs`.

### Slice 2: `managed-policy-oracle.integration.test.ts` → new `office-preset-oracle.integration.test.ts`

Starts only after PR #908 (7.3) merges, from its oracle state.

- First, the samples both halves use (`EXPECTED`, `PLUGIN_PAGE`, and any others found the same way; `RETAINED_TOOLS` is already imported from `managed-policy-oracle.ts`) are extracted in place, values unchanged, to a new sample module `platform/test/managed-policy-oracle-samples.ts`. Test files never import from another `.test.ts`.
- Then the office preset cases move, with the helpers and samples only they use, to `platform/test/office-preset-oracle.integration.test.ts`. On 265c212d these are `:77-175` and `:213-463`. The implementer re-derives the ranges on the slice base.
- The cordis and plugin-manager cases (`:176-212` on 265c212d) and every non-office case stay. The office-general web cases (`:783-807`) also stay, next to the `WEB`, `webObservation` and `WEB_EXPECTED` samples they use, so the web samples need not be shared.
- From then on, 7.4 and group 8 append to `office-preset-oracle.integration.test.ts`.

### Slice 3: `office-writer.integration.test.ts` → new `office-writer-delegation.integration.test.ts`

- First, the samples the second half uses from the first (`NOTICE`, `PARSED`, `EVENTS`, `TURN`, `PROMPT`, and any others found the same way; `file` is used only before `:306` and stays) are extracted in place, values unchanged, to `platform/test/office-writer-samples.ts`.
- Then the delegation and structured-construction cases, from `:306` (`DELEGATED_PROMPT`) to the end, move with their exclusive helpers to `platform/test/office-writer-delegation.integration.test.ts`.

### All slices

- Every symbol has exactly one definition. There is no re-export shim and no copy of the old file.
- New file names are kebab-case and named by responsibility, with no forbidden suffix.
- Every touched and new file ends at or below 700 effective lines.
- `platform/test/README.md` lists none of these files today (`grep` on 25db808a). It changes only if a slice adds a file that it must name.

`design.md` is omitted: compact, mechanical refactor.

## Triage

```text
Issue type: refactor (test infrastructure)
Fixture level: compact (override: the legacy-compatibility trigger touches test-file layout only, with no product code, entrypoint, state or shared resource; precedent 2026-11-25-custody-fixture-split)
Upstream suggested level: absent (issue #914 is implementation-ready, M)
Blast radius: every managed-policy and office oracle case, and the managed-policy Docker scenario; a lost case, a changed import or a changed generated script silently drops or alters coverage
Selected risk packs: Legacy compatibility (every case still runs with the same title and body; generated container scripts byte-identical)
Evidence floor: identical integration case list before/after; script hashes equal (slice 1); pnpm check; exact-head VPS lane (pnpm test:docker includes managed-policy.docker.test.ts)
```

## Capabilities

### Modified Capabilities

- `office-agents`: the office Agent verification files are split by responsibility with no behavior change.

## Impact

- Slice 1: `platform/test/managed-policy-fixture.ts`, `platform/test/managed-policy.docker.test.ts`, new `platform/test/managed-policy-scenario.ts`.
- Slice 2: `platform/test/managed-policy-oracle.integration.test.ts`, new `platform/test/managed-policy-oracle-samples.ts` and `platform/test/office-preset-oracle.integration.test.ts`.
- Slice 3: `platform/test/office-writer.integration.test.ts`, new `platform/test/office-writer-samples.ts` and `platform/test/office-writer-delegation.integration.test.ts`.
- `constraints.yaml`, `eslint.config.mjs`, `vitest.config.ts` and `knip.json` do not change. No `eslint-disable max-lines` is added.
- A pure move counts its lines twice. Each slice carries `diff-limit-exempt` (user approved, 2026-12-08), and its PR says it is a pure move.
