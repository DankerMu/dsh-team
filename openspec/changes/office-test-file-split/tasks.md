## Risk packs

- **Legacy compatibility (selected).** Every existing case still runs, with the same title, the same body and the same total count. Container scripts that the managed-policy scenario generates stay byte-identical. Tasks 1.3, 2.3 and 3.3 compare the reporter's case list before and after each slice. Task 1.3 also compares the script hashes.
- **Not selected:**
  - Concurrency: moved cases run on another Vitest worker. They are pure judgments on in-memory samples and share no files, ports or locks. The Docker scenario runs as it did before: same file, one `it`.
  - API, config, error handling, resource limits, critical paths, docs: none apply. These are test files only, and no message changes.

## Acceptance mapping (#914)

- `max_file_lines` stays 800, `max-lines` config unchanged, no `eslint-disable max-lines`: every slice; checked in tasks 1.3, 2.3, 3.3.
- Three files and the new files ≤ 700 effective lines, counts before/after in the PR: tasks 1.2, 2.2, 3.2.
- Same integration case names before/after; assertions unchanged: tasks 1.3, 2.3, 3.3.
- Fixture split: generated container scripts byte-identical, and giap-vps `managed-policy.docker.test.ts` passes: tasks 1.3, 1.4.
- `managed-policy.integration.test.ts` and `permission-browser-fixture.mjs` unchanged: task 1.1.
- Responsibility naming, no shim, no copy; `dead-code` and `duplicate-code` pass: every slice.
- `pnpm lint`, `pnpm check` pass: every slice.

## Must preserve

- Every case title and body is unchanged.
- Every symbol is defined exactly once, with no re-export shim. `jscpd` skips `*.test.ts`, so a grep for each moved symbol's definition is the duplicate check for test files.
- Sample values extracted in place are byte-identical.
- Strings returned by the moved script generators are byte-identical.

## Slicing and order

- One PR per slice: 1, then 3, then 2.
  - Slice 2 waits for PR #908 (7.3) to merge and is cut from its oracle state.
  - Slices 1 and 3 do not touch files that PR #908 changes. If #908 is still open when they are ready, they merge first, and #908 rebases.
- Each slice:
  - branches from the current `main`;
  - ticks only its own tasks;
  - carries this change only in the slice-1 PR. Later slices tick their tasks in place.
- `Closes #914` goes in the last slice to merge. Earlier slices say `Refs #914`.
- Budget: a pure move counts twice in `scripts/pr-diff-lines.sh`.
  - About 290 lines move in slice 1 (≈600 changed lines with this fixture), about 340 in slice 2 and about 500 in slice 3.
  - Each slice needs `diff-limit-exempt`, which the user approves. Without approval, stop and report; do not compress code.

## 1. Slice 1: managed-policy scenario module

- [ ] 1.1 Move the chain listed in proposal § Slice 1 to `platform/test/managed-policy-scenario.ts`, applying the move rule there. Export from `managed-policy-fixture.ts` only what the scenario module imports. Change only the import line of `managed-policy.docker.test.ts`. No other importer changes; check with `git diff --stat`.
- [ ] 1.2 Measure effective lines of both files before and after with `pnpm exec eslint --rule '{"max-lines":["error",{"max":1,"skipBlankLines":true,"skipComments":true}]}' <file>`. Both end at or below 700.
- [ ] 1.3 Evidence:
  - **Script hashes.** Before the move, a throwaway harness outside the repository (not committed) imports the generator functions and prints the sha256 of each generated script: `seedHashScript()`, `editAfterStopScript()`, `hashAfterEditScript()`, and any other moved function that returns container code. Use a scratch copy that adds an `export` line. After the move, it does the same from `managed-policy-scenario.ts`. The hashes must be equal.
  - **Moved blocks.** `git diff --color-moved=zebra --color-moved-ws=allow-indentation-change` shows the bodies moved verbatim.
  - **Case list.** Before and after, `pnpm exec vitest list --project integration --json=<scratch file>` exits 0, and the sorted case names and count are equal.
  - **Checks.** `pnpm typecheck` passes; it covers the Docker test files that `test:integration` does not run. So do `pnpm lint:deps` (`no-circular`), `pnpm dead-code`, `pnpm duplicate-code` and `pnpm check`.
- [ ] 1.4 The trusted parent runs the exact-head giap-vps lane: `pnpm test:docker`, which includes `platform/test/managed-policy.docker.test.ts`, plus `pnpm test:deploy`.

## 2. Slice 2: office preset oracle cases (after PR #908)

- [ ] 2.1 Extract the samples both halves share to `platform/test/managed-policy-oracle-samples.ts`, in place and with values unchanged. Move the office preset cases and their exclusive helpers to `platform/test/office-preset-oracle.integration.test.ts`. The cordis, plugin-manager and other non-office cases stay.
- [ ] 2.2 Effective-line counts, as in 1.2. Every touched and new file ends at or below 700.
- [ ] 2.3 Evidence, as in 1.3, without script hashes: the case list is identical, apart from the file. Moved blocks are verbatim, and `pnpm check` passes. Also run `pnpm test:integration platform/test/managed-policy-oracle.integration.test.ts platform/test/office-preset-oracle.integration.test.ts`.
- [ ] 2.4 Exact-head giap-vps lane.

## 3. Slice 3: office-writer delegation cases

- [ ] 3.1 Extract the samples both halves share to `platform/test/office-writer-samples.ts`, in place and with values unchanged. Move the cases from `DELEGATED_PROMPT` to the end, with their exclusive helpers, to `platform/test/office-writer-delegation.integration.test.ts`.
- [ ] 3.2 Effective-line counts, as in 1.2. Every touched and new file ends at or below 700.
- [ ] 3.3 Evidence, as in 2.3. Run `pnpm test:integration platform/test/office-writer.integration.test.ts platform/test/office-writer-delegation.integration.test.ts`.
- [ ] 3.4 Exact-head giap-vps lane.
