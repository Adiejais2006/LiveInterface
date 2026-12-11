import assert from 'node:assert/strict';
import {
  RUNNER_LABEL,
  buildDockerRunArgs,
  loadSandboxConfigFromEnv,
  type SandboxConfig,
} from '../../src/docker-runner.js';

function assertFlagPair(args: string[], flag: string, expectedValue?: string): void {
  const idx = args.indexOf(flag);
  assert.notEqual(idx, -1, `Missing required Docker security flag: ${flag}`);
  if (expectedValue !== undefined) {
    assert.equal(
      args[idx + 1],
      expectedValue,
      `Expected ${flag} to be followed by ${expectedValue}, got ${String(args[idx + 1])}`,
    );
  }
}

export function assertRequiredSecurityFlags(args: string[], config: SandboxConfig): void {
  const memoryFlag = `${config.memoryMb}m`;
  assertFlagPair(args, '--network', 'none');
  assertFlagPair(args, '--memory', memoryFlag);
  assertFlagPair(args, '--memory-swap', memoryFlag);
  assertFlagPair(args, '--cpus', String(config.cpus));
  assertFlagPair(args, '--pids-limit', String(config.pidsLimit));
  assertFlagPair(args, '--read-only');
  assertFlagPair(args, '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m');
  assertFlagPair(args, '--user', '10001:10001');
  assertFlagPair(args, '--cap-drop', 'ALL');
  assertFlagPair(args, '--security-opt', 'no-new-privileges');
  assertFlagPair(args, '--label', RUNNER_LABEL);
}

export function runSecurityFlagsUnitTests(): void {
  const config = loadSandboxConfigFromEnv();

  for (const language of ['python', 'javascript'] as const) {
    const args = buildDockerRunArgs(`interviewr-run-test-${language}`, language, config);
    assertRequiredSecurityFlags(args, config);

    // Explicitly verify '--user' is immediately followed by '10001:10001'.
    const userIdx = args.indexOf('--user');
    assert.notEqual(userIdx, -1);
    assert.equal(args[userIdx + 1], '10001:10001');
  }

  // Sabotage check: removing any required flag must fail assertRequiredSecurityFlags.
  const baseArgs = buildDockerRunArgs('interviewr-run-sabotage', 'python', config);
  const flagPairsToRemove: Array<[string, number]> = [
    ['--network', 2],
    ['--memory', 2],
    ['--memory-swap', 2],
    ['--cpus', 2],
    ['--pids-limit', 2],
    ['--read-only', 1],
    ['--tmpfs', 2],
    ['--user', 2],
    ['--cap-drop', 2],
    ['--security-opt', 2],
  ];

  for (const [flag, tokenCount] of flagPairsToRemove) {
    const sabotaged = [...baseArgs];
    const idx = sabotaged.indexOf(flag);
    assert.notEqual(idx, -1);
    sabotaged.splice(idx, tokenCount);
    assert.throws(
      () => assertRequiredSecurityFlags(sabotaged, config),
      `Expected missing ${flag} to fail security flag validation`,
    );
  }

  console.log('[unit] buildDockerRunArgs required security flags & --user 10001:10001: PASS');
}

if (
  process.argv[1] &&
  import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href
) {
  runSecurityFlagsUnitTests();
}
