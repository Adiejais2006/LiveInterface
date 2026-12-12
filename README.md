# Interviewr — AI-powered Technical Hiring Infrastructure

A live technical interview platform where an interviewer and candidate collaborate in a shared code editor, candidate code executes inside isolated Docker worker containers, and an AI assistant helps the interviewer evaluate the session.

## Killer Demo

1. An interviewer and candidate open a live interview room with a shared Monaco editor synchronized over WebSockets + Yjs (`apps/collab`).
2. As they pair-program, the candidate submits untrusted code through `apps/api`, which enqueues jobs into Redis/BullMQ—never running code on the API or collab servers.
3. Isolated Docker `apps/worker` containers pull jobs, execute code inside hardened sandboxes, persist execution results to MongoDB and large outputs/artifacts via a swappable `Storage` interface (local filesystem locally, S3-compatible in production), and stream results back while an AI assistant surfaces follow-up prompts for the interviewer.
4. Under a 1,000-submission stress burst, live collaborative typing stays responsive (<250ms) and job throughput scales horizontally by adding more workers.

## Engineering Targets

| Target                   | Goal                                                    |
| ------------------------ | ------------------------------------------------------- |
| Queue durability         | **1,000** queued submissions survive a stress test      |
| Execution isolation      | **0** untrusted code runs on the API or collab servers  |
| Real-time collab latency | Live editor sync **< 250ms**                            |
| Horizontal scaling       | Execution throughput scales linearly with **N** workers |

## Monorepo Layout

```text
apps/
  web/       # Vite + React + TypeScript frontend
  api/       # Control-plane HTTP API (Node.js + TypeScript)
  collab/    # Isolated real-time editor sync service (Node.js + TypeScript)
  worker/    # Isolated code execution worker (Node.js + TypeScript)
packages/
  shared/    # Shared TypeScript types (@interviewr/shared)
docs/        # Architecture & decision records
infra/       # Container/sandbox definitions (future phases)
```

## Prerequisites

- Node.js 20+ (tested on Node 24) and npm 10+
- Docker & Docker Compose

## Quick Start (Phase 0)

1. Copy the environment template:

   ```bash
   cp .env.example .env
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Build the minimal non-root runner images locally:

   ```bash
   docker build -f infra/runners/python.Dockerfile -t interviewr-runner-python:latest .
   docker build -f infra/runners/node.Dockerfile -t interviewr-runner-node:latest .
   ```

4. Start MongoDB and Redis:

   ```bash
   docker compose up -d
   ```

5. Boot all application services (`shared`, `api`, `collab`, `worker`, `web`):

   ```bash
   npm run dev
   ```

## Verification & Checks

- **Web UI**: open `http://localhost:5173` to create a room and open the Interviewer and Candidate links in two browser windows
- **API health check**: `curl http://localhost:4000/health`
- **Collab health check**: `curl http://localhost:4001/health`
- **Collab edit round-trip latency** (requires running `api` + `collab` + MongoDB): `npm run measure:latency`
- **Phase 1 integration test** (in-memory store + real Express & `y-websocket` servers): `npm run test:phase1`
- **Phase 2A integration test** (submission validation, rate limit, `/ws/submissions`, `queued -> running -> done`): `npm run test:phase2a`
- **Phase 2B sandbox runner test** (Docker security flags, timeout kill/rm cleanup, output truncation): `npm run test:phase2b`
- **Phase 3 integration test** (5-problem seed + Python/JS ref solutions, interviewer-only CRUD, candidate result masking, early syntax stop, room history): `npm run test:phase3`
- **Phase 6A integration test** (interviewer notes/rubric/finish/summary + 403 candidate enforcement): `npm run test:phase6a`
- **Phase 6B integration test** (session replay reconstruction, 403 candidate enforcement, size cap, collab latency with recording): `npm run test:phase6b`
- **Phase 4 sandbox attack & reliability suite** (requires Docker + Redis + built runner images): `npm run test:attacks`
- **No-code-on-API proof & `/ops/metrics` check**: `npm run test:no-exec`
- **Scale N worker processes**: `npm run workers -- 4` (concurrency controlled by `WORKER_CONCURRENCY`)
- **1,000-submission burst + collab-under-load test** (start `api` with `BYPASS_RATE_LIMIT_FOR_LOAD_TEST=true`):
  - Single run against already-running workers: `npm run load-test`
  - Automated multi-worker suite (1, 2, 4, 8 workers; writes `docs/benchmarks.md`): `npm run benchmark`
- **Ops Dashboard**: open `http://localhost:5173/ops`
- **Build, lint, format, typecheck**:

  ```bash
  npm run build
  npm run typecheck
  npm run lint
  npm run format:check
  ```
