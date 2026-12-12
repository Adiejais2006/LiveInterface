# Production Deployment Guide (Single VPS + Host Workers)

This guide runs **Caddy**, **web**, **api**, **collab**, **MongoDB**, and **Redis** in `docker-compose.prod.yml`, while **apps/worker** runs directly on the host (or a separate worker VM).

## Why the Worker Runs on the Host (Not Inside Docker)

`apps/worker` spawns ephemeral sandbox containers using the Docker CLI. Mounting `/var/run/docker.sock` inside a worker container grants that container root-equivalent control over the host Docker daemon—meaning any bug in the worker process could bypass container isolation entirely. Running `apps/worker` on the host (or an isolated worker VM) keeps `api`, `collab`, and `web` completely free of Docker daemon access while bounding all candidate code inside `--network none`, non-root, read-only runner containers.

---

## 1. Local Production Stack Test (Run Here First)

Verify the full production topology locally over HTTP (`http://localhost`) before pushing to a VPS:

```bash
# 1. Create production env file and set passwords + ACCESS_CODE
cp .env.prod.example .env.prod
# Keep SITE_ADDRESS=http://localhost and CORS_ORIGIN=http://localhost

# 2. Build the local non-root sandbox runner images
docker build -f infra/runners/python.Dockerfile -t interviewr-runner-python:latest .
docker build -f infra/runners/node.Dockerfile -t interviewr-runner-node:latest .

# 3. Install dependencies & build shared + worker bundles for the host worker
npm ci
npm run build --workspace=@interviewr/shared --workspace=@interviewr/worker

# 4. Build and boot Caddy + web + api + collab + authenticated MongoDB/Redis (bound to 127.0.0.1)
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build

# 5. Start host workers pointing at localhost authenticated MongoDB & Redis
# (Linux/macOS): set -a && source .env.prod && set +a && npm run workers -- 2
# (PowerShell):
Get-Content .env.prod | ForEach-Object { if ($_ -match '^([^#][^=]*)=(.*)$') { [Environment]::SetEnvironmentVariable($matches[1], $matches[2]) } }
npm run workers -- 2

# 6. Verify through Caddy (reverse proxy on port 80)
curl http://localhost/api/health
curl http://localhost/collab/health

# 7. Run the end-to-end demo script against the local production stack
# (Linux/macOS): API_URL=http://localhost/api COLLAB_WS_URL=ws://localhost/collab ACCESS_CODE=<your-code> npm run demo
```

---

## 2. VPS Firewall Rules

On Ubuntu/Debian with `ufw`, expose **only** SSH (`22`), HTTP (`80`), and HTTPS (`443`). MongoDB (`27017`) and Redis (`6379`) in `docker-compose.prod.yml` bind strictly to `127.0.0.1` so they are unreachable from the internet.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

---

## 3. Environment Secrets (`.env.prod`)

1. Point your DNS `A` record (e.g. `interview.yourdomain.com`) at the VPS IP so Caddy can obtain Let's Encrypt TLS certificates automatically.
2. Copy `.env.prod.example` to `.env.prod` (`chmod 600 .env.prod`) and populate:
   - `SITE_ADDRESS=interview.yourdomain.com`
   - `CORS_ORIGIN=https://interview.yourdomain.com`
   - `MONGO_INITDB_ROOT_USERNAME` / `MONGO_INITDB_ROOT_PASSWORD` (URL-safe strong password)
   - `REDIS_PASSWORD` (URL-safe strong password)
   - `MONGO_URI=mongodb://<user>:<pass>@127.0.0.1:27017/interviewr?authSource=admin`
   - `REDIS_URL=redis://:<pass>@127.0.0.1:6379`
   - `ACCESS_CODE=<shared-demo-passcode>` (optional, strongly recommended on public servers)
   - `BYPASS_RATE_LIMIT_FOR_LOAD_TEST=false` (**API refuses to start** if `true` when `NODE_ENV=production`)
   - `MAX_QUEUED_JOBS=100`
   - `MAX_GLOBAL_CONCURRENT_EXECUTIONS=8`
   - `LLM_API_KEY=<gemini-key-if-used>`

---

## 4. Build Runner Images & Boot Containers on the VPS

```bash
docker build -f infra/runners/python.Dockerfile -t interviewr-runner-python:latest .
docker build -f infra/runners/node.Dockerfile -t interviewr-runner-node:latest .

npm ci
npm run build --workspace=@interviewr/shared --workspace=@interviewr/worker

docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

Verify health checks:

```bash
curl -fsS https://interview.yourdomain.com/api/health
curl -fsS https://interview.yourdomain.com/collab/health
```

---

## 5. Run the Host Worker Under `systemd`

Create `/etc/systemd/system/interviewr-worker.service` (adjust paths and user with Docker group access):

```ini
[Unit]
Description=Interviewr Sandboxed Execution Worker
After=docker.service network-online.target
Requires=docker.service

[Service]
Type=simple
WorkingDirectory=/opt/interviewr
EnvironmentFile=/opt/interviewr/.env.prod
ExecStart=/usr/bin/node /opt/interviewr/scripts/start-workers.mjs 2
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Enable and monitor:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now interviewr-worker
sudo journalctl -u interviewr-worker -f
```

---

## 6. Updating an Existing Deployment

```bash
cd /opt/interviewr
git pull --ff-only

# Rebuild runner images if infra/runners/* changed
docker build -f infra/runners/python.Dockerfile -t interviewr-runner-python:latest .
docker build -f infra/runners/node.Dockerfile -t interviewr-runner-node:latest .

# Rebuild shared + worker bundles for the host worker
npm ci
npm run build --workspace=@interviewr/shared --workspace=@interviewr/worker

# Rolling recreate of web/api/collab/caddy containers
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build

# Restart host worker so it drains active jobs cleanly and picks up new builds
sudo systemctl restart interviewr-worker
```
