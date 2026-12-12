import * as Y from 'yjs';
import type { ReplayStore, ReplayUpdateInput } from '@interviewr/shared/replay-store';

export interface ReplayRecorderOptions {
  flushIntervalMs?: number;
  coalesceWindowMs?: number;
}

/**
 * Buffers Yjs document updates in memory and flushes compacted batches to
 * persistent storage asynchronously on a timer so the live WebSocket sync
 * broadcast path never awaits database I/O.
 */
export class ReplayRecorder {
  private readonly store: ReplayStore;
  private readonly coalesceWindowMs: number;
  private readonly pending = new Map<string, ReplayUpdateInput[]>();
  private readonly cappedRooms = new Set<string>();
  private readonly flushing = new Map<string, Promise<void>>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(store: ReplayStore, options: ReplayRecorderOptions = {}) {
    this.store = store;
    this.coalesceWindowMs = options.coalesceWindowMs ?? 100;
    const flushIntervalMs = options.flushIntervalMs ?? 500;

    this.timer = setInterval(() => {
      void this.flushAll();
    }, flushIntervalMs);
    this.timer.unref();
  }

  record(roomId: string, update: Uint8Array): void {
    if (this.cappedRooms.has(roomId) || update.byteLength === 0) {
      return;
    }

    let queue = this.pending.get(roomId);
    if (!queue) {
      queue = [];
      this.pending.set(roomId, queue);
    }
    queue.push({ timestamp: new Date(), update });
  }

  private coalesceBatch(items: ReplayUpdateInput[]): ReplayUpdateInput[] {
    if (items.length <= 1 || this.coalesceWindowMs <= 0) {
      return items;
    }

    const result: ReplayUpdateInput[] = [];
    let bucketStart = items[0].timestamp.getTime();
    let bucketTimestamp = items[0].timestamp;
    let bucketUpdates: Uint8Array[] = [items[0].update];

    for (let i = 1; i < items.length; i += 1) {
      const item = items[i];
      if (item.timestamp.getTime() - bucketStart <= this.coalesceWindowMs) {
        bucketUpdates.push(item.update);
      } else {
        result.push({
          timestamp: bucketTimestamp,
          update: bucketUpdates.length === 1 ? bucketUpdates[0] : Y.mergeUpdates(bucketUpdates),
        });
        bucketStart = item.timestamp.getTime();
        bucketTimestamp = item.timestamp;
        bucketUpdates = [item.update];
      }
    }

    result.push({
      timestamp: bucketTimestamp,
      update: bucketUpdates.length === 1 ? bucketUpdates[0] : Y.mergeUpdates(bucketUpdates),
    });

    return result;
  }

  async flushRoom(roomId: string): Promise<void> {
    const previous = this.flushing.get(roomId) ?? Promise.resolve();
    const next = previous.then(async () => {
      const items = this.pending.get(roomId);
      if (!items || items.length === 0) {
        return;
      }
      this.pending.set(roomId, []);

      try {
        const compacted = this.coalesceBatch(items);
        const res = await this.store.appendUpdates(roomId, compacted);
        if (res.capped) {
          this.cappedRooms.add(roomId);
          this.pending.delete(roomId);
        }
      } catch (err) {
        console.error(`[collab] replay flush error for room ${roomId}:`, err);
      }
    });

    this.flushing.set(roomId, next);
    await next;
  }

  async flushAll(): Promise<void> {
    const roomIds = Array.from(this.pending.keys());
    await Promise.all(roomIds.map((roomId) => this.flushRoom(roomId)));
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.flushAll();
  }
}
