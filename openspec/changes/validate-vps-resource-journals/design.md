## Scope

The input is the cleanup JSONL journal only, not the distinct submission event stream.
Extract the current readCleanupJournal validation into a standalone Node module usable in the remote staging directory.
Keep the TS reader signature and throwing contract for existing consumers.
Preserve the actual runId rule (36 lowercase hex or hyphen characters), four kinds, exact name and ownership validation.
Keep the 1 MiB byte boundary, empty-line handling, valid extra fields and projection. No new ownership inference.

## Invariant

Only a validated kind, literal inspect, option terminator and a validated reference can enter registered-target Docker argv.
Invalid rows never reach Docker or count toward unique targets. A malformed journal prevents a successful fence.
For bounded mixed journals report invalid input and keep observing valid siblings, including later rows and other journals.
A missing required file remains missing. Optional absence is still allowed. An unreadable or oversized file fails closed.
Preserve canonical image references, deduplication, exact absence checks, inspect errors and diagnostic tail.
Do not reflect untrusted row contents in the malformed diagnostic.

## Consumers

Audit, CI worker, local stack and recovery must keep strict parse-or-throw semantics.
Check remote helper hashes and standalone transfer inventories, CI owner staging, custody fixture and both VPS lanes.
Exercise real writer-shaped records in fakes, with explicit malformed inputs never repaired by fixture defaults.
Do not change resource deletion, Docker absence rules, unrelated host checks, or product behavior.

## Review

Check the complete path from uploaded files to registeredPresent and the pass decision.
Confirm all valid callers work without extra dependencies and failure cases never dispatch invalid entries.

## Offline writer compatibility

Only the offline observation accepts the existing sole Compose project label for the three fixed deployment containers and the matching default network of a dsh-team-offline project with eight lowercase hex digits. This is an explicit context of the shared grammar, never cleanup authority. Ordinary journals and cleanup keep rejecting this label.
