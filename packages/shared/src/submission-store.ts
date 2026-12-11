import crypto from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import type { RoomLanguage, RoomRole } from './rooms.js';
import type {
  SubmissionRecord,
  SubmissionResult,
  SubmissionStatus,
  SubmissionView,
} from './submissions.js';

export interface StoredSubmission {
  _id: string;
  roomId: string;
  role: RoomRole;
  language: RoomLanguage;
  problemId: string | null;
  code: string;
  status: SubmissionStatus;
  result: SubmissionResult | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateSubmissionInput {
  roomId: string;
  role: RoomRole;
  language: RoomLanguage;
  problemId?: string | null;
  code: string;
}

export interface OpsWindowStats {
  jobsPerMin: number;
  avgEndToEndLatencyMs: number;
  p95EndToEndLatencyMs: number;
  avgExecutionMs: number;
  recentCompletedCount: number;
  recentFailedCount: number;
}

export interface SubmissionStore {
  createSubmission(input: CreateSubmissionInput): Promise<SubmissionRecord>;
  getSubmission(roomId: string, submissionId: string): Promise<SubmissionRecord | null>;
  listRoomSubmissions(roomId: string, limit?: number): Promise<SubmissionRecord[]>;
  updateSubmissionStatus(
    submissionId: string,
    status: SubmissionStatus,
    result?: SubmissionResult | null,
  ): Promise<SubmissionRecord | null>;
  getOpsWindowStats(windowMs?: number): Promise<OpsWindowStats>;
}

export function toSubmissionView(record: SubmissionRecord): SubmissionView {
  return {
    submissionId: record.submissionId,
    roomId: record.roomId,
    role: record.role,
    language: record.language,
    problemId: record.problemId,
    status: record.status,
    result: record.result,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function computeOpsStats(docs: StoredSubmission[], windowMs: number): OpsWindowStats {
  const cutoff = Date.now() - windowMs;
  const recent = docs.filter(
    (d) => (d.status === 'done' || d.status === 'failed') && d.updatedAt.getTime() >= cutoff,
  );

  const completed = recent.filter((d) => d.status === 'done');
  const failed = recent.filter((d) => d.status === 'failed');

  const e2eLatencies = recent
    .map((d) => Math.max(0, d.updatedAt.getTime() - d.createdAt.getTime()))
    .sort((a, b) => a - b);

  const execDurations = recent.map((d) => d.result?.durationMs ?? 0).filter((ms) => ms > 0);

  const avgE2E =
    e2eLatencies.length > 0
      ? Math.round(e2eLatencies.reduce((s, v) => s + v, 0) / e2eLatencies.length)
      : 0;
  const p95E2E =
    e2eLatencies.length > 0
      ? e2eLatencies[Math.min(e2eLatencies.length - 1, Math.ceil(e2eLatencies.length * 0.95) - 1)]
      : 0;
  const avgExec =
    execDurations.length > 0
      ? Math.round(execDurations.reduce((s, v) => s + v, 0) / execDurations.length)
      : 0;

  const jobsPerMin = Math.round((recent.length / (windowMs / 60_000)) * 10) / 10;

  return {
    jobsPerMin,
    avgEndToEndLatencyMs: avgE2E,
    p95EndToEndLatencyMs: p95E2E,
    avgExecutionMs: avgExec,
    recentCompletedCount: completed.length,
    recentFailedCount: failed.length,
  };
}

function toRecord(doc: StoredSubmission): SubmissionRecord {
  return {
    submissionId: doc._id,
    roomId: doc.roomId,
    role: doc.role,
    language: doc.language,
    problemId: doc.problemId ?? null,
    code: doc.code,
    status: doc.status,
    result: doc.result,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export class MongoSubmissionStore implements SubmissionStore {
  private readonly collection: Collection<StoredSubmission>;

  constructor(db: Db) {
    this.collection = db.collection<StoredSubmission>('submissions');
  }

  async createSubmission(input: CreateSubmissionInput): Promise<SubmissionRecord> {
    const now = new Date();
    const doc: StoredSubmission = {
      _id: crypto.randomUUID(),
      roomId: input.roomId,
      role: input.role,
      language: input.language,
      problemId: input.problemId ?? null,
      code: input.code,
      status: 'queued',
      result: null,
      createdAt: now,
      updatedAt: now,
    };

    await this.collection.insertOne(doc);
    return toRecord(doc);
  }

  async getSubmission(roomId: string, submissionId: string): Promise<SubmissionRecord | null> {
    const doc = await this.collection.findOne({ _id: submissionId, roomId });
    return doc ? toRecord(doc) : null;
  }

  async listRoomSubmissions(roomId: string, limit = 25): Promise<SubmissionRecord[]> {
    const docs = await this.collection
      .find({ roomId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return docs.map(toRecord);
  }

  async updateSubmissionStatus(
    submissionId: string,
    status: SubmissionStatus,
    result: SubmissionResult | null = null,
  ): Promise<SubmissionRecord | null> {
    const updated = await this.collection.findOneAndUpdate(
      { _id: submissionId },
      { $set: { status, result, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    return updated ? toRecord(updated) : null;
  }

  async getOpsWindowStats(windowMs = 60_000): Promise<OpsWindowStats> {
    const cutoff = new Date(Date.now() - windowMs);
    const docs = await this.collection
      .find({ status: { $in: ['done', 'failed'] }, updatedAt: { $gte: cutoff } })
      .sort({ updatedAt: -1 })
      .limit(2000)
      .toArray();
    return computeOpsStats(docs, windowMs);
  }
}

export class InMemorySubmissionStore implements SubmissionStore {
  private readonly submissions = new Map<string, StoredSubmission>();

  async createSubmission(input: CreateSubmissionInput): Promise<SubmissionRecord> {
    const now = new Date();
    const doc: StoredSubmission = {
      _id: crypto.randomUUID(),
      roomId: input.roomId,
      role: input.role,
      language: input.language,
      problemId: input.problemId ?? null,
      code: input.code,
      status: 'queued',
      result: null,
      createdAt: now,
      updatedAt: now,
    };
    this.submissions.set(doc._id, doc);
    return toRecord(doc);
  }

  async getSubmission(roomId: string, submissionId: string): Promise<SubmissionRecord | null> {
    const doc = this.submissions.get(submissionId);
    if (!doc || doc.roomId !== roomId) return null;
    return toRecord(doc);
  }

  async listRoomSubmissions(roomId: string, limit = 25): Promise<SubmissionRecord[]> {
    return Array.from(this.submissions.values())
      .filter((doc) => doc.roomId === roomId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map(toRecord);
  }

  async updateSubmissionStatus(
    submissionId: string,
    status: SubmissionStatus,
    result: SubmissionResult | null = null,
  ): Promise<SubmissionRecord | null> {
    const doc = this.submissions.get(submissionId);
    if (!doc) return null;
    doc.status = status;
    doc.result = result;
    doc.updatedAt = new Date();
    return toRecord(doc);
  }

  async getOpsWindowStats(windowMs = 60_000): Promise<OpsWindowStats> {
    return computeOpsStats(Array.from(this.submissions.values()), windowMs);
  }
}
