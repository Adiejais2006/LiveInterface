import crypto from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { MAX_REPLAY_BYTES_PER_ROOM } from './replay.js';

export interface ReplayUpdateInput {
  timestamp: Date;
  update: Uint8Array;
}

export interface StoredReplayEvent {
  _id: string;
  roomId: string;
  seq: number;
  timestamp: Date;
  updateBase64: string;
  byteLength: number;
}

export interface StoredReplayMeta {
  _id: string; // roomId
  totalBytes: number;
  nextSeq: number;
  capped: boolean;
}

export interface RoomReplayData {
  totalBytes: number;
  capped: boolean;
  events: Array<{
    seq: number;
    timestamp: string;
    updateBase64: string;
  }>;
}

export interface ReplayStore {
  appendUpdates(
    roomId: string,
    items: ReplayUpdateInput[],
  ): Promise<{ stored: number; capped: boolean }>;
  getRoomReplayData(roomId: string): Promise<RoomReplayData>;
}

export class MongoReplayStore implements ReplayStore {
  private readonly events: Collection<StoredReplayEvent>;
  private readonly meta: Collection<StoredReplayMeta>;
  private readonly maxBytesPerRoom: number;

  constructor(db: Db, maxBytesPerRoom = MAX_REPLAY_BYTES_PER_ROOM) {
    this.events = db.collection<StoredReplayEvent>('replay_events');
    this.meta = db.collection<StoredReplayMeta>('replay_meta');
    this.maxBytesPerRoom = maxBytesPerRoom;
  }

  async appendUpdates(
    roomId: string,
    items: ReplayUpdateInput[],
  ): Promise<{ stored: number; capped: boolean }> {
    if (items.length === 0) {
      const existing = await this.meta.findOne({ _id: roomId });
      return { stored: 0, capped: existing?.capped ?? false };
    }

    const existing = await this.meta.findOne({ _id: roomId });
    if (existing?.capped) {
      return { stored: 0, capped: true };
    }

    let runningBytes = existing?.totalBytes ?? 0;
    let nextSeq = existing?.nextSeq ?? 0;
    let capped = false;
    const docs: StoredReplayEvent[] = [];

    for (const item of items) {
      const byteLength = item.update.byteLength;
      if (runningBytes + byteLength > this.maxBytesPerRoom) {
        capped = true;
        break;
      }
      runningBytes += byteLength;
      docs.push({
        _id: crypto.randomUUID(),
        roomId,
        seq: nextSeq,
        timestamp: item.timestamp,
        updateBase64: Buffer.from(item.update).toString('base64'),
        byteLength,
      });
      nextSeq += 1;
    }

    if (docs.length > 0) {
      await this.events.insertMany(docs);
    }

    await this.meta.updateOne(
      { _id: roomId },
      { $set: { totalBytes: runningBytes, nextSeq, capped } },
      { upsert: true },
    );

    return { stored: docs.length, capped };
  }

  async getRoomReplayData(roomId: string): Promise<RoomReplayData> {
    const [metaDoc, eventDocs] = await Promise.all([
      this.meta.findOne({ _id: roomId }),
      this.events.find({ roomId }).sort({ seq: 1 }).toArray(),
    ]);

    return {
      totalBytes: metaDoc?.totalBytes ?? 0,
      capped: metaDoc?.capped ?? false,
      events: eventDocs.map((doc) => ({
        seq: doc.seq,
        timestamp: doc.timestamp.toISOString(),
        updateBase64: doc.updateBase64,
      })),
    };
  }
}

export class InMemoryReplayStore implements ReplayStore {
  private readonly events = new Map<string, StoredReplayEvent[]>();
  private readonly meta = new Map<string, StoredReplayMeta>();
  private readonly maxBytesPerRoom: number;

  constructor(maxBytesPerRoom = MAX_REPLAY_BYTES_PER_ROOM) {
    this.maxBytesPerRoom = maxBytesPerRoom;
  }

  async appendUpdates(
    roomId: string,
    items: ReplayUpdateInput[],
  ): Promise<{ stored: number; capped: boolean }> {
    const currentMeta = this.meta.get(roomId) ?? {
      _id: roomId,
      totalBytes: 0,
      nextSeq: 0,
      capped: false,
    };

    if (currentMeta.capped || items.length === 0) {
      return { stored: 0, capped: currentMeta.capped };
    }

    const roomEvents = this.events.get(roomId) ?? [];
    let stored = 0;

    for (const item of items) {
      const byteLength = item.update.byteLength;
      if (currentMeta.totalBytes + byteLength > this.maxBytesPerRoom) {
        currentMeta.capped = true;
        break;
      }

      currentMeta.totalBytes += byteLength;
      roomEvents.push({
        _id: crypto.randomUUID(),
        roomId,
        seq: currentMeta.nextSeq,
        timestamp: item.timestamp,
        updateBase64: Buffer.from(item.update).toString('base64'),
        byteLength,
      });
      currentMeta.nextSeq += 1;
      stored += 1;
    }

    this.events.set(roomId, roomEvents);
    this.meta.set(roomId, currentMeta);
    return { stored, capped: currentMeta.capped };
  }

  async getRoomReplayData(roomId: string): Promise<RoomReplayData> {
    const currentMeta = this.meta.get(roomId);
    const roomEvents = this.events.get(roomId) ?? [];
    return {
      totalBytes: currentMeta?.totalBytes ?? 0,
      capped: currentMeta?.capped ?? false,
      events: [...roomEvents]
        .sort((a, b) => a.seq - b.seq)
        .map((doc) => ({
          seq: doc.seq,
          timestamp: doc.timestamp.toISOString(),
          updateBase64: doc.updateBase64,
        })),
    };
  }
}
