FROM python:3.12-alpine

# Create an unprivileged non-root user and group (UID/GID 10001) so candidate
# code never runs as root inside the container.
RUN addgroup -g 10001 -S runner && adduser -u 10001 -S -G runner -h /home/runner runner

WORKDIR /tmp
USER 10001:10001

# Unbuffered stdout/stderr so partial output before a timeout is captured.
ENV PYTHONUNBUFFERED=1

ENTRYPOINT ["sh", "-c", "cat > /tmp/main.py && exec python3 -u /tmp/main.py </dev/null"]
