FROM python:3.12-alpine

# Create an unprivileged non-root user and group (UID/GID 10001) so candidate
# code never runs as root inside the container.
RUN addgroup -g 10001 -S runner && adduser -u 10001 -S -G runner -h /home/runner runner

# Read line 1 (base64-encoded candidate code) unbuffered from fd 0, write it to
# /tmp/main.py, and exec python3 so the remaining stdin stream belongs solely
# to the test case input.
RUN printf '%s\n' \
  'import base64, os' \
  'buf = bytearray()' \
  'while True:' \
  '    b = os.read(0, 1)' \
  '    if not b or b == b"\n":' \
  '        break' \
  '    buf.extend(b)' \
  'with open("/tmp/main.py", "wb") as f:' \
  '    f.write(base64.b64decode(bytes(buf)))' \
  'os.execvp("python3", ["python3", "-u", "/tmp/main.py"])' \
  > /opt/bootstrap.py && chmod 444 /opt/bootstrap.py

WORKDIR /tmp
USER 10001:10001

# Unbuffered stdout/stderr so partial output before a timeout is captured.
ENV PYTHONUNBUFFERED=1

ENTRYPOINT ["python3", "-u", "/opt/bootstrap.py"]
