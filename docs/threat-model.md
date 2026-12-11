# Threat Model — Untrusted Code Execution

## 1. Threat Actor (Attacker)

An authenticated or unauthorized interview participant (primarily a candidate holding a `candidateToken`, or any caller probing `api` / `collab` / `worker`) who submits arbitrary Python or JavaScript code—intentionally or accidentally—designed to:

- Exhaust host CPU, RAM, swap, PIDs, or disk space (Denial of Service)
- Exfiltrate secrets, source data, or internal service credentials over the network
- Read host files, `/var/run/docker.sock`, or host process environments
- Escalate privileges inside or outside the sandbox container
- Tamper with hidden test cases or disrupt live collaborative editing (`apps/collab`)

## 2. Protected Assets

1. **Worker Host & Sibling Services**: CPU, memory, disk, PID table, and uptime of `api`, `collab`, `worker`, MongoDB, and Redis.
2. **Host Secrets & Configuration**: `MONGO_URI`, `REDIS_URL`, `LLM_API_KEY`, and host filesystem files.
3. **Docker Daemon**: `/var/run/docker.sock` (full root-equivalent control over the host if exposed).
4. **Live Collaboration Plane (`apps/collab`)**: Must remain isolated so execution bursts or crashes never degrade `< 250ms` Yjs sync.
5. **Assessment Integrity**: Hidden test inputs, hidden expected outputs, and candidate stdout/stderr on hidden tests.

## 3. Attack Vectors & Mitigations

| #   | Attack Vector                                   | Mitigation / Control                                                                                                                                                                                                                                              | Enforcement Location                                                                                   |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | **Infinite loop / CPU hog**                     | `--cpus 0.5` throttles CPU share; hard wall-clock timer runs `docker kill <name>` at `min(problem.timeLimitMs, MAX_EXECUTION_TIMEOUT_MS)` and `docker rm -f <name>` in `finally`.                                                                                 | `apps/worker/src/docker-runner.ts`                                                                     |
| 2   | **Memory bomb / swap thrash**                   | `--memory 128m` and `--memory-swap 128m` (equal to `--memory`, i.e., `0` swap) trigger the cgroup OOM killer before host memory is affected.                                                                                                                      | `apps/worker/src/docker-runner.ts`                                                                     |
| 3   | **Fork bomb**                                   | `--pids-limit 64` caps concurrent tasks/threads inside the container cgroup, failing extra `fork()`/`clone()` calls with `EAGAIN`.                                                                                                                                | `apps/worker/src/docker-runner.ts`                                                                     |
| 4   | **Outbound network / SSRF / reverse shell**     | `--network none` removes all network interfaces except loopback; outbound `urllib`/`fetch` fail immediately and internal services (`api`, MongoDB, Redis) are unreachable.                                                                                        | `apps/worker/src/docker-runner.ts`                                                                     |
| 5   | **Host file / Docker socket / PID 1 env reads** | Zero host bind mounts (`-v`) and no `/var/run/docker.sock` inside runner containers; code + stdin stream over `-i`; PID namespace isolates container `/proc/1/environ` from host PID 1.                                                                           | `apps/worker/src/docker-runner.ts`, `infra/runners/node.Dockerfile`, `infra/runners/python.Dockerfile` |
| 6   | **Disk fill / binary drop**                     | `--read-only` locks container rootfs (`EROFS`); `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m` caps scratch writes (`ENOSPC` at 16 MB) and blocks executing dropped ELF binaries (`noexec`).                                                                      | `apps/worker/src/docker-runner.ts`                                                                     |
| 7   | **Stdout/stderr flood (worker OOM)**            | `BoundedOutputBuffer` caps captured `stdout` and `stderr` independently at `MAX_OUTPUT_BYTES` (`64 KB` default) and drops excess chunks before buffering into Node heap.                                                                                          | `apps/worker/src/docker-runner.ts`                                                                     |
| 8   | **Privilege escalation**                        | Non-root user `10001:10001` (`--user 10001:10001` + `USER` in Dockerfiles), `--cap-drop ALL` (`CapEff=0`), `--security-opt no-new-privileges` (`NoNewPrivs=1`), and Docker's default seccomp profile.                                                             | `apps/worker/src/docker-runner.ts`                                                                     |
| 9   | **Host environment variable leak**              | `docker run` only passes explicit container flags without forwarding worker `process.env` (`MONGO_URI`, `REDIS_URL`, `LLM_API_KEY` never enter the container).                                                                                                    | `apps/worker/src/docker-runner.ts`                                                                     |
| 10  | **API / Collab execution or DoS**               | Candidate code never executes in `api` or `collab` (Hard Rules 1 & 2); `api` enforces `64 KB` payload cap and `10 req/min` per-room rate limit; `worker` crashes trigger BullMQ stalled-job recovery and startup `--label interviewr-runner=true` orphan cleanup. | `apps/api/src/app.ts`, `apps/worker/src/index.ts`                                                      |
| 11  | **Hidden test case exfiltration**               | Candidate role tokens are stripped of hidden tests on `GET /rooms/:id/problem` and masked on REST + `/ws/submissions` frames (`maskProblemForRole`, `maskSubmissionResultForRole`).                                                                               | `packages/shared/src/submissions.ts`, `packages/shared/src/problems.ts`                                |

## 4. Residual Risks & Future Upgrades

- **Shared Linux Kernel**: Standard Docker containers share the host Linux kernel syscall surface. Even with `--cap-drop ALL`, `no-new-privileges`, and Docker's default seccomp filter, a zero-day Linux kernel vulnerability or `runc`/container-runtime escape CVE could allow a compromised process to break out to the host.
- **CPU Cache & Timing Side Channels**: Co-located containers on the same host share CPU caches and memory bandwidth.
- **Worker Access to Docker Socket**: The `worker` host process itself communicates with the Docker daemon (candidate code never does). Compromising the `worker` Node.js process (e.g., via a bug in output parsing) would expose Docker socket access—mitigated by bounding output buffers, never passing candidate strings through a host shell (`spawn('docker', args)`), and strictly framing code over `stdin`.
- **Future Hardening Upgrade — gVisor / MicroVMs**: In multi-tenant production, swap the container runtime to **gVisor (`--runtime=runsc`)** to intercept syscalls in a user-space Go kernel, or run workers inside **Firecracker microVMs** so every untrusted execution gets hardware-virtualized kernel isolation.
