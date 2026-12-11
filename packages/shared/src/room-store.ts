import crypto from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import type { CreateRoomResponse, RoomLanguage, RoomRole, ValidateRoomResponse } from './rooms.js';

export interface StoredRoom {
  _id: string;
  interviewerTokenHash: string;
  candidateTokenHash: string;
  language: RoomLanguage;
  problemId: string | null;
  createdAt: Date;
}

export type TokenValidationResult =
  | { status: 'ok'; room: ValidateRoomResponse }
  | { status: 'not_found' }
  | { status: 'unauthorized' };

export interface RoomStore {
  createRoom(language?: RoomLanguage): Promise<CreateRoomResponse>;
  validateToken(roomId: string, token: string): Promise<TokenValidationResult>;
  setRoomProblem(roomId: string, problemId: string | null): Promise<boolean>;
  getRoomProblemId(roomId: string): Promise<string | null | undefined>;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function hashesEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function buildNewRoom(language: RoomLanguage): {
  doc: StoredRoom;
  response: CreateRoomResponse;
} {
  const roomId = crypto.randomBytes(6).toString('base64url');
  const interviewerToken = crypto.randomBytes(24).toString('base64url');
  const candidateToken = crypto.randomBytes(24).toString('base64url');
  const createdAt = new Date();

  return {
    doc: {
      _id: roomId,
      interviewerTokenHash: hashToken(interviewerToken),
      candidateTokenHash: hashToken(candidateToken),
      language,
      problemId: null,
      createdAt,
    },
    response: {
      roomId,
      interviewerToken,
      candidateToken,
      language,
      createdAt: createdAt.toISOString(),
    },
  };
}

function checkRoomToken(doc: StoredRoom | null, token: string): TokenValidationResult {
  if (!doc) {
    return { status: 'not_found' };
  }

  const candidateHash = hashToken(token);
  let role: RoomRole | null = null;

  if (hashesEqual(candidateHash, doc.interviewerTokenHash)) {
    role = 'interviewer';
  } else if (hashesEqual(candidateHash, doc.candidateTokenHash)) {
    role = 'candidate';
  }

  if (!role) {
    return { status: 'unauthorized' };
  }

  return {
    status: 'ok',
    room: {
      roomId: doc._id,
      role,
      language: doc.language,
      problemId: doc.problemId ?? null,
      createdAt: doc.createdAt.toISOString(),
    },
  };
}

/**
 * MongoDB-backed room store shared by `apps/api` and `apps/collab` so token
 * validation does not couple collab latency to API availability.
 */
export class MongoRoomStore implements RoomStore {
  private readonly collection: Collection<StoredRoom>;

  constructor(db: Db) {
    this.collection = db.collection<StoredRoom>('rooms');
  }

  async createRoom(language: RoomLanguage = 'javascript'): Promise<CreateRoomResponse> {
    const { doc, response } = buildNewRoom(language);
    await this.collection.insertOne(doc);
    return response;
  }

  async validateToken(roomId: string, token: string): Promise<TokenValidationResult> {
    const doc = await this.collection.findOne({ _id: roomId });
    return checkRoomToken(doc, token);
  }

  async setRoomProblem(roomId: string, problemId: string | null): Promise<boolean> {
    const result = await this.collection.updateOne({ _id: roomId }, { $set: { problemId } });
    return result.matchedCount > 0;
  }

  async getRoomProblemId(roomId: string): Promise<string | null | undefined> {
    const doc = await this.collection.findOne({ _id: roomId }, { projection: { problemId: 1 } });
    if (!doc) return undefined;
    return doc.problemId ?? null;
  }
}

/**
 * In-memory room store for automated tests without a live MongoDB instance.
 */
export class InMemoryRoomStore implements RoomStore {
  private readonly rooms = new Map<string, StoredRoom>();

  async createRoom(language: RoomLanguage = 'javascript'): Promise<CreateRoomResponse> {
    const { doc, response } = buildNewRoom(language);
    this.rooms.set(doc._id, doc);
    return response;
  }

  async validateToken(roomId: string, token: string): Promise<TokenValidationResult> {
    const doc = this.rooms.get(roomId) ?? null;
    return checkRoomToken(doc, token);
  }

  async setRoomProblem(roomId: string, problemId: string | null): Promise<boolean> {
    const doc = this.rooms.get(roomId);
    if (!doc) return false;
    doc.problemId = problemId;
    return true;
  }

  async getRoomProblemId(roomId: string): Promise<string | null | undefined> {
    const doc = this.rooms.get(roomId);
    if (!doc) return undefined;
    return doc.problemId ?? null;
  }
}
