## Why

#910 reproduced six failures in each of three six-worker runs. Newly created executable stubs start slowly under contention, while a repeat launch of the same file takes milliseconds.

## What Changes

Attribute elapsed time and bound only import execution and holder readiness using the measured maxima.
Issue type: test
Fixture level: expanded
Upstream suggested level: absent (child lifetimes and shared test helper)
Blast radius: shell integration tests
Selected risk packs: concurrency, limits, errors, compatibility, documentation
Evidence floor: diagnostic failures, six-worker replay, five consecutive complete local checks with load records
