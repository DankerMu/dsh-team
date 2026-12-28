## #910

- [x] Measure each case, worker counts, load range, OS, spawn duration and external process count. Compare cold and warm executions.
- [ ] Show red then green for phase diagnostics. Keep all scenarios, actual scripts and exit checks.
- [ ] Replay the six-worker script workload, verify attribution on controlled stalls, inspect process retirement.
- [ ] Run pnpm check five consecutive times with load sampling. Publish the per-case maxima and command evidence.

Selected: concurrency and resource limits (controlled comparison and replay), errors (stalls, child settlement), compatibility (other run callers and assertions), documentation (timing comments and measurement table).
Not selected: no public API, production file handling, schema, project setup, permissions, release or configuration changes.

- [ ] Third incident (#910 comments on Dec 8 and 22): scope lint to both named integration files and reject reverting it or it.each cases to an implicit runner budget. Exercise both rejection forms under pnpm test:guardrails. Preserve #630 and other files. Synchronize gate docs and constraints where affected.
