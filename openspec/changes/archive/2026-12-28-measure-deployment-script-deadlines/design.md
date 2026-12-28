## Scope

Target deploy-import-script and document-server-net-script integration tests only.
A shared deploy-package-fixture option may support import without changing other callers.
Do not change product scripts, global Vitest settings, credentials or fixture assertions.

## Measurement

Darwin 25.6.0 arm64 14 cores, Node 24.13.1. Three paired runs per configuration.
Two-worker load 3.89–4.40 and six-worker load 3.20–5.31 (one minute).
Import peaked at 8333 ms, 8328 in spawnSync. A failed load took 48 processes and up to seven seconds.
The 46-process verify-only path took under 80 ms in spawnSync. Cold executable costs dominate.
IPv6 failure cases hit 11 seconds. Separate uncensored replay with four background workers peaked at 13894 ms at load 10.08–41.44.
Keep the exit deadline 3000 ms. Its observed peak was below one millisecond.

## Invariant

Each timeout identifies the case, stage and elapsed time before Vitest's outer limit, after owned cleanup.
Use a 20 s import case with 15 s child bound and 5 s margin. Keep real failure assertions.
Use 25 s holder settlement plus existing intentional delay. Preserve the independent TERM budget and case margin.
Keep named limits tied to case budgets, explain measurements and margin in source.
Treat unexpected process failure as failure. Do not suppress signals, abandon owned children or expose sensitive data.
Check siblings including install and upgrade, early holder exit and slow marker.

## Evidence

Exercise controlled stalls, verify stage diagnostics, normal behavior and no surviving owned workload.
Include a 52-case table and full load records in PR evidence. Preserve the distinction between censored and observed values.

## Recurrence

The third reported incident calls for an executable gate on explicit case deadlines in these two files.
Reuse ESLint configuration, retain the existing bare-deadline rule and prove rejection with guardrail mutations.
Do not duplicate measured numeric limits in gate code. Runtime timing and margin are verified by measurements.
