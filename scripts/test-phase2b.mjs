import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  buildContainerName,
  buildDockerRunArgs,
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
  maxOutputBytes: 32,
  memoryMb: 128,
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
  'interviewr-runner-python:latest',
]) {
  assert.ok(joined.includes(required), `Missing expected Docker flag: ${required}`);
}
assert.equal(joined.includes('docker.sock'), false);
assert.equal(joined.includes(' -v '), false);
assert.equal(joined.includes('--volume'), false);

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

console.log('Phase 2B sandbox runner tests passed');
