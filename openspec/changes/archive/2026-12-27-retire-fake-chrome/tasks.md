## #778

- [x] Reproduce worker interruption and add a failing regression using the actual fake executable.
- [x] Bind the owner before launch and exit the fixture on loss without changing normal shutdown.
- [x] Exercise this regression under the guardrail root, preserve the residue oracle and all existing probes.
- [x] Run pnpm test:integration and pnpm test:guardrails. Verify zero remaining fake Chrome processes and repeat the isolated interruption.

Selected: concurrency (live owner vs lost before/after startup), file IO (private paths and cleanup), resource limits (bounded detection and waits), error handling (failure cleanup, proof cannot pass without launch), script entry (Bash 3 and 5 guardrail invocation). Covered by the above regression and both commands.
Not selected: no API, schema, credentials, setup, package, compatibility or migration changes. No change to real Chrome or process management outside the named fixture.
