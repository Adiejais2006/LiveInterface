import fs from 'node:fs/promises';
import path from 'node:path';
import type { Storage } from './storage.js';

/**
 * Local filesystem implementation of {@link Storage} for development and tests.
 */
export class LocalFileStorage implements Storage {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolvePath(key: string): string {
    const trimmed = key.replace(/^[/\\]+/, '');
    if (!trimmed || trimmed === '.') {
      throw new Error('Storage key must be a non-empty relative path');
    }

    const target = path.resolve(this.baseDir, trimmed);
    if (!target.startsWith(`${this.baseDir}${path.sep}`)) {
      throw new Error(`Invalid storage key: "${key}" escapes base directory`);
    }

    return target;
  }

  async put(key: string, data: Uint8Array | string): Promise<void> {
    const filePath = this.resolvePath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, data);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const filePath = this.resolvePath(key);
    try {
      return await fs.readFile(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const filePath = this.resolvePath(key);
    await fs.rm(filePath, { force: true });
  }
}
