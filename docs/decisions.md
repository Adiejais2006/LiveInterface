# Architecture & Design Decisions

## Phase 0 — Monorepo & Baseline Infrastructure

### 1. npm workspaces for monorepo management

- **Choice**: Use native `npm` workspaces (`apps/*`, `packages/*`) instead of Turborepo, Nx, or pnpm.
- **Why**: Zero extra package-manager setup, simple dependency hoisting, and straightforward scripts (`npm run dev`, `npm run build`, `npm run lint`) that are easy to explain and maintain.

### 2. Separate `api` and `collab` processes from day one

- **Choice**: `apps/api` (port 4000) and `apps/collab` (port 4001) run as independent Node.js processes, each with its own `/health` endpoint.
- **Why**: Enforces the hard boundary between control-plane/execution queuing (`api`) and real-time editor synchronization (`collab`). Even if `api` or workers are saturated by 1,000 queued submissions, WebSocket/Yjs editor traffic stays under 250ms.

### 3. Shared TypeScript contract package (`@interviewr/shared`)

- **Choice**: Centralize shared TypeScript types in `packages/shared`, compiled to `dist/` with `.d.ts` declarations, and pre-built on `npm run dev` alongside a `--watch` process.
- **Why**: Guarantees one source of truth for API payloads and service contracts between `web`, `api`, `collab`, and `worker` without complex path-aliasing hacks across Node ESM and Vite.

### 4. NodeNext ESM + `tsx watch` for backend services

- **Choice**: All Node services use `"type": "module"`, TypeScript `NodeNext` resolution, and `tsx watch` for hot-reloading during local development.
- **Why**: Aligns backend TypeScript with modern Node ESM semantics and avoids slow compile-restart loops in development while keeping `tsc` builds clean for production.

### 5. Root `docker-compose.yml` for stateful local dependencies

- **Choice**: Place `docker-compose.yml` at the repository root for MongoDB 7 and Redis 7 (with AOF enabled).
- **Why**: `docker compose up` works directly from the repo root with a single command. Redis AOF persistence is enabled early so BullMQ queue durability holds across restarts. Infrastructure templates for runner sandboxes and deployment live in `infra/`.

### 6. ESLint v9 flat config + Prettier

- **Choice**: Single root `eslint.config.mjs` using `typescript-eslint`, React hooks/refresh rules scoped to `apps/web`, and `eslint-config-prettier`.
- **Why**: Keeps linting consistent across frontend and backend workspaces without per-app config drift.

### 7. Replace MinIO with a swappable `Storage` interface + local-filesystem backend

- **Choice**: Remove MinIO from `docker-compose.yml`, `.env.example`, and `README.md`. Define a minimal `Storage` interface (`put`, `get`, `delete`) in `@interviewr/shared` (`packages/shared/src/storage.ts`) and provide `LocalFileStorage` (`packages/shared/src/local-storage.ts`, exported via `@interviewr/shared/local-storage`) backed by `STORAGE_DIR`.
- **Why**: MinIO container images are no longer available on Docker Hub or quay.io. Keeping object storage behind a three-method interface lets local development run on disk with zero extra containers while allowing a drop-in S3-compatible implementation later. Exposing `LocalFileStorage` on its own subpath (`@interviewr/shared/local-storage`) keeps the root `@interviewr/shared` entry free of `node:fs` imports so `apps/web` remains browser-safe.

## Phase 1 — Collaborative Interview Rooms

### 8. SHA-256 hashed role tokens in MongoDB

- **Choice**: `POST /rooms` generates separate `interviewerToken` and `candidateToken` secrets (`crypto.randomBytes(24)`), returns them once to the creator, and persists only SHA-256 hashes (`interviewerTokenHash`, `candidateTokenHash`) in MongoDB via `MongoRoomStore` (`@interviewr/shared/room-store`), verified with `crypto.timingSafeEqual`.
- **Why**: Simple, stateless to verify against MongoDB, avoids leaking raw access tokens if database snapshots are inspected, and cleanly separates interviewer vs. candidate roles.

### 9. `collab` validates WebSocket tokens directly against MongoDB

- **Choice**: `apps/collab` runs a `y-websocket`-compatible server (`ws` + `yjs` + `y-protocols` + `lib0`) and validates `?token=` during the HTTP `upgrade` handshake directly against `MongoRoomStore` before calling `wss.handleUpgrade`.
- **Why**: Keeps `collab` completely decoupled from `apps/api` at runtime. Even if `api` or execution workers experience heavy load, WebSocket room auth and live CRDT editing stay fast and unaffected.

### 10. Direct `monaco-editor` + `y-monaco` with Yjs-synced language state

- **Choice**: Bind `monaco-editor` directly in `RoomPage` using `y-monaco`'s `MonacoBinding` (`Y.Text('monaco')`), `WebsocketProvider`, and `Y.Map('meta')` for the active language (`python` / `javascript`), plus per-peer CSS rules for remote cursors and role labels.
- **Why**: Avoids React wrapper version conflicts, configures Monaco web workers cleanly through Vite `?worker` imports, and keeps both code and language selection synchronized in real time across browsers.

## Phase 2A — Queued Submission Pipeline (No Execution Yet)

### 11. Dedicated `/ws/submissions` WebSocket + Redis Pub/Sub separate from `collab`

- **Choice**: `apps/api` hosts an authenticated WebSocket endpoint at `/ws/submissions?roomId=...&token=...` backed by Redis Pub/Sub (`submission-status`). Both `apps/api` (`queued`) and `apps/worker` (`running`, `done`) publish `SubmissionStatusEvent` messages to Redis, and `apps/api` fans them out to sockets connected for that `roomId`.
- **Why**: Keeps `apps/collab` 100% isolated from the submission and execution path (Hard Rule 2). Even under heavy submission traffic, Yjs editor sync remains unaffected while clients receive live submission status updates.

### 12. Per-room Redis rate limiter (`10` submissions / 60s) and `64 KB` payload cap

- **Choice**: Validate `language` (`python` | `javascript`), `typeof code === 'string'`, max UTF-8 byte length (`64 KB`), and a per-room Redis counter (`ratelimit:submissions:<roomId>`, 10 requests per 60s) before inserting into MongoDB and enqueueing on BullMQ's `submissions` queue.
- **Why**: Protects Redis/BullMQ and downstream workers from accidental loops or abuse while returning clear `400` / `429` errors to the UI.

### 13. Dependency-injected queue, rate limiter, store, and status bus interfaces

- **Choice**: Put `SubmissionQueue`, `RoomRateLimiter`, `StatusPublisher`/`StatusSubscriber`, and `SubmissionStore` behind small interfaces with MongoDB/Redis/BullMQ adapters for runtime and in-memory adapters for automated tests.
- **Why**: Keeps `npm run dev` wired to real MongoDB + Redis + BullMQ while allowing `npm run test:phase2a` to verify HTTP auth, validation, rate limiting, and live WebSocket `queued -> running -> done` transitions quickly and deterministically.

## Phase 2B — Sandboxed Docker Execution

### 14. Minimal Alpine runner images built locally with UID `10001`

- **Choice**: Build `infra/runners/python.Dockerfile` (`python:3.12-alpine`) and `infra/runners/node.Dockerfile` (`node:22-alpine`) locally under user `runner` (`10001:10001`), passing candidate code over `stdin` (`cat > /tmp/main.{py,js} && exec ... </dev/null`).
- **Why**: Avoids pulling untrusted third-party runner images, ensures non-root execution, keeps candidate code off host filesystems (zero bind mounts), and avoids CLI argument length limits (`ARG_MAX`) or shell-escaping bugs.

### 15. Hardened ephemeral containers with explicit `finally` cleanup

- **Choice**: Spawn one container per job with `--network none`, `--memory`/`--memory-swap` parity (0 swap), `--cpus`, `--pids-limit`, `--read-only`, `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m`, `--user 10001:10001`, `--cap-drop ALL`, and `--security-opt no-new-privileges`. On wall-clock timeout, run `docker kill <name>` and always run `docker rm -f <name>` in `finally`.
- **Why**: Contains network exfiltration, OOM/swap thrashing, CPU starvation, fork bombs, rootfs writes, dropped ELF binaries in `/tmp`, and container breakouts while guaranteeing zero leaked containers even on timeout or worker errors. Candidate containers never see `/var/run/docker.sock`.

### 16. Bounded stdout/stderr buffering in the worker

- **Choice**: Cap captured `stdout` and `stderr` independently at `MAX_OUTPUT_BYTES` (default `64 KB`) inside `BoundedOutputBuffer`, appending a truncation marker once the cap is reached.
- **Why**: Prevents noisy infinite loops (`while True: print(...)`) from exhausting worker Node.js heap memory before the wall-clock timeout fires.

## Phase 3 — Problem Bank & Test-Case Runner

### 17. Base64-framed stdin bootstrap for code + test input

- **Choice**: Frame `stdin` into the runner container as `<base64(code)>\n<testInput>`. Small unbuffered bootstrap scripts inside `python.Dockerfile` (`/opt/bootstrap.py`) and `node.Dockerfile` (`/opt/bootstrap.mjs`) read only line 1 into `/tmp/main.{py,js}` and hand the exact remaining `stdin` stream to the candidate's program.
- **Why**: Satisfies both "pass code without host directory mounts" and "candidate code reads test input from stdin with no custom harness", while avoiding `ARG_MAX` limits and shell-quoting hazards.

### 18. Role-enforced problem access and result masking in both REST and WebSocket

- **Choice**: Centralize `maskProblemForRole`, `maskSubmissionResultForRole`, and `maskStatusEventForRole` in `@interviewr/shared`. `apps/api` strips hidden test cases on `GET /rooms/:id/problem` for candidates, requires an interviewer token for Problem CRUD and `POST /rooms/:id/problem`, and masks hidden test inputs/outputs/stdout on both REST responses and `/ws/submissions` frames per connected socket role.
- **Why**: Enforcing masking on the server across HTTP and WebSocket prevents candidates from inspecting hidden test data via DevTools network frames.

### 19. Early termination on syntax/compile error and global timeout ceiling

- **Choice**: Execute one hardened ephemeral container per test case (with `finally` `docker rm -f` cleanup), stop the loop immediately if a test exits non-zero with a Python/JS `SyntaxError`, and clamp `problem.timeLimitMs` by `MAX_EXECUTION_TIMEOUT_MS` (`10s` default) and `problem.memoryLimitMb` by `MAX_RUNNER_MEMORY_MB` (`256 MB` default).
- **Why**: Avoids wasting 4 extra container launches on broken syntax while guaranteeing bad/overly large problem limits cannot bypass host safety caps.

## Phase 4 — Sandbox Hardening, Threat Model & Worker Reliability

### 20. Rely on Docker's default seccomp profile instead of a custom seccomp JSON

- **Choice**: Do not maintain a custom seccomp profile in Phase 4; rely on Docker's built-in default seccomp filter paired with `--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 10001:10001`, `--network none`, `--read-only`, and `--pids-limit 64`.
- **Why**: Docker's default seccomp profile already blocks ~44 high-risk syscalls (`ptrace`, `kexec_load`, `mount`, `bpf`, `unshare`, `clone` user namespaces, etc.), and every attack in `apps/worker/tests/attacks` is contained without false breaks to Python/Node stdlib syscalls. Revisit only if a new runtime requirement or attack test demonstrates a gap; for kernel-level isolation in production, the planned upgrade is gVisor (`runsc`) or Firecracker microVMs (documented in [threat-model.md](./threat-model.md)).

### 21. Runner container labeling (`interviewr-runner=true`) and startup orphan sweep

- **Choice**: Pass `--label interviewr-runner=true` to every ephemeral sandbox container and run `cleanupOrphanContainers()` (`docker ps -aq --filter label=interviewr-runner=true` + `docker rm -f`) on `apps/worker` startup.
- **Why**: If a worker process is `SIGKILL`ed mid-job before its `finally` block runs, the next worker startup reclaims any stranded sandbox containers automatically without affecting MongoDB or Redis containers.

### 22. BullMQ stalled-job detection and terminal failure persistence

- **Choice**: Enqueue jobs with `attempts: 2`, configure explicit `lockDuration`, `stalledInterval`, and `maxStalledCount: 1` on the BullMQ `Worker`, and reconcile `worker.on('failed')` against MongoDB + Redis Pub/Sub if a job stalls past its retry limit.
- **Why**: If a worker crashes mid-execution, BullMQ detects lock expiration and retries on a healthy worker; if retries are exhausted outside `processSubmissionJob`, the `failed` listener ensures the submission doesn't remain stuck in `running` in MongoDB or the UI.

## Phase 5 — Load Testing, Scaling & Ops Observability

### 23. Host-process worker scaling (`npm run workers -- <N>`)

- **Choice**: Scale workers via `scripts/start-workers.mjs <N>` spawning `N` independent Node.js worker processes on the host (each with its own `WORKER_ID`, configurable `WORKER_CONCURRENCY`, and Redis heartbeat `worker:hb:<id>`), rather than Docker-in-Docker worker scaling.
- **Why**: On Windows and local dev hosts, host worker processes invoke `docker` directly without sharing `/var/run/docker.sock` inside nested containers, and scale cleanly across CPU cores.

### 24. Test-only rate-limit bypass guarded by `NODE_ENV !== 'production'`

- **Choice**: Add `BYPASS_RATE_LIMIT_FOR_LOAD_TEST` (default `false`) to swap `RedisRoomRateLimiter` for `NoopRateLimiter` only when set to `'true'` and `NODE_ENV !== 'production'`.
- **Why**: Allows firing 1,000 submissions into a single room during `npm run load-test` / `npm run benchmark` without weakening production abuse protection.

### 25. Ops metrics (`GET /ops/metrics` + `/ops` page) and automated no-exec proof

- **Choice**: Expose `GET /ops/metrics` aggregating BullMQ queue depth, Redis worker heartbeats, and 60s MongoDB completion/latency stats for the `/ops` React dashboard. Pair this with `scripts/test-no-code-on-api.mjs` auditing `apps/api` and `apps/collab` for zero `child_process`/`docker`/`vm` usage.
- **Why**: Gives live visibility during burst tests and provides a repeatable automated proof for Hard Rule 1 (`0` untrusted code execution on API/collab).

## Phase 6A — Interviewer Notes, Rubric & Summary

### 26. Strictly HTTP-only, interviewer-enforced private routes

- **Choice**: Store private notes (`notes`) and rubric evaluations (`rubrics`) in MongoDB via `MongoInterviewerStore`, exposed exclusively over `apps/api` routes guarded by `authenticateRoom(..., 'interviewer')` (`403` for candidate tokens). `apps/collab` is untouched so notes/rubrics never traverse the Yjs WebSocket.
- **Why**: Prevents any candidate from reading or mutating private evaluation data via WebSocket traffic or REST calls, while keeping `collab` strictly scoped to code synchronization.

### 27. Component-level isolation on `apps/web` + immutable rubric after finish

- **Choice**: Mount `<InterviewerToolsPanel>` in `RoomPage` only when `room.role === 'interviewer'`, host the evaluation report at `/rooms/:roomId/summary`, and enforce an atomic `finished: { $ne: true }` lock on `PUT /rooms/:id/rubric` (`409 Conflict` after `POST /rooms/:id/finish`).
- **Why**: Candidate browsers never render the private UI or issue requests to `/notes`, `/rubric`, or `/summary`, and finished interview scorecards cannot be silently altered afterward.

## Phase 6B — Session Replay

### 28. Asynchronous, coalesced Yjs update recording off the collab hot path

- **Choice**: `apps/collab` broadcasts every Yjs update to peers synchronously first, then pushes `(timestamp, update)` into an in-memory `ReplayRecorder` queue. Every `500ms`, a background flush coalesces rapid updates within `100ms` windows via `Y.mergeUpdates` and writes base64 frames to MongoDB (`replay_events` / `replay_meta`) up to `MAX_REPLAY_BYTES_PER_ROOM` (`2 MB` default).
- **Why**: Keeps live collab sync latency unaffected by MongoDB I/O, compacts burst typing by merging micro-updates, and bounds storage growth per room.

### 29. Fresh `Y.Doc` reconstruction & interviewer-only `/rooms/:id/replay`

- **Choice**: `GET /rooms/:id/replay` enforces `authenticateRoom(..., 'interviewer')` (`403` for candidates) and joins recorded Yjs update frames with submission timeline markers from `submissions`. The frontend `ReplayPage` calls `reconstructDocumentAt` (`@interviewr/shared`) to apply updates `<= t` into a fresh `Y.Doc` when scrubbing or playing at `1x`/`2x`/`4x`.
- **Why**: Guarantees deterministic, bit-exact document state at any timestamp `t` without storing redundant full-text snapshots, while enforcing interviewer-only access in the API.

## Phase 7 Setup — Gemini LLM Provider

### 30. Server-side `@google/genai` JSON mode + Zod validation with graceful degradation

- **Choice**: Keep `LLM_API_KEY`, `LLM_MODEL` (`gemini-3.7-flash`), and `LLM_PROVIDER=gemini` strictly inside `apps/api` (`apps/api/src/llm/gemini-client.ts`). Use `@google/genai` with `responseMimeType: 'application/json'`, validate every parsed payload with `zod`, and degrade cleanly to `status: 'unavailable'` when `LLM_API_KEY` is empty.
- **Why**: Keeps the API key off the browser bundle, prevents malformed model outputs from reaching callers, and ensures missing credentials never crash core room, collab, or execution workflows.

### 31. Prompt-injection isolation, retry-once, rate limiting & advisory-only AI outputs

- **Choice**: Build all three interviewer AI features (`notes_to_rubric`, `failure_explanation`, `jd_to_blueprint`) in `apps/api/src/ai/` behind `authenticateRoom(..., 'interviewer')` (`403` for candidates) and a separate per-room `RedisAiRateLimiter` (`20 req/min`). Wrap all untrusted inputs (`code`, `stderr`, `notes`, `jobDescription`) inside `<UNTRUSTED_DATA>` delimiters with tag-stripping, enforce `maxOutputTokens` (`1024` default), log `usageMetadata` token counts (never keys), retry once on malformed/schema-invalid JSON, never persist AI outputs automatically, and render UI outputs as plain JSX text labeled as AI-generated.
- **Why**: Prevents candidate code or job descriptions from hijacking rubric scores, protects hidden test cases from leakage, bounds Gemini spend, and keeps humans in full control of saved evaluations and problems.

## Phase 8 — Production Hardening, Reverse Proxy & Public-Demo Protection

### 32. Run workers on the host (never in a container with `docker.sock` mounted)

- **Choice**: Package `web`, `api`, and `collab` in Docker images (`apps/*/Dockerfile`) behind Caddy in `docker-compose.prod.yml`, bind MongoDB (`27017`) and Redis (`6379`) strictly to `127.0.0.1` with authentication enabled, and run `apps/worker` on the host (or a separate worker VM) via `npm run workers` / `systemd`.
- **Why**: Mounting `/var/run/docker.sock` inside a container effectively gives that container root over the host Docker daemon. Running workers directly on the host leaves zero Docker socket mounts inside application containers while still letting host workers connect to loopback-bound MongoDB/Redis.

### 33. Single-origin Caddy reverse proxy with relative `/api` and `/collab` paths

- **Choice**: Configure Caddy (`infra/deploy/Caddyfile`) to serve `web` at `/`, strip `/api/*` for `api:4000` (including `/ws/submissions`), and strip `/collab/*` for `collab:4001`, updating `apps/web/src/config.ts` so relative URLs resolve cleanly to `ws://` or `wss://` matching the page origin.
- **Why**: Automatic HTTPS via Let's Encrypt applies to HTTP and WebSockets under a single domain/port pair (`80`/`443`) with no extra open service ports in the VPS firewall.

### 34. Public-demo caps & fail-fast `NODE_ENV=production` startup guard

- **Choice**: Add per-IP room creation rate limiting (`RedisIpRateLimiter`), an optional constant-time `ACCESS_CODE` gate on `POST /rooms` (advertised cleanly via `GET /config`), a global `MAX_QUEUED_JOBS` backpressure check (`503`) before enqueueing, and a distributed Redis lease semaphore (`RedisExecutionLimiter`, `MAX_GLOBAL_CONCURRENT_EXECUTIONS`) across all worker processes. Upgrade `BYPASS_RATE_LIMIT_FOR_LOAD_TEST=true` when `NODE_ENV=production` from silent ignore to an explicit startup error (`assertSafeProductionConfig`).
- **Why**: Protects a public demo server from room-creation spam, unbounded queue buildup, and runaway host CPU/memory contention across workers without loosening any per-container Docker security flag, and ensures a misconfigured load-test flag can never accidentally ship live.
