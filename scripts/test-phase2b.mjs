import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  RUNNER_LABEL,
  buildContainerName,
  buildDockerRunArgs,
  buildNodeBootstrap,
  buildPythonBootstrap,
  buildStdinFrame,
  cleanupOrphanContainers,
  runInDockerSandbox,
} from '../apps/worker/dist/docker-runner.js';

function createFakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

const config = {
  timeoutMs: 120,
  maxTimeoutMs: 5000,
  maxOutputBytes: 32,
  memoryMb: 128,
  maxMemoryMb: 256,
  cpus: 0.5,
  pidsLimit: 64,
  pythonImage: 'interviewr-runner-python:latest',
  nodeImage: 'interviewr-runner-node:latest',
};

// 1. Verify all security flags and zero host bind mounts / docker.sock
const containerName = buildContainerName('sub-123');
const args = buildDockerRunArgs(containerName, 'python', config);
const joined = args.join(' ');
for (const required of [
  '--network none',
  '--memory 128m',
  '--memory-swap 128m',
  '--cpus 0.5',
  '--pids-limit 64',
  '--read-only',
  '--tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m',
  '--user 10001:10001',
  '--cap-drop ALL',
  '--security-opt no-new-privileges',
  `--label ${RUNNER_LABEL}`,
  'interviewr-runner-python:latest',
]) {
  assert.ok(joined.includes(required), `Missing expected Docker flag: ${required}`);
}
assert.equal(joined.includes('docker.sock'), false);
assert.equal(joined.includes(' -v '), false);
assert.equal(joined.includes('--volume'), false);

// Verify stdin framing keeps base64 code on line 1 and test input after newline
const frame = buildStdinFrame('print("hi")', '2 7 11 15\n9\n');
const newlineIdx = frame.indexOf('\n');
assert.equal(Buffer.from(frame.slice(0, newlineIdx), 'base64').toString('utf8'), 'print("hi")');
assert.equal(frame.slice(newlineIdx + 1), '2 7 11 15\n9\n');

// 2. Verify output capture + truncation + finally container removal
{
  const controlCalls = [];
  const res = await runInDockerSandbox(
    { submissionId: 'trunc-1', language: 'python', code: 'print("A" * 100)' },
    config,
    {
      spawnRun: () => {
        const child = createFakeChild();
        setImmediate(() => {
          child.stdout.write('A'.repeat(64));
          child.stdout.end();
          child.stderr.end();
          child.emit('close', 0);
        });
        return child;
      },
      execDockerControl: async (ctrlArgs) => {
        controlCalls.push(ctrlArgs);
      },
    },
  );
  assert.equal(res.timedOut, false);
  assert.equal(res.exitCode, 0);
  assert.ok(res.stdout.includes('[output truncated at 32 bytes]'));
  assert.deepEqual(controlCalls, [['rm', '-f', 'interviewr-run-trunc-1']]);
}

// 3. Verify wall-clock timeout force-kills and removes container in finally
{
  const controlCalls = [];
  const res = await runInDockerSandbox(
    { submissionId: 'loop-1', language: 'javascript', code: 'while (true) {}' },
    config,
    {
      spawnRun: () => {
        const child = createFakeChild();
        child.kill = () => {
          child.killed = true;
          setImmediate(() => child.emit('close', 137));
          return true;
        };
        return child;
      },
      execDockerControl: async (ctrlArgs) => {
        controlCalls.push(ctrlArgs);
      },
    },
  );
  assert.equal(res.timedOut, true);
  assert.equal(res.exitCode, null);
  assert.match(res.stderr, /timed out/i);
  assert.deepEqual(controlCalls, [
    ['kill', 'interviewr-run-loop-1'],
    ['rm', '-f', 'interviewr-run-loop-1'],
  ]);
}

// 4. Verify base64 decoding + separate stdin delivery through runInDockerSandbox
// for both Node (JavaScript) and Python echo programs
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'interviewr-boot-'));
try {
  const mainJsPath = path.join(tmpDir, 'main.js');
  const nodeEchoCode = [
    "const fs = require('fs');",
    "const input = fs.readFileSync(0, 'utf8');",
    'process.stdout.write(input);',
  ].join('\n');

  const nodeRes = await runInDockerSandbox(
    {
      submissionId: 'echo-node-1',
      language: 'javascript',
      code: nodeEchoCode,
      stdin: 'hello from node stdin\nline 2\n',
    },
    { ...config, maxOutputBytes: 4096 },
    {
      spawnRun: () =>
        spawn(process.execPath, ['-e', buildNodeBootstrap(mainJsPath)], {
          stdio: ['pipe', 'pipe', 'pipe'],
        }),
      execDockerControl: async () => {},
    },
  );
  assert.equal(nodeRes.exitCode, 0);
  assert.equal(nodeRes.stderr, '');
  assert.equal(nodeRes.stdout, 'hello from node stdin\nline 2\n');
  assert.equal(fs.readFileSync(mainJsPath, 'utf8'), nodeEchoCode);

  const mainPyPath = path.join(tmpDir, 'main.py');
  const pythonCmd =
    spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0 ? 'python3' : 'python';
  const pyEchoCode = 'import sys\nsys.stdout.write(sys.stdin.read())';

  const pyRes = await runInDockerSandbox(
    {
      submissionId: 'echo-py-1',
      language: 'python',
      code: pyEchoCode,
      stdin: 'hello from python stdin\nline 2\n',
    },
    { ...config, maxOutputBytes: 4096 },
    {
      spawnRun: () =>
        spawn(pythonCmd, ['-u', '-c', buildPythonBootstrap(mainPyPath)], {
          stdio: ['pipe', 'pipe', 'pipe'],
        }),
      execDockerControl: async () => {},
    },
  );
  assert.equal(pyRes.exitCode, 0);
  assert.equal(pyRes.stderr, '');
  assert.equal(pyRes.stdout.replace(/\r\n/g, '\n'), 'hello from python stdin\nline 2\n');
  assert.equal(fs.readFileSync(mainPyPath, 'utf8'), pyEchoCode);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 5. Verify startup orphan container cleanup helper
{
  const controlCalls = [];
  const removed = await cleanupOrphanContainers({
    execDockerOutput: async (args) => {
      assert.deepEqual(args, ['ps', '-aq', '--filter', `label=${RUNNER_LABEL}`]);
      return 'abc123\ndef456\n';
    },
    execDockerControl: async (args) => {
      controlCalls.push(args);
    },
  });
  assert.deepEqual(removed, ['abc123', 'def456']);
  assert.deepEqual(controlCalls, [['rm', '-f', 'abc123', 'def456']]);

  const none = await cleanupOrphanContainers({
    execDockerOutput: async () => '',
    execDockerControl: async () => {
      throw new Error('Should not call docker rm when no orphans exist');
    },
  });
  assert.deepEqual(none, []);
}

console.log('Phase 2B sandbox runner tests passed');
