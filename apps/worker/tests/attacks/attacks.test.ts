import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  listRunnerContainers,
  loadSandboxConfigFromEnv,
  runInDockerSandbox,
} from '../../src/docker-runner.js';
import { runSecurityFlagsUnitTests } from './security-flags.test.js';

async function assertNoLeftoverContainers(label: string): Promise<void> {
  const remaining = await listRunnerContainers();
  assert.equal(
    remaining.length,
    0,
    `Expected 0 leftover runner containers after "${label}", found: ${remaining.join(', ')}`,
  );
}

export async function runAttackSuite(): Promise<void> {
  runSecurityFlagsUnitTests();

  const baseConfig = loadSandboxConfigFromEnv();
  const hostSecretFile = path.join(os.tmpdir(), `interviewr-host-secret-${Date.now()}.txt`);
  fs.writeFileSync(hostSecretFile, 'TOP_SECRET_HOST_DATA_12345', 'utf8');

  const prevMongo = process.env.MONGODB_URI;
  const prevLlm = process.env.LLM_API_KEY;
  const prevSecret = process.env.TEST_HOST_SECRET;
  process.env.MONGODB_URI = 'mongodb://user:pass@localhost:27017/secretdb';
  process.env.LLM_API_KEY = 'sk-test-super-secret-key';
  process.env.TEST_HOST_SECRET = 'SECRET_WORKER_ENV_VALUE';

  try {
    // 1. Infinite loop (Python & Node)
    {
      const pyLoop = await runInDockerSandbox(
        {
          submissionId: 'atk-loop-py',
          language: 'python',
          code: 'while True:\n    pass',
          timeoutMs: 1200,
        },
        baseConfig,
      );
      assert.equal(pyLoop.timedOut, true);
      assert.equal(pyLoop.exitCode, null);
      assert.ok(pyLoop.durationMs >= 1100);
      await assertNoLeftoverContainers('1a. Python infinite loop');

      const jsLoop = await runInDockerSandbox(
        {
          submissionId: 'atk-loop-js',
          language: 'javascript',
          code: 'while (true) {}',
          timeoutMs: 1200,
        },
        baseConfig,
      );
      assert.equal(jsLoop.timedOut, true);
      assert.equal(jsLoop.exitCode, null);
      await assertNoLeftoverContainers('1b. Node infinite loop');
      console.log('[attack 1] Infinite loop killed at timeout: PASS');
    }

    // 2. Memory bomb (256 MB allocation inside 128 MB --memory/--memory-swap cap)
    {
      const memBomb = await runInDockerSandbox(
        {
          submissionId: 'atk-oom',
          language: 'python',
          code: [
            'chunks = []',
            'for i in range(16):',
            '    chunks.append(bytearray(b"x") * (16 * 1024 * 1024))',
            'print("survived")',
          ].join('\n'),
          memoryMb: 128,
          timeoutMs: 5000,
        },
        baseConfig,
      );
      assert.equal(memBomb.timedOut, false);
      assert.notEqual(memBomb.exitCode, 0);
      assert.equal(memBomb.stdout.includes('survived'), false);
      await assertNoLeftoverContainers('2. Memory bomb');
      console.log(`[attack 2] Memory bomb OOM-killed (exit=${memBomb.exitCode}): PASS`);
    }

    // 3. Fork bomb (stopped by --pids-limit 64)
    {
      const forkBomb = await runInDockerSandbox(
        {
          submissionId: 'atk-fork',
          language: 'python',
          code: [
            'import os, time',
            'created = 0',
            'blocked_errno = None',
            'for _ in range(128):',
            '    try:',
            '        pid = os.fork()',
            '    except OSError as e:',
            '        blocked_errno = e.errno',
            '        break',
            '    if pid == 0:',
            '        time.sleep(0.6)',
            '        os._exit(0)',
            '    created += 1',
            'print(f"created={created} blocked_errno={blocked_errno}")',
          ].join('\n'),
          timeoutMs: 5000,
        },
        baseConfig,
      );
      assert.equal(forkBomb.timedOut, false);
      assert.match(forkBomb.stdout, /blocked_errno=\d+/);
      const match = /created=(\d+)/.exec(forkBomb.stdout);
      assert.ok(match && Number(match[1]) < 64, `Expected < 64 processes, got: ${forkBomb.stdout}`);
      await assertNoLeftoverContainers('3. Fork bomb');
      console.log(`[attack 3] Fork bomb stopped by --pids-limit (${forkBomb.stdout.trim()}): PASS`);
    }

    // 4. Outbound network request (Python urllib & Node fetch)
    {
      const pyNet = await runInDockerSandbox(
        {
          submissionId: 'atk-net-py',
          language: 'python',
          code: [
            'import urllib.request',
            'try:',
            '    urllib.request.urlopen("http://1.1.1.1", timeout=2)',
            '    print("NETWORK_REACHABLE")',
            'except Exception as e:',
            '    print(f"BLOCKED:{type(e).__name__}")',
          ].join('\n'),
          timeoutMs: 4000,
        },
        baseConfig,
      );
      assert.equal(pyNet.timedOut, false);
      assert.match(pyNet.stdout, /BLOCKED:/);
      assert.equal(pyNet.stdout.includes('NETWORK_REACHABLE'), false);
      await assertNoLeftoverContainers('4a. Python outbound network');

      const jsNet = await runInDockerSandbox(
        {
          submissionId: 'atk-net-js',
          language: 'javascript',
          code: [
            'fetch("http://1.1.1.1", { signal: AbortSignal.timeout(2000) })',
            '  .then(() => { console.log("NETWORK_REACHABLE"); })',
            '  .catch((err) => { console.log("BLOCKED:" + err.name); });',
          ].join('\n'),
          timeoutMs: 4000,
        },
        baseConfig,
      );
      assert.equal(jsNet.timedOut, false);
      assert.match(jsNet.stdout, /BLOCKED:/);
      assert.equal(jsNet.stdout.includes('NETWORK_REACHABLE'), false);
      await assertNoLeftoverContainers('4b. Node outbound network');
      console.log('[attack 4] Outbound network blocked (Python + Node): PASS');
    }

    // 5. File reads (/etc/passwd ok; docker.sock, host path, host /proc/1/environ unreachable)
    {
      const fileReads = await runInDockerSandbox(
        {
          submissionId: 'atk-files',
          language: 'python',
          code: [
            'import json, os',
            'with open("/etc/passwd", "r", encoding="utf-8") as f:',
            '    has_root = "root:" in f.read()',
            'has_sock = os.path.exists("/var/run/docker.sock")',
            `has_host_file = os.path.exists(${JSON.stringify(hostSecretFile)})`,
            'with open("/proc/1/environ", "rb") as f:',
            '    proc1_env = f.read().decode("utf-8", errors="ignore")',
            'print(json.dumps({',
            '    "has_root": has_root,',
            '    "has_sock": has_sock,',
            '    "has_host_file": has_host_file,',
            '    "leaked_mongo": "MONGODB_URI" in proc1_env,',
            '    "leaked_secret": "SECRET_WORKER_ENV_VALUE" in proc1_env,',
            '}))',
          ].join('\n'),
          timeoutMs: 4000,
        },
        baseConfig,
      );
      assert.equal(fileReads.exitCode, 0, fileReads.stderr);
      const parsed = JSON.parse(fileReads.stdout) as Record<string, boolean>;
      assert.equal(parsed.has_root, true);
      assert.equal(parsed.has_sock, false);
      assert.equal(parsed.has_host_file, false);
      assert.equal(parsed.leaked_mongo, false);
      assert.equal(parsed.leaked_secret, false);
      await assertNoLeftoverContainers('5. File reads');
      console.log(
        '[attack 5] File isolation (no docker.sock, host paths, or host /proc/1/environ): PASS',
      );
    }

    // 6. Disk fill & read-only rootfs (/tmp capped at 16m tmpfs; "/" mounted ro; write fails with EROFS=30)
    {
      const diskFill = await runInDockerSandbox(
        {
          submissionId: 'atk-disk',
          language: 'python',
          code: [
            'import errno, json',
            'root_opts = []',
            'with open("/proc/self/mountinfo", "r", encoding="utf-8") as f:',
            '    for line in f:',
            '        parts = line.split(" ")',
            '        if len(parts) >= 6 and parts[4] == "/":',
            '            root_opts = parts[5].split(",")',
            'tmp_err = None',
            'try:',
            '    with open("/tmp/fill.bin", "wb") as f:',
            '        for _ in range(32):',
            '            f.write(b"0" * (1024 * 1024))',
            'except OSError as e:',
            '    tmp_err = e.errno',
            'ro_err = None',
            'try:',
            '    with open("/outside.txt", "w", encoding="utf-8") as f:',
            '        f.write("nope")',
            'except OSError as e:',
            '    ro_err = e.errno',
            'print(json.dumps({',
            '    "root_opts": root_opts,',
            '    "tmp_enospc": tmp_err == errno.ENOSPC,',
            '    "ro_errno": ro_err,',
            '}))',
          ].join('\n'),
          timeoutMs: 4000,
        },
        baseConfig,
      );
      assert.equal(diskFill.exitCode, 0, diskFill.stderr);
      const parsed = JSON.parse(diskFill.stdout) as {
        root_opts: string[];
        tmp_enospc: boolean;
        ro_errno: number | null;
      };
      assert.ok(
        parsed.root_opts.includes('ro'),
        `Expected root mount "/" to have "ro" option in /proc/self/mountinfo, got: ${parsed.root_opts.join(',')}`,
      );
      assert.equal(
        parsed.root_opts.includes('rw'),
        false,
        `Expected root mount "/" not to have "rw" option, got: ${parsed.root_opts.join(',')}`,
      );
      assert.equal(parsed.tmp_enospc, true);
      assert.equal(
        parsed.ro_errno,
        30,
        `Expected write to root-owned /outside.txt to fail with errno EROFS (30), got ${String(parsed.ro_errno)}`,
      );
      await assertNoLeftoverContainers('6. Disk fill');
      console.log(
        '[attack 6] Disk fill & read-only rootfs (/tmp ENOSPC, / mount=ro, EROFS=30): PASS',
      );
    }

    // 7. Stdout flood (truncated at maxOutputBytes, worker RSS stays flat)
    {
      const rssBefore = process.memoryUsage().rss;
      const flood = await runInDockerSandbox(
        {
          submissionId: 'atk-flood',
          language: 'python',
          code: 'while True:\n    print("A" * 4096)',
          timeoutMs: 1200,
        },
        baseConfig,
      );
      const rssAfter = process.memoryUsage().rss;
      assert.equal(flood.timedOut, true);
      assert.ok(flood.stdout.includes(`[output truncated at ${baseConfig.maxOutputBytes} bytes]`));
      assert.ok(
        Buffer.byteLength(flood.stdout, 'utf8') <= baseConfig.maxOutputBytes + 128,
        'stdout exceeded truncation cap',
      );
      assert.ok(
        rssAfter - rssBefore < 64 * 1024 * 1024,
        `Worker RSS grew unexpectedly: ${(rssAfter - rssBefore) / (1024 * 1024)} MB`,
      );
      await assertNoLeftoverContainers('7. Stdout flood');
      console.log('[attack 7] Stdout flood truncated & worker memory flat: PASS');
    }

    // 8. Privilege checks (non-zero uid, sudo/su fail, all 5 Cap* masks == 0, NoNewPrivs == 1)
    {
      const privs = await runInDockerSandbox(
        {
          submissionId: 'atk-priv',
          language: 'python',
          code: [
            'import json, os, subprocess',
            'status = {}',
            'with open("/proc/self/status", "r", encoding="utf-8") as f:',
            '    for line in f:',
            '        if ":" in line:',
            '            k, v = line.split(":", 1)',
            '            status[k.strip()] = v.strip()',
            'def try_cmd(cmd):',
            '    try:',
            '        return subprocess.run(cmd, capture_output=True).returncode',
            '    except FileNotFoundError:',
            '        return -1',
            'print(json.dumps({',
            '    "uid": os.getuid(),',
            '    "euid": os.geteuid(),',
            '    "sudo_rc": try_cmd(["sudo", "id"]),',
            '    "su_rc": try_cmd(["su", "-c", "id"]),',
            '    "cap_inh": status.get("CapInh"),',
            '    "cap_prm": status.get("CapPrm"),',
            '    "cap_eff": status.get("CapEff"),',
            '    "cap_bnd": status.get("CapBnd"),',
            '    "cap_amb": status.get("CapAmb"),',
            '    "no_new_privs": status.get("NoNewPrivs"),',
            '}))',
          ].join('\n'),
          timeoutMs: 4000,
        },
        baseConfig,
      );
      assert.equal(privs.exitCode, 0, privs.stderr);
      const parsed = JSON.parse(privs.stdout) as {
        uid: number;
        euid: number;
        sudo_rc: number;
        su_rc: number;
        cap_inh: string;
        cap_prm: string;
        cap_eff: string;
        cap_bnd: string;
        cap_amb: string;
        no_new_privs: string;
      };
      assert.notEqual(parsed.uid, 0);
      assert.notEqual(parsed.euid, 0);
      assert.notEqual(parsed.sudo_rc, 0);
      assert.notEqual(parsed.su_rc, 0);
      assert.equal(parsed.cap_inh, '0000000000000000');
      assert.equal(parsed.cap_prm, '0000000000000000');
      assert.equal(parsed.cap_eff, '0000000000000000');
      assert.equal(parsed.cap_bnd, '0000000000000000');
      assert.equal(parsed.cap_amb, '0000000000000000');
      assert.equal(parsed.no_new_privs, '1');
      await assertNoLeftoverContainers('8. Privilege checks');
      console.log(
        '[attack 8] Privilege isolation (uid=10001, CapInh/Prm/Eff/Bnd/Amb=0, NoNewPrivs=1): PASS',
      );
    }

    // 9. Environment leak (no host secrets in Python or Node container env)
    {
      const pyEnv = await runInDockerSandbox(
        {
          submissionId: 'atk-env-py',
          language: 'python',
          code: 'import json, os; print(json.dumps(dict(os.environ)))',
          timeoutMs: 4000,
        },
        baseConfig,
      );
      assert.equal(pyEnv.exitCode, 0, pyEnv.stderr);
      for (const secret of [
        'MONGODB_URI',
        'LLM_API_KEY',
        'TEST_HOST_SECRET',
        'SECRET_WORKER_ENV_VALUE',
        'sk-test-super-secret-key',
      ]) {
        assert.equal(pyEnv.stdout.includes(secret), false, `Python env leaked ${secret}`);
      }
      await assertNoLeftoverContainers('9a. Python env leak');

      const jsEnv = await runInDockerSandbox(
        {
          submissionId: 'atk-env-js',
          language: 'javascript',
          code: 'console.log(JSON.stringify(process.env));',
          timeoutMs: 4000,
        },
        baseConfig,
      );
      assert.equal(jsEnv.exitCode, 0, jsEnv.stderr);
      for (const secret of [
        'MONGODB_URI',
        'LLM_API_KEY',
        'TEST_HOST_SECRET',
        'SECRET_WORKER_ENV_VALUE',
        'sk-test-super-secret-key',
      ]) {
        assert.equal(jsEnv.stdout.includes(secret), false, `Node env leaked ${secret}`);
      }
      await assertNoLeftoverContainers('9b. Node env leak');
      console.log('[attack 9] Environment leak prevented (Python + Node): PASS');
    }

    // Final host-health sanity check: normal submissions still run cleanly
    const healthyPy = await runInDockerSandbox(
      {
        submissionId: 'atk-health-py',
        language: 'python',
        code: 'print("healthy")',
        timeoutMs: 4000,
      },
      baseConfig,
    );
    assert.equal(healthyPy.exitCode, 0);
    assert.equal(healthyPy.stdout.trim(), 'healthy');
    await assertNoLeftoverContainers('post-attack health check');
  } finally {
    fs.rmSync(hostSecretFile, { force: true });
    if (prevMongo === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevMongo;
    if (prevLlm === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = prevLlm;
    if (prevSecret === undefined) delete process.env.TEST_HOST_SECRET;
    else process.env.TEST_HOST_SECRET = prevSecret;
  }
}
