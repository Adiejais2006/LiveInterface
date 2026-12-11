import { spawn, type ChildProcess } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import type { RoomLanguage, SubmissionResult } from '@interviewr/shared';

export interface SandboxConfig {
  timeoutMs: number;
  maxOutputBytes: number;
  memoryMb: number;
  cpus: number;
  pidsLimit: number;
  pythonImage: string;
  nodeImage: string;
}

export interface RunSandboxInput {
  submissionId: string;
  language: RoomLanguage;
  code: string;
}

export interface DockerControlDeps {
  spawnRun?: (args: string[]) => ChildProcess;
  execDockerControl?: (args: string[]) => Promise<void>;
}

export function loadSandboxConfigFromEnv(): SandboxConfig {
  return {
    timeoutMs: Math.max(500, Number(process.env.EXECUTION_TIMEOUT_MS ?? 5000)),
    maxOutputBytes: Math.max(1024, Number(process.env.MAX_OUTPUT_BYTES ?? 65_536)),
    memoryMb: Math.max(32, Number(process.env.RUNNER_MEMORY_MB ?? 128)),
    cpus: Math.max(0.1, Number(process.env.RUNNER_CPUS ?? 0.5)),
    pidsLimit: Math.max(16, Number(process.env.RUNNER_PIDS_LIMIT ?? 64)),
    pythonImage: process.env.PYTHON_RUNNER_IMAGE ?? 'interviewr-runner-python:latest',
    nodeImage: process.env.NODE_RUNNER_IMAGE ?? 'interviewr-runner-node:latest',
  };
}

export function buildContainerName(submissionId: string): string {
  const safeId = submissionId.replace(/[^a-zA-Z0-9_.-]/g, '');
  return `interviewr-run-${safeId || Date.now()}`;
}

export function buildDockerRunArgs(
  containerName: string,
  language: RoomLanguage,
  config: SandboxConfig,
): string[] {
  const image = language === 'python' ? config.pythonImage : config.nodeImage;
  const memoryFlag = `${config.memoryMb}m`;

  return [
    'run',
    // Assign a deterministic per-job name so timeout and cleanup hooks can
    // target and remove the exact container.
    '--name',
    containerName,
    // Keep stdin open so candidate code streams directly into the container
    // without mounting any host directory into the sandbox.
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
    image,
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

  const containerName = buildContainerName(input.submissionId);
  const args = buildDockerRunArgs(containerName, input.language, config);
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
      }, config.timeoutMs);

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

      child.stdin?.end(input.code, 'utf8');
    });

    const durationMs = Math.round(performance.now() - startedAt);
    let stderr = stderrBuffer.toString();
    if (timedOut) {
      const timeoutNote = `Execution timed out after ${config.timeoutMs}ms and container was killed.`;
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
