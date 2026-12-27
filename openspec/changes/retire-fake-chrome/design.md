## Change surface

The worker creates the temporary executable in platform/test/chrome-start.integration.test.ts.
The executable is the last live participant when a worker dies before receipt publication.
scripts/test-guardrails.sh owns a disposable tree and already checks processes referencing its root.

## Invariant

A fake Chrome must not outlive the loss of its launching worker beyond a bounded detection interval.
It must remain alive for the real launcher's stop path while that worker is alive.
Bind identity before spawn so an already orphaned process never adopts a new parent as owner.
The fake may exit itself. It must not signal a PID derived from a process table or shared file.

## Adjacent paths

Apply to all scripts produced by fakeChrome including the server and intentionally silent variants.
Keep receipt injection, elapsed attribution, invalid JSON, missing binary and port closure assertions.
Retain finally, rescue, native launcher, real browser, custody and global cleanup behavior unchanged.
No time-only lifetime cap, global scan to kill Chrome, or relaxing any gate.

## Evidence

Run a controlled owner-loss case with an actual generated fake, including owner loss before initialization.
Use a positive live handshake and bounded waits. The parent test must not signal its own test runner.
Use a private root visible to the guardrail residue scan. Failure cleanup must target only owned children.
Keep the normal path and show the guardrail rejects an orphan without relying on EXIT cleanup for a pass.
Separately replay the original SIGKILL and SIGTERM worker interruption in an isolated TMPDIR.
