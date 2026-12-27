## #909

- [ ] TDD: with fake Docker only, reject unknown kinds, invalid prefix and option names, missing or invalid entry/target/kind/name/ownership/runId, malformed JSON and excess bytes. Assert malformed, failed fence and no dispatch for invalid input.
- [ ] Share the grammar and size policy. Preserve original readCleanupJournal strict exceptions and valid projection. Exercise byte boundary, all kinds, mixed journals, required missing, optional absent, deduplication and inspect argument separation.
- [ ] Update upload and staged import inventories, fixture producers and scripts/README.md. Cover normal and offline flows, strict cleanup consumer and staged dependencies.
- [ ] Run pnpm test:integration, pnpm duplicate-code, pnpm dead-code, pnpm lint:deps and pnpm check. After review run pnpm lane:vps and pnpm lane:vps:post on the exact head.

Selected: script entry and auth (read-only argv, no signals or deletion), file IO/schema/limits (shared grammar and byte bound), errors and ordering (mixed rows, multiple journals), compatibility (reader contract), packaging and documentation (standalone imports, evidence and README). Tests above map to each. Project setup not selected: no new tools or configuration.

- [ ] Exercise exact offline installer ownership with positive and negative fence tests and strict-reader rejection.
