FROM node:22-alpine

# Create an unprivileged non-root user and group (UID/GID 10001) so candidate
# code never runs as root inside the container.
RUN addgroup -g 10001 -S runner && adduser -u 10001 -S -G runner -h /home/runner runner

WORKDIR /tmp
USER 10001:10001

ENTRYPOINT ["sh", "-c", "cat > /tmp/main.js && exec node /tmp/main.js </dev/null"]
