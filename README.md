# Interviewr — AI-powered Technical Hiring Infrastructure

Interviewr is a live technical hiring platform where interviewers and candidates collaborate in a shared Monaco editor synchronized over Yjs WebSockets, untrusted candidate code executes inside hardened single-use Docker sandboxes managed by host worker processes via Redis/BullMQ, and an interviewer-only Gemini assistant turns notes and failing runs into structured feedback while keeping API keys, rubrics, session replays, and hidden test cases isolated from candidates.

## Architecture

```mermaid
flowchart LR
  User["Interviewer & Candidate Browsers<br/>(React + Monaco + Yjs)"]
  Caddy["Caddy Reverse Proxy<br/>(Automatic HTTPS :80/:443)"]
  Web["web<br/>(Nginx Static SPA)"]
  API["api<br/>(Express + /ws/submissions)"]
  Collab["collab<br/>(y-websocket CRDT + Replay Recorder)"]
  Mongo[("MongoDB 7<br/>(127.0.0.1 / auth)")]
  Redis[("Redis 7<br/>(127.0.0.1 / auth + AOF)")]
  Worker["apps/worker (Host Process)<br/>BullMQ + Global Execution Semaphore"]
  Runners["Ephemeral Docker Runners<br/>--network none · --read-only · --cap-drop ALL<br/>--user 10001:10001 · --pids-limit 64"]
  Gemini["Google Gemini API<br/>(JSON + Zod, Prompt-Injection Shielded)"]

  User -->|HTTPS / WSS| Caddy
  Caddy -->|/| Web
  Caddy -->|/api/*| API
  Caddy -->|/collab/*| Collab

  API <--> Mongo
  API <--> Redis
  API -->|Interviewer-only| Gemini
  Collab <--> Mongo
  Redis -->|BullMQ jobs| Worker
  Worker <--> Mongo
  Worker -->|Publishes status| Redis
  Worker -->|docker run / kill / rm| Runners
```

> Security design: Neither `api`, `collab`, nor any Docker service container has access to `/var/run/docker.sock`. See [docs/threat-model.md](docs/threat-model.md) and [docs/decisions.md](docs/decisions.md).

## Engineering Targets & Measured Benchmarks

All targets are verified by automated tests and the 1,000-submission burst benchmark recorded in [docs/benchmarks.md](docs/benchmarks.md) on **2026-12-11T19:58:27.778Z** (`13th Gen Intel(R) Core(TM) i5-13450HX`, `16` logical cores, `23.7 GB` RAM, `win32 x64`, `Node.js v24.17.0`, `WORKER_CONCURRENCY=2` per worker):

| Target                   | Goal                                     | Measured Result                                                                                         |
| ------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Queue durability         | 1,000 queued submissions survive a burst | **1,000 / 1,000** completed with **0%** failure rate across all runs (peak queue depth up to **1,560**) |
| Execution isolation      | 0 untrusted code runs on API or collab   | **0** execution paths verified by `npm run test:no-exec` (`child_process` / `docker` / `eval` audited)  |
| Real-time collab latency | Live Yjs edit sync `< 250ms` under load  | Idle p50 **0.03–0.11 ms** · During 1,000-job burst: p50 **0.36–0.39 ms**, max **5.38 ms**               |
| Horizontal scaling       | Throughput scales with `N` workers       | **3.74 jobs/s** (1w) → **6.51 jobs/s** (2w) → **8.85 jobs/s** (4w) → **10.17 jobs/s** (8w)              |

### Measured Burst Breakdown (`docs/benchmarks.md`)

| Workers | Total Concurrency | Throughput (jobs/s) | p50 (ms)  | p95 (ms)  | p99 (ms)  | Failure Rate | Collab Burst p50 / p95 / max (ms) |
| ------- | ----------------- | ------------------- | --------- | --------- | --------- | ------------ | --------------------------------- |
| 1       | 2                 | 3.74                | 186086.07 | 258335.32 | 265176.8  | 0%           | 0.36 / 0.73 / 5.38                |
| 2       | 4                 | 6.51                | 76014.96  | 145335.43 | 151524.17 | 0%           | 0.39 / 0.86 / 3.54                |
| 4       | 8                 | 8.85                | 56800.66  | 105547.28 | 109881.84 | 0%           | 0.39 / 1.02 / 4.15                |
| 8       | 16                | 10.17               | 47977.25  | 91847.01  | 95385.63  | 0%           | 0.38 / 0.92 / 3.34                |

## Security & Architecture Docs

- **Threat Model & Sandbox Controls**: [docs/threat-model.md](docs/threat-model.md)
- **Architecture & Design Decisions**: [docs/decisions.md](docs/decisions.md)
- **Benchmark Methodology & Raw Results**: [docs/benchmarks.md](docs/benchmarks.md)
- **Production Deployment Guide (Single VPS + Caddy + Systemd)**: [docs/deployment.md](docs/deployment.md)

## Monorepo Layout

```text
apps/
  web/       # Vite + React + TypeScript frontend (+ Nginx production Dockerfile)
  api/       # Control-plane HTTP API, status WebSocket & Gemini AI endpoints
  collab/    # Isolated Yjs WebSocket editor sync & asynchronous replay recorder
  worker/    # Host BullMQ worker spawning hardened ephemeral Docker runners
packages/
  shared/    # Shared TypeScript contracts, stores, masking & replay helpers
docs/        # Threat model, benchmarks, deployment guide & decisions
infra/       # Minimal non-root runner Dockerfiles + Caddy/Nginx deploy config
scripts/     # Demo script, load tests, latency probes & phase test suites
```

## Setup (Local Development)

Prerequisites: **Node.js 20+** (tested on Node 24), **npm 10+**, and **Docker & Docker Compose**.

1. Copy `.env.example` to `.env`:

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

5. Boot all development services (`shared`, `api`, `collab`, `worker`, `web`):

   ```bash
   npm run dev
   ```

## Production Stack (Local Build & Run)

For full VPS TLS setup (UFW firewall, secrets, systemd worker service), see [docs/deployment.md](docs/deployment.md). To verify the containerized production stack locally first:

```bash
cp .env.prod.example .env.prod
docker build -f infra/runners/python.Dockerfile -t interviewr-runner-python:latest .
docker build -f infra/runners/node.Dockerfile -t interviewr-runner-node:latest .
npm ci
npm run build --workspace=@interviewr/shared --workspace=@interviewr/worker
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

Then start the host worker(s) in a separate terminal with `.env.prod` loaded (`npm run workers -- 2`), and open `http://localhost`.

## Demo

Run an end-to-end scripted demo against a live stack (`npm run dev` or the local production stack): seeds a room, submits a Python infinite loop to prove the timeout kill, then fires a submission burst while two scripted Yjs clients type continuously and prints a latency summary.

```bash
# Against local dev stack:
npm run demo

# Against local production Caddy stack:
# API_URL=http://localhost/api COLLAB_WS_URL=ws://localhost/collab ACCESS_CODE=<your-code> npm run demo
```

> **Demo Media**: _[Add recorded GIF / walkthrough video link here]_

## Verification & Test Suites

```bash
npm run build          # Compile all workspaces + web bundle
npm run typecheck      # Strict TypeScript check across all workspaces
npm run lint           # ESLint across all files
npm run format:check   # Prettier check

npm run test:no-exec   # Static & runtime proof: 0 code execution paths on api/collab
npm run test:phase1    # Rooms + Yjs collab + latency script
npm run test:phase2a   # Submission validation, rate limits & /ws/submissions
npm run test:phase2b   # Docker security flag tests + sandbox runner execution
npm run test:phase3    # 5-problem bank, candidate masking & test runner
npm run test:phase6a   # Interviewer notes, rubric, summary & 403 isolation
npm run test:phase6b   # Session replay reconstruction & 403 isolation
npm run test:phase7    # Mocked Gemini AI assistant, prompt injection & fallbacks
npm run test:phase8    # Public-demo protections, production guard & demo config
npm run test:attacks   # Full sandbox attack & stalled-job suite (requires Docker + Redis)
```
