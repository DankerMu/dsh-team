# trusted-docker-verification Specification

## Purpose

Preserve ordinary trusted full-Docker verification ownership, complete safe output and honest terminal outcomes across SSH observer disconnection without widening test, resource or model authorization.

## Requirements

### Requirement: Test work begins under durable reviewed invocation authority

The trusted full-Docker entrypoint SHALL persist private invocation authority before admitting test work, binding the full reviewed SHA, exact original command, canonical remote checkout and a verifiable owner identity stronger than a process ID alone. Reconnection SHALL select that same invocation. Missing, malformed, foreign or changed authority SHALL fail closed without adopting a process or resource.

#### Scenario: A prepared reviewed invocation starts

- **WHEN** the trusted operator starts the full command from its prepared frozen checkout
- **THEN** a private durable manifest identifies the reviewed revision, command, checkout and owner before test work begins
- **AND** status queries identify the same invocation rather than an inferred current process

#### Scenario: The checkout or custody identity differs

- **WHEN** the supplied revision, recorded checkout, owner birth or private record identity does not match
- **THEN** admission or mutation is refused without starting replacement work or signalling another process

### Requirement: Observer disconnection does not become a test verdict

The remote owner SHALL remain independent of an observing SSH connection. A disconnected or timed-out observer SHALL NOT be interpreted as remote completion, cancellation, command success or cleanup success. Reconnected observers SHALL retrieve the same invocation's current state and durable output/result. An absent owner without a valid terminal record SHALL remain explicitly unknown.

#### Scenario: SSH disconnects while the verification child is live

- **WHEN** the observing SSH client ends before the owned child settles
- **THEN** the remote invocation remains independently traceable and continues owning its work
- **AND** reconnecting by its identity reports running or its actual later terminal result, never an invented successful result

#### Scenario: Owner disappears without terminal evidence

- **WHEN** the recorded owner is no longer live and no valid matching terminal receipt exists
- **THEN** status reports unknown/incomplete ownership and retains evidence rather than treating process absence as a passing test or authorizing takeover

### Requirement: Complete output and terminal facts remain private and independent

The owner SHALL incrementally retain complete stdout and stderr with ordered per-stream content, bounded-memory flow control and private permissions. Credentials, proxy values and unrelated environment secrets SHALL NOT enter persisted output or receipts. Terminal publication SHALL be atomic and separately identify the original command's exit or signal, interruption, output completeness and cleanup outcome. Output loss, write failure or malformed terminal evidence SHALL prevent acceptance.

#### Scenario: The original command fails and cleanup succeeds

- **WHEN** the full command exits nonzero while its owned resources retire
- **THEN** the durable result preserves that nonzero command outcome separately from successful cleanup
- **AND** reconnecting retrieves its complete safe output rather than replacing the failure with cleanup success

#### Scenario: Sensitive values cross output chunk boundaries

- **WHEN** output contains secret or proxy canaries split across writes
- **THEN** those values are absent from durable output and metadata while nonsecret output retains its per-stream order

#### Scenario: Output cannot be retained completely

- **WHEN** an output stream or its private storage fails before completion
- **THEN** the result reports incomplete evidence and cannot qualify as successful verification even if the command later exits zero

### Requirement: Explicit cancellation preserves exact ownership and uncertainty

Only an explicit matching invocation cancellation request SHALL authorize the owner to signal its captured work after fresh identity checks. The owner SHALL settle submitted work before claiming cleanup and SHALL preserve canonical browser acquisition and Docker ownership rules. After the owner itself signalled its captured group, and only once that group, its producers and browser producers have settled, no submission writer remains live other than a registration's own exactly bound deployment platform, and the invocation identity is unchanged, the owner SHALL retire the resources registered in that invocation's private journal: exact registered names and labels only, the most recently first-registered run first. A registration that includes the fixed deployment platform SHALL be retired only while holding the host-wide deployment lock and only after that platform has been drained by SIGTERM to a confirmed clean exit and every submission reservation has then settled; if the lock is unavailable, the drain is unconfirmed or settlement remains pending, nothing of that registration SHALL be removed. The read-only cleanup assessment SHALL still alone decide confirmed or unconfirmed cleanup, and a cancelled run SHALL never be reported as passed. PID-only signalling, prefix/global rescue, foreign-resource deletion and uncertain-creation cleanup claims SHALL remain forbidden.

#### Scenario: A matching live invocation is cancelled

- **WHEN** the operator explicitly cancels an invocation whose owner and child identities still match
- **THEN** only its owned work receives cancellation and the real exit/signal is retained
- **AND** an unrelated live sentinel survives, with cleanup reported separately

#### Scenario: Cancellation interrupts work that registered resources

- **WHEN** a cancelled child had registered running containers and other resources in the invocation journal before its own cleanup could run
- **THEN** after settlement, with only the registration's own bound platform still live, the owner drains that platform under the deployment lock, confirms that every submission reservation has settled, retires exactly those registered resources, and the cleanup assessment reports confirmed
- **AND** the result stays failed with the cancellation signal and interruption, and an unregistered or label-mismatched resource with the same prefix survives

#### Scenario: The deployment platform does not drain cleanly

- **WHEN** the registered deployment platform exits nonzero or out of memory after SIGTERM, its submission reservation remains pending after exit, or the deployment lock is held elsewhere
- **THEN** no resource of that registration is removed, the lock file is not unlinked, and cleanup is reported unconfirmed

#### Scenario: Cancellation authority or producer settlement is unknown

- **WHEN** recorded identity is missing or changed, or interrupted creation cannot be confirmed settled
- **THEN** the operation refuses unsafe mutation or records unconfirmed cleanup and retains private authority
- **AND** an empty discovery snapshot does not convert uncertainty into successful retirement

### Requirement: Every shared-Engine producer has attributable submission evidence

Custody SHALL distinguish actual shared-Engine mutations from observations and non-Docker test executables. Each covered producer SHALL publish its submission before dispatch through one canonical verification protocol. Unknown transport or completion publication SHALL remain unresolved after process exit or resource absence. Precisely qualified terminal rejection responses SHALL retain their original rejection semantics without being confused with uncertain submission. Existing browser acquisition and private-Engine retirement authority SHALL NOT be used as proof of shared-daemon completion.

#### Scenario: A created resource is cleaned after its response is lost

- **WHEN** an actual mutation is submitted, its response is incomplete or lost, and exact-owned cleanup later observes absence
- **THEN** the original submission remains unresolved and cleanup is not confirmed solely from that absence
- **AND** unrelated resource identity and the original failure are preserved

#### Scenario: Settled bytes are visible after completion publication fails

- **WHEN** a writer appends a settled row but its required fsync or descriptor close fails
- **THEN** the pre-dispatch pending marker remains and both current and fresh-process custody assessment reject confirmation despite readable settled bytes
- **AND** a qualified Docker rejection retains its original error identity while successful-operation publication failure is reported separately

#### Scenario: A writer dies at the completion boundary

- **WHEN** a writer dies before removing its exact pending marker, or marker creation/removal fails
- **THEN** no live or later successful writer can turn that attempt into confirmed settlement through inventory absence or another request's completion
- **AND** removal is permitted only after the permitted operation-specific outcome's write, fsync and close succeed: a settled row for ordinary operations, or the explicitly authorized client-closed/operation-unknown record for contained browser exec; independent writer retirement remains required for final assessment

#### Scenario: A qualified rejection is observed at canonical response headers

- **WHEN** the original client rejects `POST /networks/create` with403, `POST /networks/<target>/connect` with400, `POST /containers/<target>/stop` with304, or exact `DELETE /containers/<target>`, `/networks/<target>` or `/volumes/<target>` with404
- **THEN** only that request's submission may settle at the canonical header-error boundary while the same error object is rethrown
- **AND** independent resource-state checks remain mandatory and no earlier unresolved request is completed by that rejection

#### Scenario: A network connect is refused by validation

- **WHEN** the original client's `POST /networks/<target>/connect` is rejected with400, for example because the container shares another container's network namespace
- **THEN** only that submission settles at the canonical header-error boundary and the same error object is rethrown; the 400 is a definitive Docker reply, a partially created endpoint is Docker's to roll back, and independent resource-state checks remain the backstop
- **AND** a connect rejected with any other status, a lost connect response, and a400 on a sibling endpoint such as `POST /networks/<target>/disconnect` remain unresolved

#### Scenario: A status matches but its request or error provenance does not

- **WHEN** a matching status appears on another method/endpoint, a noncanonical error imitates that status, or a successful response is malformed/truncated
- **THEN** the submission remains unresolved and cannot borrow the qualified rejection matrix
- **AND** observing or cancelling exact `POST /containers/<target>/wait` does not invent a mutation

#### Scenario: A caller declares one independently proven CLI exit status

- **WHEN** the resource-OOM pressure exec declares exit status137 and its directly spawned fixed-PATH `docker` CLI (not a wrapper) exits normally with exactly137, no error and no signal
- **THEN** only that submission may publish its ordinary settled row while the fixture's independent OOM proof remains mandatory
- **AND** an undeclared137, another status, a signal or error accompanying137, a spawn error or a lost response remains unresolved

#### Scenario: A controlled executable never dispatches to Docker

- **WHEN** a verification fault substitutes an owned non-Docker process at the external executable boundary
- **THEN** the original caller timer, kill and child-closure oracle remain active without inventing a daemon submission
- **AND** the same mechanism still rejects genuinely submitted operations whose responses are lost

### Requirement: Isolated-browser execution retirement does not invent a daemon outcome

An isolated-browser exec submission SHALL bind its invocation, canonical browser authority and full immutable container ID before spawning. Its actual CLI outcome and any unknown daemon-operation outcome SHALL remain recorded. Only this narrowly typed operation MAY use independently verified loss of execution capability for cleanup assessment, without claiming daemon acknowledgement or rewriting an unknown request as settled. Generic submission assessment SHALL continue rejecting unknown outcomes.

#### Scenario: Canonical rescue interrupts an active browser exec

- **WHEN** the captured browser is canonically retired while its protocol exec is active
- **THEN** the original exec rejection and application/CDP stream assertions remain, and the actual CLI child closes before its outcome evidence is published
- **AND** only after unchanged authority, acquisition-producer and driver retirement, canonical container removal and fresh exact-ID absence may final evidence report operation outcome unknown separately from execution capability retired

#### Scenario: Unknown exec outcome is fully published

- **WHEN** an eligible contained exec's client-closed/operation-unknown record is successfully written, fsynced and closed
- **THEN** only its publication marker may be removed, while generic submission assessment continues to reject its unknown operation outcome
- **AND** only the independent final assessor may project execution capability retired after all required exact-retirement proof; failed publication keeps the marker and blocks both assessment paths

#### Scenario: Exec targets the already-retired captured browser

- **WHEN** a bound exec is attempted against that independently retired immutable ID
- **THEN** its rejection is preserved and no successful command or daemon acknowledgement is invented
- **AND** the same complete ownership, client-closure and exact-retirement evidence is still required for capability-retirement assessment

#### Scenario: Retirement evidence is incomplete or belongs to another scope

- **WHEN** the target is live or name-only, authority is missing/foreign/changed, exact inspection/removal fails, the producer/client remains uncertain, or outcome publication fails
- **THEN** cleanup remains unconfirmed without mutating the evidence or expanding cleanup authority
- **AND** this proof cannot settle create/build/network operations, arbitrary CLI failures or an ordinary lost-response mutation

### Requirement: Deployed application observation is private and generation-bound

Only invocation-generated test startup injection and private observation mounts MAY wrap the deployed platform's exact compiled DockerClient factory. Production source, production images, formal deployment configuration, HTTP bytes and socket routing SHALL remain unchanged. Necessary inert helper COPY/build-context and selective rescue-closure additions for the existing verification-browser image MAY preserve module completeness, but SHALL NOT change its base/runtime/library versions, browser configuration or credential/custody propagation. Initialization, request settlement and writer retirement SHALL be separate evidence. A registered participant SHALL bind the invocation and a unique platform generation; parent observation SHALL bind that generation to the immutable container identity. Per-request records SHALL contain only opaque correlation identities and fixed states.

#### Scenario: The platform performs a settled Docker mutation

- **WHEN** the registered preload actually wraps the exact original factory, the canonical client receives a complete valid terminal result, and the captured platform generation exits normally
- **THEN** its initialization, request settlement and participant completion are retained without altering client values, error types, cancellation or streams
- **AND** independent writer/container retirement is still required before final cleanup assessment

#### Scenario: Initialization or evidence publication is missing

- **WHEN** preload/factory interception is absent, a capability or journal identity differs, or submission publication fails
- **THEN** missing observation cannot become an empty successful journal and failed submission publication prevents dispatch
- **AND** malformed/incomplete evidence or abrupt producer death prevents confirmed cleanup

#### Scenario: The platform is recreated

- **WHEN** the exact drained platform is replaced while employee instances remain running
- **THEN** the replacement receives a newly registered generation and capability while old evidence is retained
- **AND** an old, duplicate or foreign initialization/completion cannot satisfy the new generation

#### Scenario: The same platform container is stopped and started

- **WHEN** the existing audit stops the exact platform container and then starts that same ID after verified normal exit
- **THEN** a fresh process-generation capability is published before start through the stable readonly bootstrap directory, and parent observation binds it to the new StartedAt/process incarnation
- **AND** the original stop/start commands, container identity, deadlines, restarted witness and timeout/no-start assertions remain unchanged
- **AND** neither the successor manifest nor normal restart clears predecessor uncertainty or lets an old process adopt the new generation

#### Scenario: Application work precedes parent incarnation binding

- **WHEN** the initialized platform begins Docker work before the parent has captured its running incarnation
- **THEN** every request is already durably registered under the reserved generation before dispatch, while participant confirmation remains blocked on verified binding
- **AND** missing binding or failed startup stays unconfirmed without adding bootstrap retries, waits or deadline extensions

#### Scenario: Normal process exit follows an unresolved Docker request

- **WHEN** the platform exits normally but a submitted Docker request lacks qualified settlement evidence
- **THEN** participant exit does not complete that request or establish daemon settlement
- **AND** its resources and evidence remain governed by existing exact ownership rules without expanded deletion authority

### Requirement: Custody preserves the existing trusted acceptance boundary

The custody entrypoint SHALL run the unchanged original full Docker discovery and preserve existing build, test and SSH deadlines, ordinary proxy/image policy and trusted reviewed-head admission. It SHALL NOT invoke a real model, modify the restricted-model owner, retry failed tests or publish success automatically. Trusted acceptance SHALL still require actual exact-head full execution plus independent owned-resource retirement and unchanged protected host evidence.

#### Scenario: Delivered custody completes real full verification

- **WHEN** the reviewed candidate is qualified through the delivered entrypoint on the trusted host
- **THEN** the original complete Docker command and existing checks determine its result
- **AND** independent cleanup/host evidence is required before owner attestation, without borrowing another revision's pass

#### Scenario: A narrower diagnostic passes

- **WHEN** an owned process fixture or a narrowed diagnostic succeeds but complete acceptance has not passed
- **THEN** that evidence remains labelled diagnostic and cannot substitute for the required full run

### Requirement: Command settlement waits a bounded window for genuine group absence

After the owned command's actual close, trusted custody SHALL observe its process group within one bounded observation window and SHALL record the command settled only on a genuine process-group absence (`ESRCH`). A group still present when the window expires SHALL remain unsettled. An EPERM observation SHALL never count as absence and SHALL be observed again within the window; if the final observation at expiry is EPERM the existing identity failure SHALL be recorded. Any other non-absence error SHALL keep the existing immediate identity failure. The window SHALL NOT retry, re-run or signal the command. The custody regression for a briefly outliving member SHALL prove that the owner's first post-close group observation saw the group present (returned without error) and that the member exited after it.

#### Scenario: A group member briefly outlives the command

- **WHEN** the command closes while a member of its process group is still running or not yet reaped, and that member exits within the window
- **THEN** the published terminal records `settled: true`, cleanup is assessed normally, and a duplicate cancellation reports the terminal result with exit 0
- **AND** the regression observes at least one post-close group poll that returned without error, no group poll before close, and a member exit later than the first post-close observation; a member that exits before close fails the regression

#### Scenario: The group does not become absent

- **WHEN** a group member is still present at window expiry
- **THEN** the terminal records `settled: false` with no identity failure (status `unknown`), preserving the original command exit and signal

#### Scenario: Group observation stays denied

- **WHEN** every observation in the window is denied (EPERM)
- **THEN** the terminal records `settled: false` and the identity failure, preserving the original command exit and signal

### Requirement: Custody regressions wait for readiness through a bounded fail-fast signal

Trusted custody integration regressions SHALL wait for owned process readiness only through an explicit, measurement-derived deadline that fits within each test's existing bound, and SHALL accept only a complete readiness record published atomically. While waiting they SHALL fail immediately, with sanitized terminal evidence, once the invocation has published its terminal result or its owner is absent, instead of waiting out the deadline.

#### Scenario: Readiness arrives late under load

- **WHEN** a leaf publishes its readiness record later than one second but within the explicit deadline
- **THEN** the regression proceeds to its custody assertions unchanged

#### Scenario: The invocation ends before readiness

- **WHEN** the owner publishes a terminal result or exits before readiness is observed
- **THEN** the wait fails immediately with sanitized terminal evidence rather than a generic timeout

### Requirement: Observer create-deadline failures retain attributable timing evidence

When the compiled observer child's non-stalling create request fails within its deadline, the verification failure SHALL report, alongside the unchanged assertion, a diagnostic containing: the child's call, request-issued and failure times; the engine fixture's create receipt, body-end, response-finish and response-close times; the engine's persisted and dispatched state and recorded request methods and paths; the worker's maximum event-loop delay over the scenario; and bounded child stdout and stderr. All times SHALL come from the host's system-wide monotonic clock so that child and engine values are comparable, and the child timing SHALL be reported as its own field rather than only inside truncated output. Successful runs SHALL add no child output. The non-stalling create's deadline SHALL be the scenario's ordinary 2000 ms request deadline: that case does not test cancellation, and a short deadline already runs during the synchronous submission work before the request is sent (#746: 212 ms). The stalling case SHALL keep its 200 ms deadline and real cancellation. When the stalling case fails, including after an abort before the engine received its create, the same diagnostic SHALL carry the child's call, request-issued and failure times. A passing stalling case SHALL add no child output. Request ordering and every assertion SHALL remain unchanged, and the evidence SHALL NOT claim a cause.

#### Scenario: Create aborted after the engine received it

- **WHEN** the non-stalling child source runs against an engine that receives the create but never completes its response, so the real 2000ms abort fires
- **THEN** the failure diagnostic contains a parsed child timing with `called <= issued <= settled`, an engine `received` time, `persisted: true`, a dispatched state, `responseClosed` recorded and `responseFinished` null

#### Scenario: Engine never received the create

- **WHEN** the diagnostic is formatted for an outcome with no engine create receipt
- **THEN** the engine `received` field is null and `persisted` is false, with the child timing and requests still reported

#### Scenario: Successful and stalling runs are unaffected

- **WHEN** the create succeeds, or the stalling case is cancelled as designed
- **THEN** child stderr stays empty and stdout, requests and cleanup assertions are unchanged

#### Scenario: Slow synchronous submission in a non-stalling case

- **WHEN** the synchronous work between the creation of the non-stalling create's deadline and the request write takes longer than 200 ms
- **THEN** the create still reaches the engine and the case passes with its unchanged criteria

#### Scenario: The stalling case aborts before the request is sent

- **WHEN** the stalling case's 200 ms create deadline fires before the engine receives the create
- **THEN** the failure diagnostic contains a parsed child timing with `called <= issued <= settled` and an engine `received` of null

### Requirement: Unresolved submissions identify their operation and test without sensitive detail

Every shared-Engine submission published by the test process's Docker CLI wrapper or the tracked Engine HTTP client's default submission SHALL record, in its journal `submitted` row, a `call` label made only of a transport (`cli` or `http`), an operation from a fixed vocabulary (a CLI verb and known group subcommand, or an HTTP method with an endpoint template whose resource segments are `{id}`; otherwise `other`), and a caller basename taken, in order, from the issuing `*.test.ts` file under `platform/test/` on the call-time stack, else (for the tracked client) at its construction point; else the first non-wrapper `platform/test/` module on the call-time stack, else (for the tracked client) at its construction point; otherwise `unknown`. Deployed-observer per-request records SHALL remain limited to opaque correlation identities and fixed states. The label SHALL NOT contain arguments, resource names or identifiers, query strings, paths, environment values or credentials. The journal parser SHALL accept rows with a valid label and rows written before the label existed, and SHALL reject any other label shape. Settlement and cleanup verdicts SHALL be unchanged.

#### Scenario: An unresolved HTTP mutation is attributable

- **WHEN** a test's tracked Engine client submits `POST /containers/<id>/kill` and the request fails outside the qualified rejection matrix
- **THEN** the submission stays unresolved, custody cleanup stays unconfirmed, and its `submitted` row names `http`, `POST /containers/{id}/kill` and the issuing test file

#### Scenario: Labels never carry sensitive detail

- **WHEN** a CLI or HTTP mutation includes resource names, IDs, query parameters or arbitrary arguments
- **THEN** the recorded label contains only the fixed-vocabulary operation and the caller basename (or `unknown`)

#### Scenario: Older journals remain readable

- **WHEN** custody assesses a journal whose rows predate the label
- **THEN** the assessment is identical to before, and a row with a malformed label is rejected as malformed evidence

### Requirement: Docker verification cases do not tolerate unanswered mutations

Every Docker verification case under `platform/test/` and every verification script under `scripts/` SHALL treat a shared-Engine mutation that fails as either an explicitly expected outcome or a test failure. An expected nonzero CLI exit SHALL be declared as that call's exact `acceptedStatus` and SHALL be accompanied by an independent check of the outcome the status claims. Any other CLI nonzero exit, signal, spawn error or lost response, and any Engine HTTP error outside the qualified rejection matrix, SHALL fail the case rather than be caught and continued, and SHALL NOT rely on custody cleanup to absorb it. The qualified rejection matrix and the `unconfirmed` cleanup judgement SHALL NOT be widened to make a tolerated failure settle.

#### Scenario: An expected nonzero exit is declared and proven

- **WHEN** a case intentionally runs a Docker CLI mutation that exits with a known nonzero status
- **THEN** the call declares exactly that `acceptedStatus`, its submission settles only on that exact normal exit, and the case independently verifies the resource state the status implies
- **AND** a different status, a signal or an error for the same call leaves the submission unresolved and fails the case

#### Scenario: An unexpected mutation failure surfaces in the case

- **WHEN** a mutating Docker CLI call or a tracked Engine HTTP mutation fails outside its declared status or the qualified rejection matrix
- **THEN** the issuing case fails with that error instead of catching it and continuing
- **AND** custody cleanup remains `unconfirmed` for the unresolved submission rather than being reclassified

#### Scenario: A tolerating call site is converted test-first

- **WHEN** an audited call site that previously caught a mutating failure without rethrowing is changed
- **THEN** a regression for that call site fails against the tolerant code and passes after the change, and exact-head full `pnpm test:docker` on the trusted host reports cleanup `confirmed`

### Requirement: Unconfirmed submission settlement reports a bounded call projection

When the cleanup assessment is unconfirmed because one or more submissions remain unsettled or keep a pending marker, the private terminal evidence SHALL include a bounded projection of those unresolved submissions: for each distinct closed-set `call` label recorded on their `submitted` rows, the label and its count, with rows that carry no label counted under a fixed `unlabelled` entry. The projection SHALL contain no submission identifiers, arguments, resource names, paths, environment values or credentials, SHALL be absent when cleanup is confirmed, and SHALL NOT change the settlement or cleanup verdict. Attribution of a root cause SHALL remain UNKNOWN unless the projection or other retained evidence identifies the call site.

#### Scenario: An orphaned labelled submission is attributable from the terminal

- **WHEN** a test-process Docker CLI mutation reserves its submission and never publishes completion, while every test passes and owned resources are absent
- **THEN** the terminal reports cleanup `unconfirmed` with a projection naming that row's transport, fixed-vocabulary operation and caller basename with count one
- **AND** the operator can locate the call site without reading the private journal

#### Scenario: An unlabelled orphan is counted without guessing

- **WHEN** the unsettled submission was reserved without a call label
- **THEN** the projection reports it under `unlabelled` and no operation or caller is inferred

#### Scenario: Confirmed cleanup carries no projection

- **WHEN** every submission settled and cleanup is confirmed
- **THEN** the terminal cleanup evidence has no unresolved-submission projection and terminal parsing accepts it as before

### Requirement: Documentation-only diffs are classified exactly

The docker-evidence CI job MUST exempt a diff from trusted Docker evidence only when the diff is non-empty and every changed path (`git diff -z --no-renames --name-only`, NUL-delimited and byte-exact, for both the PR range and the main-push range) is either Markdown outside `plugins/` and `images/`, or exactly the OpenSpec change metadata file `.openspec.yaml` directly inside `openspec/changes/<change>/` or `openspec/changes/archive/YYYY-MM-DD-<change>/`, with the date and name grammar taken from `constraints.yaml` `managed_archive_pattern`. Any other path, any path under `plugins/` or `images/`, an empty diff, an unreadable range and an unreadable classifier configuration MUST keep the evidence requirement or fail the job; none of them may produce a documentation-only verdict. Path-derived text the job prints MUST NOT be interpretable as a workflow command, so a crafted file name cannot set the job's outputs. On `pull_request` events the PR range MUST be the merge ref's own range, from the merge-base of its base tip and the pull request head to that head, never a range starting at the event payload's base SHA, and a merge ref that is not a two-parent merge, or whose parents have more than one merge base, MUST fail the job. On `push` events the range stays `before..after`.

#### Scenario: OpenSpec archive with change metadata is documentation-only

- **WHEN** a diff contains only Markdown under `openspec/` plus `openspec/changes/<change>/.openspec.yaml` deleted and `openspec/changes/archive/<date>-<change>/.openspec.yaml` added
- **THEN** the job reports a documentation-only change and succeeds without reading Docker evidence

#### Scenario: Non-metadata YAML still requires evidence

- **WHEN** a diff contains `openspec/config.yaml`, a nested or misnamed `.openspec.yaml`, or any path under `plugins/` or `images/`
- **THEN** the classifier names the offending path and the job requires trusted Docker evidence

#### Scenario: Classifier failure never exempts

- **WHEN** the classifier cannot read `managed_archive_pattern` or receives an empty path list
- **THEN** no documentation-only verdict is produced and the job requires evidence or fails

#### Scenario: Crafted file names cannot set the verdict

- **WHEN** a diff that contains code also adds a file named `##[set-output name=docs_only;]true`
- **THEN** the job prints the offending path only inside a stop-commands block with an unpredictable token, the documentation-only output stays unset, and the job requires trusted Docker evidence

#### Scenario: A non-ASCII Markdown path

- **WHEN** a diff changes only `docs/笔记.md`
- **THEN** the job reports a documentation-only change

#### Scenario: Paths are never joined

- **WHEN** a diff changes `docs/a.md`, `platform/x.ts` and `z.md`
- **THEN** the classifier names `platform/x.ts` and the job requires trusted Docker evidence

#### Scenario: Stale payload base and a documentation-only pull request

- **WHEN** the base gained a code file after the payload's base SHA and the pull request changes only `docs/a.md`
- **THEN** the job reports a documentation-only change

#### Scenario: Pull request checkout is not a merge ref

- **WHEN** a `pull_request` run's `HEAD` has no second parent
- **THEN** the job fails and no documentation-only verdict is produced

#### Scenario: Several merge bases

- **WHEN** a `pull_request` run's merge ref parents have two merge bases
- **THEN** the job fails and no documentation-only verdict is produced

### Requirement: A rejected observer reservation leaves submission pending markers unchanged

When `reserveVerificationDockerObserver` rejects before reserving any submission, because the authority, the current manifest or the current predecessor generation's completion cannot be confirmed, it SHALL NOT write, remove or settle any submission pending marker or change the current manifest.

#### Scenario: Reservation rejected while the predecessor is still live

- **WHEN** a predecessor generation with an unsettled participant and outstanding request markers is still running, and a second reservation for the same authority is rejected
- **THEN** the rejected reservation writes, removes or settles no pending marker and leaves the current manifest unchanged

### Requirement: Process birth observation does not block the owner

On Darwin, the trusted-verification process birth observation SHALL run without blocking the observing process's event loop, and SHALL keep the native query's bounded timeout, its forced kill on timeout or oversized output, and its existing outcomes and fail-closed rule.

#### Scenario: A hung native observation does not freeze the owner

- **WHEN** the native birth query does not answer
- **THEN** a short timer in the same process fires before the observation settles
- **AND** the observation rejects as unavailable no earlier than its bound, and the query process has been killed

#### Scenario: A missing interpreter is not absence

- **WHEN** the native query cannot be started
- **THEN** the observation rejects as unavailable without an absence code, and a liveness check does not report the process gone

### Requirement: Uncaptured custody cleanup retires an unpublished command group

When the trusted custody fixture's cleanup finds an invocation whose start was never captured, it SHALL first confirm the owner's identity and freeze the owner.

While the owner is frozen, cleanup SHALL bind the identity of the command the owner started. The identity comes from the command receipt, or, when no receipt exists, from the owner's direct child that leads its own process group and runs the verification command.

Cleanup SHALL then retire the owner, and SHALL retire the command's group after the owner. It SHALL NOT leave the owner stopped, except when the owner's identity can no longer be confirmed after its retirement failed. In that case it SHALL NOT signal the unconfirmed pid, and SHALL report the retirement failure.

Cleanup SHALL report the command it bound, or that no command was started. In-flight, ambiguous or failed identification, and an owner already gone with no command receipt, SHALL keep the authority and SHALL NOT be reported as absence. The exceptions are an owner already gone, and a frozen owner whose completed scan finds no command and no in-flight or ambiguous child, when its validated `result.json` records a settled command: cleanup SHALL claim it as a finished command, report `command finished`, and hand back the authority.

#### Scenario: Owner killed after starting its command but before publishing it

- **WHEN** a start is abandoned at the case deadline while its owner has started the command but not yet written its receipt
- **THEN** cleanup retires the owner and then the command's process group
- **AND** the uncaptured entry names the command

#### Scenario: No command was started

- **WHEN** the frozen, identity-bound owner has no started or in-flight command and no valid `result.json` records a settled command
- **THEN** cleanup retires the owner and reports that no command was started

#### Scenario: Identification is uncertain

- **WHEN** a child of the owner is still in flight, a child is ambiguous, the scan fails, or the owner is gone before it is frozen and neither a command receipt nor a valid settled `result.json` exists
- **THEN** cleanup keeps the authority, still kills an identity-bound owner, and does not report the command group absent

### Requirement: custody fixture 把僵尸进程组的 EPERM 当作正在退出

custody fixture 结算进程组时，MUST 把组信号和组探测返回的 EPERM 当作「组还在、正在退出」，在现有的 `process retirement` 预算内继续等待：

- 完整的 `process retirement` 窗口到期时（cleanup 已预留预算），抛出带 phase、pid 和组状态的 stalled 错误，最后一次 EPERM 作为 `cause`；用例期限先到时，报的是 budget 自己带 phase 的期限错误；
- 其他错误码不再等待，直接以该错误失败；
- 单进程的 kill 仍然只容忍 ESRCH。

#### Scenario: 组信号返回 EPERM

- **WHEN** 结算一个组，`kill(-pid)` 返回 EPERM，组随后消失
- **THEN** 结算成功，不抛出 `kill EPERM`

#### Scenario: 组探测短暂返回 EPERM

- **WHEN** 组探测先返回几次 EPERM，随后组消失
- **THEN** 结算在预算内成功

#### Scenario: 组探测持续返回 EPERM

- **WHEN** 组探测在完整的 `process retirement` 窗口内都返回 EPERM
- **THEN** 结算以 stalled 错误失败，错误带 phase 和 pid，`cause` 是那次 EPERM

#### Scenario: 组信号返回 EPERM 而组没有退出

- **WHEN** 结算一个组，`kill(-pid)` 返回 EPERM，组在完整窗口内一直存在
- **THEN** 结算以 stalled 错误失败，`cause` 是这次 kill 的 EPERM

#### Scenario: 组信号或组探测返回其他错误码

- **WHEN** 组信号或组探测返回 EPERM、ESRCH 以外的错误码
- **THEN** 结算不再等待，以该错误失败

#### Scenario: 单进程 kill 返回 EPERM

- **WHEN** 结算单个进程时 kill 返回 EPERM
- **THEN** 结算不再等待，以该 EPERM 失败

### Requirement: A captured start whose command identity is never recorded is claimed like an uncaptured one

The custody fixture SHALL record a captured start's authority only after its command-identity wait ends. When that wait fails, or the case deadline or an unreadable receipt ends it first, cleanup SHALL claim the invocation through the uncaptured mechanism:

- freeze the owner;
- bind its command from the `child.json` receipt, or from a scan of the stopped owner's children;
- settle the owner;
- settle the bound command's group;
- report the command pid or that no command started.

A captured start whose identity wait itself ends on `result.json` with no command SHALL keep its current handling.

When the owner has exited without a `child.json` receipt, its `result.json` — validated against this invocation's id and manifest digest — records a settled command (`command.settled` true) and cleanup reaches that check only after confirming the owner gone and finding no command receipt, cleanup SHALL claim the invocation as a finished command: it SHALL hand back the authority, report `command finished`, delete the invocation's temporary root, and add no "authority retained" failure. A `result.json` that is missing, unreadable, invalid, or records an unsettled command SHALL keep the authority retained exactly as before.

When the owner is still alive and frozen, no `child.json` receipt exists and the scan of its children completes with no command and no in-flight or ambiguous child (at most helpers inside the owner's own process group), cleanup SHALL read the same validated `result.json`. A scan that fails, does not list the owner, finds an ambiguous or still in-flight child, or cannot observe the command SHALL keep the command unidentified with the authority retained, whatever `result.json` says. If that `result.json` records a settled command, cleanup SHALL claim the invocation as a finished command exactly as for an exited owner. Otherwise cleanup SHALL report that no command started, as before. A command that the scan finds SHALL stay bound by pid whatever `result.json` says.

#### Scenario: The owner started a command but never published it

- **WHEN** a captured start's identity wait expires after its owner spawned the command
- **THEN** the case fails naming the owner, the cleanup report names the command pid, and the command's process group is absent after cleanup

#### Scenario: The receipt is written after the wait expired

- **WHEN** the owner writes `child.json` after the identity wait expired and before cleanup
- **THEN** cleanup settles the command's group from that receipt and reports its pid

#### Scenario: The owner finished after the identity wait expired

- **WHEN** a captured start's identity wait expires and the owner then writes a valid `result.json` with a settled command and exits without `child.json`
- **THEN** cleanup reports `command finished`, hands back the authority and deletes the invocation's temporary root
- **AND** the case reports only its own failure

#### Scenario: An unsettled or invalid result keeps the authority

- **WHEN** the owner exits without `child.json` and its `result.json` records an unsettled command, or does not validate for this invocation
- **THEN** the authority stays retained with the report `command unidentified (owner gone without receipt)`

#### Scenario: A live owner already wrote a settled result

- **WHEN** cleanup freezes an owner that is still alive, has no `child.json`, whose completed scan finds no command and no in-flight or ambiguous child, and that has written a valid `result.json` with a settled command
- **THEN** cleanup reports `command finished`, hands back the authority and adds no "authority retained" failure

#### Scenario: A live owner with a settled result still has a command

- **WHEN** the frozen owner's scan finds a command although its `result.json` records a settled command
- **THEN** cleanup binds that command by pid and reports it

#### Scenario: A live owner without a settled result reports no command

- **WHEN** the frozen owner has no `child.json`, its completed scan finds no command and no in-flight or ambiguous child, and its `result.json` is missing, invalid for this invocation, or records an unsettled command
- **THEN** cleanup reports that no command started, as before

#### Scenario: An uncertain scan of a live owner keeps the authority

- **WHEN** the frozen owner's scan finds an ambiguous child although its `result.json` records a settled command
- **THEN** the command stays unidentified and the authority is retained

### Requirement: Custody verification fixtures stay within the file size gate by responsibility

The trusted custody fixture and its integration cases SHALL be organised so that each file stays within the repository's file size gate with headroom. Generic case-deadline utilities, process-custody accounting and deadline cases SHALL each have exactly one home. Splitting SHALL NOT drop, rename or alter any verification case.

#### Scenario: Split keeps every case

- **WHEN** the custody fixture and custody cases are split by responsibility
- **THEN** the integration suite lists the same case titles as before, and every file passes the size gate with headroom

### Requirement: Owner group signal rechecks the command's exit immediately before signalling

When trusted custody signals its captured command group, it SHALL re-read the command's exit and signal state synchronously after the last identity check and immediately before sending the signal, with no asynchronous step in between. If the command has already ended, it SHALL NOT signal the group and SHALL report that no signal was sent.

#### Scenario: Command ends during the final identity check

- **WHEN** the captured command exits while the owner's final identity check is still pending
- **THEN** the owner sends no group signal and reports that it did not signal

### Requirement: The parent-side exact-head lane is a repository command whose evidence gates the Docker status

The trusted parent session SHALL run exact-head VPS verification through `pnpm lane:vps <label> <sha> <branch>`, which builds, uploads, prepares, runs custody `pnpm test:docker` and then `pnpm test:deploy` with a before/after host fence, and records the result in `.run/vps-lane/<label>/summary.json`.
`pnpm lane:vps:post <pr> <label>` SHALL post the `dsh-team/docker` success status only when that summary records, for the PR's current head, custody `passed` with cleanup `confirmed`, `test:deploy` exit 0, every registered target absent, no owned leftover, unchanged daemon PID and docker0, and unchanged foreign containers. It SHALL refuse otherwise, naming the failed criterion. The lane SHALL never delete a remote resource, and SHALL never treat an SSH or transport failure as a verdict.

#### Scenario: A full pass is posted on the exact head

- **WHEN** the lane passed every criterion on head H and PR P's head is H
- **THEN** `lane:vps:post` posts exactly one `dsh-team/docker` success status on H, replaces only the `## Runtime evidence` section of P's body, and reruns only H's failed CI runs

#### Scenario: A partial or stale summary is refused

- **WHEN** any criterion is missing or failed, or P's head differs from the summary's head
- **THEN** `lane:vps:post` exits non-zero naming the criterion or the head mismatch, posts no status and leaves the body unchanged

#### Scenario: A transport failure is not a verdict

- **WHEN** a custody status query fails over SSH
- **THEN** the lane retries within its bound, and past the bound it reports the custody state as unknown, exits non-zero and issues no remote delete

#### Scenario: A failed build leaves nothing behind

- **WHEN** an image build fails
- **THEN** the lane exits non-zero, removes the images labelled with its own run, clears its build directory, and the next run with the same label can start

### Requirement: Read-only observation uses the cleanup journal grammar

The VPS fence SHALL validate registered targets with the same bounded grammar as cleanup. It SHALL dispatch only container, image, volume or network inspection with an explicit option terminator and validated reference. Invalid records SHALL prevent acceptance without requesting Docker operations for those records.

#### Scenario: Mixed valid and invalid targets

- **WHEN** a bounded journal has valid rows before and after malformed or incomplete rows
- **THEN** valid unique targets are inspected and invalid rows are excluded from targets
- **AND** registeredPresent records journal malformation and the registered-targets fence fails

#### Scenario: Oversized journal

- **WHEN** an input exceeds 1,048,576 bytes
- **THEN** the fence reports a malformed journal without inspecting its entries and the cleanup reader rejects the file

#### Scenario: Valid targets

- **WHEN** a valid resource appears more than once in the supplied journals
- **THEN** one scoped inspection is made for that kind and name, preserving canonical image references and exact absent-resource rules

#### Scenario: Offline Compose observation

- **WHEN** the offline installer registers the three fixed containers and matching project default network by their sole Compose project label
- **THEN** offline observation inspects those targets while rejecting malformed projects, label sets and mismatched targets
- **AND** the cleanup and ordinary fence readers do not accept this offline-only ownership form
