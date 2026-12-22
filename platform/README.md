# Platform service

Runtime contracts of the platform process: configuration, startup and shutdown, the administrator CLI and the platform image.

Moved verbatim from the root `AGENTS.md`; normative behaviour lives in the OpenSpec specs (`openspec/specs/`, `openspec/changes/`). Keep this file current in the same change as the code it describes.

## Local development

`pnpm dev` builds the web package, then uses the native Node watcher. A missing `.env` is optional: supply required configuration through the environment. When `.env` exists at launch, Node retains its own parsing and inherited-environment precedence; source/import changes still reload the application. Restart `pnpm dev` after creating an env file that was absent at launch. The foreground launcher never creates an empty file or changes `dev:bg`/production startup. `pnpm test:integration platform/test/dev-watch.integration.test.ts` exercises native watch startup/reload and unreadable-input rejection with owned nonsecret process fixtures; real source-main health still requires the configured Docker Engine.

Prerequisites (moved from the root `AGENTS.md`):

- Run `pnpm install` after clone. It needs Node and pnpm at the versions in `.tool-versions`, plus `hurl`, `shellcheck`, and `gitleaks` on `PATH`.
- Python 3 with standard-library `pty`/`termios` support is required for administrator CLI terminal integration verification on POSIX hosts; missing prerequisites fail rather than skip that coverage.
- `pnpm dev` builds the web package and runs the native Node watcher; a missing `.env` is optional (`platform/README.md` § Local development).
- The source and built entrypoints need a real Docker Unix socket and await reconciliation; `pnpm e2e` provisions its own private Docker/containerd runtime on a nonroot Linux host with sudo (`scripts/README.md` § Fresh-data e2e runtime).

## Configuration

Subnet pool, upstream mode and platform container name (`PLATFORM_SUBNET_POOL`, `PLATFORM_UPSTREAM_MODE`, `PLATFORM_CONTAINER_NAME`): `platform/src/orchestrator/README.md`.

- `.env.example` is the single inventory for platform inputs and Compose-only inputs, which are namespaced `DEPLOY_*` with one named exception, `PLATFORM_IMAGE`. `PLATFORM_INSTANCE_FONTS_DIR` is optional, and empty means unset. A nonempty value must be an absolute readable directory, otherwise startup fails naming the variable without echoing it. Every newly created employee instance gets it bound read-only at `/usr/share/fonts/truetype/custom`. Compose mounts it at the same path in the platform container (`docs/DEPLOY.md` §3). Copy it to `.env`; invalid platform values stop startup. A run that does not go through the delivered Compose (`pnpm dev`, `pnpm dev:bg`, `pnpm start`) must either delete both `DOCUMENT_SERVER_*` lines (the bundled Document Server is then unconfigured and Office unavailable) or fill both with nonempty values: the copied example carries the literal container name with an empty JWT and fails before listening, naming `DOCUMENT_SERVER_JWT_SECRET`. A stage-1 `.env` without those lines is unchanged. Host-run lifecycle development must explicitly select `published-loopback`. Unset `PLATFORM_MANAGED_CONFIG_DIR` defaults to `<dataDir>/managed-config` and resolves to an absolute path. Compose-only `DEPLOY_DOCKER_GID` is not a platform runtime field; configuration inventory checks must account for both real consumers without unused fields or blanket exclusions.

- `pnpm lint:config` (included in `pnpm lint` / `pnpm check`) matches three consumer classes to active assignments in `.env.example`, rejecting both undocumented and unconsumed names: literal platform reads of `PLATFORM_*`, plus the Compose interpolation of `PLATFORM_IMAGE` (the one `PLATFORM_*` only Compose consumes), with every Compose-interpolated `PLATFORM_*` also required in `.env.example` and any one the platform does not read, other than `PLATFORM_IMAGE`, rejected as compose-only with a pointer to the `DEPLOY_*` namespace; Compose-only `DEPLOY_*` interpolation; and `DOCUMENT_SERVER_*`, consumed by literal platform reads and Compose interpolation together (`DOCUMENT_SERVER_CONTAINER_NAME` counts only as a platform read because Compose writes the name literally; `DOCUMENT_SERVER_JWT_SECRET` counts on both sides). Comments, error strings and escaped dollars are not consumers; unsupported dynamic environment reads fail rather than disappearing. Compose flow collections, block scalars and multiline quotes fail explicitly: use the delivered block-mapping/single-line scalar form rather than obtaining an incomplete inventory. Guardrails mutate only their disposable copy.

- `PLATFORM_HOST` accepts bare IPv4/IPv6 or an ASCII DNS hostname (optional trailing dot), not a URL, host:port or blank value. Validation names the variable without echoing input before database/listener side effects. DNS resolution and actual bind availability are still runtime concerns; subnet validation remains at startup against persisted capacity.

## Shutdown

- Direct application close and main signals fence start admission and gateway-owned HTTP/WebSocket resources before waiting for unrelated lifecycle work. SQLite still closes only after actual service work and original owner queue tails settle.

- Application shutdown also retires accepted TCP connections that have not produced a parsed HTTP request or upgrade, including incomplete headers and accepts racing the shutdown fence. Complete headers transfer ownership away from this pre-request set before handlers run; admitted partial bodies/responses remain under normal HTTP settlement, and upgrades retain gateway ownership. Do not use blanket force-close or process exit to handle cold sockets. `pnpm test:integration platform/test/http-shutdown.integration.test.ts` proves cold/incomplete-header/late-accept retirement and real registration body/response preservation.

- Admitted HTTP responses also retain per-connection ownership through finish or cancellation. During shutdown, only the last admitted response ends that keep-alive transport; already-parsed pipelined responses and buffered bytes must finish first. The preClose drain precedes native server close because Node24 can otherwise classify an ended-but-buffered response as idle and destroy it. The same shutdown suite proves complete keep-alive registration, ordered pipelines, cancellation and an eight-MiB backpressured response. No new inactivity deadline, blanket destruction or lifecycle/database ordering change is introduced.

## Administrator deployment command

Run `pnpm --silent cli admin create <email>` from source, or `node platform/dist/cli.js admin create <email>` after building. The source wrapper requires `--silent`: plain `pnpm cli` prints its lifecycle command banner before Node validates arguments and can disclose rejected password arguments. Never supply a password in arguments; silence prevents wrapper disclosure, not shell-history or process-argument exposure. Export the existing configuration, including required `PLATFORM_PUBLIC_URL` and the intended `PLATFORM_DATA_DIR`; the CLI does not load `.env` itself. Interactive input **and** output are mandatory, and password arguments/environment input are not supported.

Standalone `node platform/dist/cli.js --help` (or `pnpm --silent cli --help` from source) prints `Usage: admin create <email> | admin delete <email> | probe ragflow | busy` and succeeds without configuration or a terminal; it creates no data, reads no token and sends no request. Only that exact single argument is help; extra or misplaced arguments still fail without echoing credentials.

New accounts receive an active administrator identity after two matching hidden password entries. Existing accounts offer password reset with default **no**: promotion otherwise preserves password, status (including disabled), identity, creation time, and sessions. An existing administrator without reset is a no-op. Reset revokes all target sessions and records the actual promotion/reset events atomically; it does not issue a CLI session or enable disabled accounts. A concurrent target change rejects the operation; rerun rather than overwrite the newer account.

The command restores terminal mode and releases its database/listeners on completion or cancellation. Success is reported only after account/session/audit commit. Administrator web-page availability remains owned by the later administrator UI issue.

### Account deletion

`admin delete <email>` (`pnpm --silent cli admin delete <email>` from source; in a deployment `docker compose … exec -T platform node platform/dist/cli.js admin delete <email>`) deletes a disabled account whose instance is stopped through the same implementation as the administrator route (`platform/src/admin/README.md` § Account deletion), with no actor and no source address in `account.deleted`. It is non-interactive: no terminal, no stdin, no password, no signal handling. Exactly three arguments; anything else prints the usage line, and an invalid email prints `Invalid email`, both before configuration is read.

The command never opens the database and never deletes by itself: it reads the token the running service wrote to `<PLATFORM_DATA_DIR>/admin.token` and sends one `POST /_platform/local/account-delete` to the service's own address (`PLATFORM_HOST` as `busy` maps it: `0.0.0.0` → `127.0.0.1`, `::` → `[::1]`) with a 30-second deadline. Run it on the platform's machine with the platform's configuration: the entry admits only same-machine connections.

Output is one fixed English line and the exit code is 0 or 1; nothing from the arguments, the token or the response is echoed:

| Situation                                                                                                                                | Output                                                                                       | Exit |
| ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---- |
| Deleted                                                                                                                                  | stdout `Account deleted`                                                                     | 0    |
| No token file, or the connection is refused                                                                                              | stderr `Platform service is not running; nothing was deleted`                                | 1    |
| 401, or a token file that is unreadable or not 64 lowercase hex characters (a stale token, another data directory)                       | stderr `Platform service did not accept the request; nothing was deleted`                    | 1    |
| 404 with the account-not-found body                                                                                                      | stderr `Account not found`                                                                   | 1    |
| 409 with a known reason                                                                                                                  | stderr the reason's fixed sentence (the `admin` module's table)                              | 1    |
| Anything else: 400, 500, 503, another 404, an unknown reason, an unexpected body, a timeout, a dropped connection, invalid configuration | stderr `Account deletion failed; check the account before retrying` (the outcome is unknown) | 1    |

## RAGFlow probe

`probe ragflow` checks the RAGFlow saved on the administrator page, read-only. Run it from source with `pnpm --silent cli probe ragflow`, or after deployment inside the platform container: `docker compose --project-directory . --env-file .env -f deploy/compose.yml exec -T platform node platform/dist/cli.js probe ragflow`. It needs no terminal, so output can be redirected. Run it where the platform's data lives: a wrong data directory creates an empty database and reports not configured.

It sends exactly these requests, one at a time, with the saved key: one `GET` of the dataset list; per dataset, in list order, one `GET` of its first document page (`page_size=1`); a retrieval from the first dataset (the client's own list `GET`, then `POST /api/v1/retrieval`); and, with at least two datasets sharing one embedding model, a retrieval from every dataset the same way. The question is the fixed `制度`; it never writes to RAGFlow. A failed or empty list stops it, as does a document read that times out or cannot connect.

Each check is one stdout line; names and models are JSON-quoted, counts are decimal and results are the client's closed set:

- `datasets: <result>[ <count>]`
- `documents <dataset>: <result>[ <total>]`
- `retrieval <dataset>: <result>[ <chunks>][ excluded <n>]`
- `embedding: consistent <model>` or `embedding: inconsistent <dataset>=<model or null> …`
- `multi-retrieval: <result>[ <chunks> <source datasets…>][ excluded <n>]`, or `multi-retrieval: skipped, fewer than two datasets` / `skipped, embedding models differ`
- `probe: pass` or `probe: fail`

It exits 0 only when the list and every document read are `ok`, both retrievals are `ok` or `no-results` with nothing excluded, and every dataset has the same embedding model; otherwise 1. An unsaved address or key writes `RAGFlow is not configured` to stderr and exits 1 without a request. A failed check, including a rejected key, a timeout or an upstream error, appears only as its stdout line and the probe exits 1. Only an unexpected error, such as invalid platform configuration, writes `RAGFlow probe failed` to stderr. The output never contains the key, the RAGFlow address, file names or chunk text.

Each request has its own 10-second deadline, so with N datasets it ends on its own within about (N+5) × 10 seconds (one list, N document reads, two retrievals each with its own list). Through `exec -T` there is no terminal and Ctrl-C may not reach it; wait for that bound instead.

## Busy check

`busy` tells a backup or upgrade whether any employee is mid-work. Run it from source with `pnpm --silent cli busy`, or after deployment inside the platform container: `docker compose --project-directory . --env-file .env -f deploy/compose.yml exec -T platform node platform/dist/cli.js busy`. It needs no terminal and takes no other argument.

It first asks the running platform `GET /healthz` (2-second deadline; `0.0.0.0` is asked on `127.0.0.1`, `::` on `[::1]`) and only continues on 200 with exactly `{"status":"ok"}`. It then reads the existing `platform.db` in its own process, without creating or migrating it, and judges every `running` or `starting` instance, whatever its account status:

- `starting`: unknown, nothing is asked.
- Agent turn: the idle stop's own Session-list check (`running` in DSH's `session/list`), with the row's endpoint and cookie; a row without endpoint, cookie, container or image is unknown.
- Office editor, from the row's own start record only: unrecorded (started before migration 8) or the external Document Server is unknown; no Document Server configured, or bundled without a recorded holder, is no editor. Otherwise the recorded holder `dsh-team-documentserver-net` (the Document Server's network namespace) runs `cat /proc/net/tcp` as uid 65534 once per command; an editor is open when an `ESTABLISHED` connection to local port 80 comes from the instance's own aligned /28 (addresses decoded little-endian). Any stderr, an unreadable line or more than 1 MiB makes the read unknown. After the browser closes the connection is gone within seconds (4 s measured on the local stack, #831).

Every DSH request and the holder read share one 10-second deadline, so the command ends on its own within about 12 seconds.

Output: one stdout line `<user id>\t<email>\t<reason>` per finding, sorted by email; reasons are `回合运行中`, `编辑器打开` and at most one `状态未知` per instance, in that order. Exit codes:

- 0, with empty stdout and stderr: every instance is affirmatively idle (also when none runs).
- 1 with stdout lines: busy or unknown.
- 1 with empty stdout: nothing confirmed; stderr is `无法确认：平台没有运行`, `无法确认` (configuration, database or query failure) or the usage line.

A consumer (32.1 `backup.sh`, 33.1) continues only on exit 0 with empty stdout; exit 1 with lines of exactly three tab-separated fields and a known reason is busy or unknown; anything else, including other exit codes or a stopped platform container, counts as not confirmed. The output never contains cookies, tokens, Session content, the connection table, container IDs or addresses.

## Platform image artifact

`platform/Dockerfile` uses the repository root as build context; its adjacent allowlist excludes local dependencies, credentials and verification evidence. Builder and runtime share Node24.13.1/bookworm. The pinned build-only node-gyp11.5.0 explicitly compiles better-sqlite3 in the deployed production closure; shipped prebuilds are removed so runtime cannot select them instead.

The image works from `/app`: compiled CLI/server at `platform/dist`, browser assets at `platform/web/dist`, default seccomp at `images/seccomp/dsh-user.json`, writable default data at `/app/data`. Application files remain root-owned and the process runs as `node` (uid1000). Public URL, persistent mounts and Docker socket access remain deployment configuration; this image artifact test does not claim a full Compose deployment.

Run `pnpm test:docker platform/test/platform-image.docker.test.ts` on giap-vps for the narrow artifact check. It builds an owned image, runs actual CLI help without source mounts, verifies the default native binding through migrations/write/reopen, checks the existing static resolver and default seccomp bytes, and cleans its owned containers/image.

Platform-image Docker calls use the canonical verification client environment: fixed PATH, launcher-owned `DSH_TEAM_BROWSER_DOCKER_CONFIG` as Docker's private configuration, and only the optional uppercase proxy fields. Missing or empty launcher configuration fails before Docker; caller credentials, remote Engine selectors and ambient Docker configuration are not inherited. The original30s operation/600s build deadlines,16MiB raw-output contract and exact-owned cleanup remain. Issue#270 explicitly adopts the canonical helper's SIGKILL timeout termination instead of the former implicit SIGTERM.

## Evidence required: Administrator CLI

Verify with: Actual Node and pinned silent-pnpm processes with hidden-input PTYs. Command: `pnpm test:cli`.

direct/silent-wrapper argument rejection without disclosure/data, hidden input/restored echo, atomic account/audit/session outcomes and HTTP admin login; RAGFlow probe against a request-recording fake RAGFlow; busy against health, DSH and Docker doubles; `admin delete` (`cli-delete.integration.test.ts`, also selected by `pnpm test:cli`) as a real child process, directly and through the silent wrapper, against the in-process platform with a fake Engine: deletion with its account, instance, volumes, network and null-actor audit, refusals with every row and resource unchanged, the shared single flight with a held administrator deletion, and an unchanged database file when the service is not running

## Evidence required: Platform image

Verify with: Real multistage platform image without source mounts. Command: `pnpm test:docker`.

Successful compiled CLI help; non-root writable data and read-only app; actual source-built SQLite binding, migrations and row reopen; static resolver/default seccomp; owned cleanup
