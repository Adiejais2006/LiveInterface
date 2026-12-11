# Infrastructure & Runner Images

Build the minimal non-root execution runner images locally before starting `apps/worker`:

```bash
docker build -f infra/runners/python.Dockerfile -t interviewr-runner-python:latest .
docker build -f infra/runners/node.Dockerfile -t interviewr-runner-node:latest .
```

Both images run as unprivileged UID/GID `10001` (`runner`) with no Docker socket or extra tooling.
