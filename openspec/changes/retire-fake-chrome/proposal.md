## Why

#778 part 3: an interrupted Vitest worker leaves the chrome-start fixture running indefinitely. #884 covered the other parts.

## What Changes

Give only this fake executable an owner-loss exit and verify interruption under the guardrail residue check.
Issue type: test
Fixture level: expanded
Upstream suggested level: absent (process identity and asynchronous cleanup)
Blast radius: native Chrome startup tests and guardrail self-test
Selected risk packs: File IO, Concurrency, Error handling, Resource limits, Script entry
Evidence floor: red worker-loss reproduction, integration suite and guardrails with zero fixture survivors
