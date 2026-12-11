FROM node:22-alpine

# Create an unprivileged non-root user and group (UID/GID 10001) so candidate
# code never runs as root inside the container.
RUN addgroup -g 10001 -S runner && adduser -u 10001 -S -G runner -h /home/runner runner

# Read line 1 (base64-encoded candidate code) unbuffered from fd 0, write it to
# /tmp/main.js, and spawn node inheriting stdio so the remaining stdin stream
# belongs solely to the test case input.
RUN printf '%s\n' \
  'import { spawnSync } from "node:child_process";' \
  'import fs from "node:fs";' \
  'const bytes = [];' \
  'const one = Buffer.alloc(1);' \
  'while (true) {' \
  '  let n = 0;' \
  '  try { n = fs.readSync(0, one, 0, 1, null); } catch (e) { if (e.code === "EAGAIN") continue; throw e; }' \
  '  if (n === 0 || one[0] === 0x0a) break;' \
  '  bytes.push(one[0]);' \
  '}' \
  'const code = Buffer.from(Buffer.from(bytes).toString("ascii"), "base64");' \
  'fs.writeFileSync("/tmp/main.js", code);' \
  'const res = spawnSync("node", ["/tmp/main.js"], { stdio: "inherit" });' \
  'process.exit(res.status ?? 1);' \
  > /opt/bootstrap.mjs && chmod 444 /opt/bootstrap.mjs

WORKDIR /tmp
USER 10001:10001

ENTRYPOINT ["node", "/opt/bootstrap.mjs"]
