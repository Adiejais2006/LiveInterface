import { spawn, type ChildProcess } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import type { RoomLanguage, SubmissionResult } from '@interviewr/shared';

export interface SandboxConfig {
  timeoutMs: number;
  maxTimeoutMs: number;
  maxOutputBytes: number;
  memoryMb: number;
  maxMemoryMb: number;
  cpus: number;
  pidsLimit: number;
  pythonImage: string;
  nodeImage: string;
}

export interface RunSandboxInput {
  submissionId: string;
  language: RoomLanguage;
  code: string;
  stdin?: string;
  timeoutMs?: number;
  memoryMb?: number;
}

export const RUNNER_LABEL_KEY = 'interviewr-runner';
export const RUNNER_LABEL_VALUE = 'true';
export const RUNNER_LABEL = `${RUNNER_LABEL_KEY}=${RUNNER_LABEL_VALUE}`;

export interface DockerControlDeps {
  spawnRun?: (args: string[]) => ChildProcess;
  execDockerControl?: (args: string[]) => Promise<void>;
  execDockerOutput?: (args: string[]) => Promise<string>;
}

export function loadSandboxConfigFromEnv(): SandboxConfig {
  const maxTimeoutMs = Math.max(500, Number(process.env.MAX_EXECUTION_TIMEOUT_MS ?? 10_000));
  const timeoutMs = Math.min(
    maxTimeoutMs,
    Math.max(500, Number(process.env.EXECUTION_TIMEOUT_MS ?? 5000)),
  );
  const maxMemoryMb = Math.max(32, Number(process.env.MAX_RUNNER_MEMORY_MB ?? 256));
  const memoryMb = Math.min(maxMemoryMb, Math.max(32, Number(process.env.RUNNER_MEMORY_MB ?? 128)));

  return {
    timeoutMs,
    maxTimeoutMs,
    maxOutputBytes: Math.max(1024, Number(process.env.MAX_OUTPUT_BYTES ?? 65_536)),
    memoryMb,
    maxMemoryMb,
    cpus: Math.max(0.1, Number(process.env.RUNNER_CPUS ?? 0.5)),
    pidsLimit: Math.max(16, Number(process.env.RUNNER_PIDS_LIMIT ?? 64)),
    pythonImage: process.env.PYTHON_RUNNER_IMAGE ?? 'interviewr-runner-python:latest',
    nodeImage: process.env.NODE_RUNNER_IMAGE ?? 'interviewr-runner-node:latest',
  };
}

export function buildContainerName(runId: string): string {
  const safeId = runId.replace(/[^a-zA-Z0-9_.-]/g, '');
  return `interviewr-run-${safeId || Date.now()}`;
}

export function buildStdinFrame(code: string, stdin = ''): string {
  const encodedCode = Buffer.from(code, 'utf8').toString('base64');
  return `${encodedCode}\n${stdin}`;
}

export function buildNodeBootstrap(targetPath = '/tmp/main.js'): string {
  return [
    'const { spawnSync } = require("node:child_process");',
    'const fs = require("node:fs");',
    'const bytes = [];',
    'const one = Buffer.alloc(1);',
    'while (true) {',
    '  let n = 0;',
    '  try { n = fs.readSync(0, one, 0, 1, null); } catch (e) { if (e.code === "EAGAIN") continue; throw e; }',
    '  if (n === 0 || one[0] === 0x0a) break;',
    '  bytes.push(one[0]);',
    '}',
    'const decoded = Buffer.from(Buffer.from(bytes).toString("ascii"), "base64");',
    `fs.writeFileSync(${JSON.stringify(targetPath)}, decoded);`,
    `const res = spawnSync(process.execPath, [${JSON.stringify(targetPath)}], { stdio: "inherit" });`,
    'process.exit(res.status ?? 1);',
  ].join('\n');
}

export function buildPythonBootstrap(targetPath = '/tmp/main.py'): string {
  return [
    'import base64, os, subprocess, sys',
    'buf = bytearray()',
    'while True:',
    '    b = os.read(0, 1)',
    '    if not b or b == b"\\n":',
    '        break',
    '    buf.extend(b)',
    `with open(${JSON.stringify(targetPath)}, "wb") as f:`,
    '    f.write(base64.b64decode(bytes(buf)))',
    `sys.exit(subprocess.run([sys.executable, "-u", ${JSON.stringify(targetPath)}]).returncode)`,
  ].join('\n');
}

export function buildDockerRunArgs(
  containerName: string,
  language: RoomLanguage,
  config: SandboxConfig,
  overrideMemoryMb?: number,
): string[] {
  const image = language === 'python' ? config.pythonImage : config.nodeImage;
  const effectiveMemoryMb = Math.min(
    config.maxMemoryMb,
    Math.max(32, overrideMemoryMb ?? config.memoryMb),
  );
  const memoryFlag = `${effectiveMemoryMb}m`;

  return [
    'run',
    // Assign a deterministic per-job name so timeout and cleanup hooks can
    // target and remove the exact container.
    '--name',
    containerName,
    // Tag every sandbox container with a dedicated label so worker startup can
    // discover and remove orphaned containers left behind by abrupt crashes.
    '--label',
    RUNNER_LABEL,
    // Keep stdin open so candidate code and test input stream directly into
    // the container without mounting any host directory into the sandbox.
    '-i',
    // Disable all container networking; prevents SSRF, data exfiltration,
    // reverse shells, and probing internal API/Redis/MongoDB services.
    '--network',
    'none',
    // Cap container RAM; prevents memory-exhaustion DoS / OOM attacks against
    // the worker host.
    '--memory',
    memoryFlag,
    // Set memory+swap equal to memory (0 bytes swap); prevents bypassing the
    // RAM cap or causing disk-thrashing DoS via swap.
    '--memory-swap',
    memoryFlag,
    // Throttle CPU bandwidth; prevents infinite loops from starving other
    // workers or host services.
    '--cpus',
    String(config.cpus),
    // Cap process and thread count; prevents fork bombs from exhausting host
    // PID tables and scheduler slots.
    '--pids-limit',
    String(config.pidsLimit),
    // Mount the root filesystem read-only; prevents tampering with system
    // binaries or filling container writable layers on disk.
    '--read-only',
    // Provide a tiny RAM-backed /tmp with noexec/nosuid/nodev; prevents
    // persistent disk writes, suid privilege abuse, and executing dropped ELF binaries.
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,nodev,size=16m',
    // Force an unprivileged non-root UID/GID; limits blast radius if any
    // runtime exploit occurs inside the container.
    '--user',
    '10001:10001',
    // Drop every Linux kernel capability (CAP_NET_RAW, CAP_SYS_ADMIN, etc.);
    // removes privileged syscalls required for container breakout attempts.
    '--cap-drop',
    'ALL',
    // Block acquiring new privileges via setuid/setgid bits or file capabilities;
    // prevents local privilege escalation inside the sandbox.
    '--security-opt',
    'no-new-privileges',
    // Override the container entrypoint so base64-encoded code on stdin line 1
    // is always decoded into /tmp/main.{py,js} before execution (even if an
    // older image tag is cached), leaving remaining stdin for test input.
    '--entrypoint',
    language === 'python' ? 'python3' : 'node',
    image,
    ...(language === 'python'
      ? ['-u', '-c', buildPythonBootstrap('/tmp/main.py')]
      : ['-e', buildNodeBootstrap('/tmp/main.js')]),
  ];
}

class BoundedOutputBuffer {
  private readonly chunks: Buffer[] = [];
  private totalBytes = 0;
  private truncated = false;
  private readonly maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  append(chunk: Buffer): void {
    if (this.totalBytes >= this.maxBytes) {
      this.truncated = true;
      return;
    }

    const remaining = this.maxBytes - this.totalBytes;
    if (chunk.byteLength <= remaining) {
      this.chunks.push(chunk);
      this.totalBytes += chunk.byteLength;
    } else {
      this.chunks.push(chunk.subarray(0, remaining));
      this.totalBytes = this.maxBytes;
      this.truncated = true;
    }
  }

  toString(): string {
    const text = Buffer.concat(this.chunks).toString('utf8');
    return this.truncated ? `${text}\n[output truncated at ${this.maxBytes} bytes]` : text;
  }
}

function defaultExecDockerControl(args: string[]): Promise<void> {
  return new Promise((resolve) => {
    const proc = spawn('docker', args, { stdio: 'ignore' });
    proc.on('error', () => resolve());
    proc.on('close', () => resolve());
  });
}

function defaultExecDockerOutput(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    proc.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(new Error(stderr.trim() || `docker ${args.join(' ')} exited with ${code}`));
      }
    });
  });
}

export async function listRunnerContainers(deps: DockerControlDeps = {}): Promise<string[]> {
  const execDockerOutput = deps.execDockerOutput ?? defaultExecDockerOutput;
  const output = await execDockerOutput(['ps', '-aq', '--filter', `label=${RUNNER_LABEL}`]);
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export async function cleanupOrphanContainers(deps: DockerControlDeps = {}): Promise<string[]> {
  const execDockerControl = deps.execDockerControl ?? defaultExecDockerControl;
  const orphanIds = await listRunnerContainers(deps);
  if (orphanIds.length === 0) {
    return [];
  }
  await execDockerControl(['rm', '-f', ...orphanIds]);
  return orphanIds;
}

function defaultSpawnRun(args: string[]): ChildProcess {
  return spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
}

export async function runInDockerSandbox(
  input: RunSandboxInput,
  config: SandboxConfig = loadSandboxConfigFromEnv(),
  deps: DockerControlDeps = {},
): Promise<SubmissionResult> {
  const spawnRun = deps.spawnRun ?? defaultSpawnRun;
  const execDockerControl = deps.execDockerControl ?? defaultExecDockerControl;

  const effectiveTimeoutMs = Math.min(
    config.maxTimeoutMs,
    Math.max(500, input.timeoutMs ?? config.timeoutMs),
  );
  const containerName = buildContainerName(input.submissionId);
  const args = buildDockerRunArgs(containerName, input.language, config, input.memoryMb);
  const startedAt = performance.now();

  const stdoutBuffer = new BoundedOutputBuffer(config.maxOutputBytes);
  const stderrBuffer = new BoundedOutputBuffer(config.maxOutputBytes);

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    const child = spawnRun(args);

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        void execDockerControl(['kill', containerName]);
        child.kill('SIGKILL');
      }, effectiveTimeoutMs);

      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdoutBuffer.append(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderrBuffer.append(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      });

      child.stdin?.on('error', () => {
        // Container may exit before reading all of stdin; wait for close event.
      });

      child.on('error', (err) => {
        reject(err);
      });

      child.on('close', (code) => {
        resolve(code);
      });

      child.stdin?.end(buildStdinFrame(input.code, input.stdin), 'utf8');
    });

    const durationMs = Math.round(performance.now() - startedAt);
    let stderr = stderrBuffer.toString();
    if (timedOut) {
      const timeoutNote = `Execution timed out after ${effectiveTimeoutMs}ms and container was killed.`;
      stderr = stderr ? `${stderr}\n${timeoutNote}` : timeoutNote;
    }

    return {
      stdout: stdoutBuffer.toString(),
      stderr,
      exitCode: timedOut ? null : exitCode,
      durationMs,
      timedOut,
    };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    await execDockerControl(['rm', '-f', containerName]);
  }
}
