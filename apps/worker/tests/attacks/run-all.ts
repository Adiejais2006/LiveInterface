import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { runAttackSuite } from './attacks.test.js';
import { testOrphanCleanup, testStalledJobHandling } from './stalled-job.test.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

const dockerInfo = spawnSync('docker', ['info'], { stdio: 'ignore' });
if (dockerInfo.status !== 0) {
  console.error(
    'Docker daemon is required to run apps/worker/tests/attacks. Start Docker and build the runner images first.',
  );
  process.exit(1);
}

await runAttackSuite();
await testOrphanCleanup();
await testStalledJobHandling();
console.log('All Phase 4 attack and reliability tests passed!');
