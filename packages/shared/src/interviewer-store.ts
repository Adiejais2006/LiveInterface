import crypto from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import type { InterviewerNote, RoomRubric, RubricEntries } from './interviewer.js';

export interface StoredNote {
  _id: string;
  roomId: string;
  text: string;
  submissionId: string | null;
  createdAt: Date;
}

export interface StoredRubric {
  _id: string; // roomId
  entries: RubricEntries;
  finished: boolean;
  finishedAt: Date | null;
  updatedAt: Date;
}

export interface CreateNoteInput {
  roomId: string;
  text: string;
  submissionId?: string | null;
}

export type SaveRubricResult = { status: 'ok'; rubric: RoomRubric } | { status: 'locked' };

export interface InterviewerStore {
  listNotes(roomId: string): Promise<InterviewerNote[]>;
  createNote(input: CreateNoteInput): Promise<InterviewerNote>;
  getRubric(roomId: string): Promise<RoomRubric>;
  saveRubric(roomId: string, entries: RubricEntries): Promise<SaveRubricResult>;
  finishInterview(roomId: string): Promise<RoomRubric>;
}

function toNote(doc: StoredNote): InterviewerNote {
  return {
    noteId: doc._id,
    roomId: doc.roomId,
    text: doc.text,
    submissionId: doc.submissionId ?? null,
    createdAt: doc.createdAt.toISOString(),
  };
}

function toRubric(roomId: string, doc: StoredRubric | null): RoomRubric {
  if (!doc) {
    return {
      roomId,
      entries: {},
      finished: false,
      finishedAt: null,
      updatedAt: new Date(0).toISOString(),
    };
  }

  return {
    roomId: doc._id,
    entries: doc.entries ?? {},
    finished: doc.finished,
    finishedAt: doc.finishedAt ? doc.finishedAt.toISOString() : null,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export class MongoInterviewerStore implements InterviewerStore {
  private readonly notes: Collection<StoredNote>;
  private readonly rubrics: Collection<StoredRubric>;

  constructor(db: Db) {
    this.notes = db.collection<StoredNote>('notes');
    this.rubrics = db.collection<StoredRubric>('rubrics');
  }

  async listNotes(roomId: string): Promise<InterviewerNote[]> {
    const docs = await this.notes.find({ roomId }).sort({ createdAt: -1 }).toArray();
    return docs.map(toNote);
  }

  async createNote(input: CreateNoteInput): Promise<InterviewerNote> {
    const doc: StoredNote = {
      _id: crypto.randomUUID(),
      roomId: input.roomId,
      text: input.text,
      submissionId: input.submissionId ?? null,
      createdAt: new Date(),
    };
    await this.notes.insertOne(doc);
    return toNote(doc);
  }

  async getRubric(roomId: string): Promise<RoomRubric> {
    const doc = await this.rubrics.findOne({ _id: roomId });
    return toRubric(roomId, doc);
  }

  async saveRubric(roomId: string, entries: RubricEntries): Promise<SaveRubricResult> {
    const existing = await this.rubrics.findOne({ _id: roomId });
    if (existing?.finished) {
      return { status: 'locked' };
    }

    const now = new Date();
    const updated = await this.rubrics.findOneAndUpdate(
      { _id: roomId, finished: { $ne: true } },
      {
        $set: { entries, updatedAt: now },
        $setOnInsert: { finished: false, finishedAt: null },
      },
      { upsert: true, returnDocument: 'after' },
    );

    if (!updated) {
      return { status: 'locked' };
    }
    return { status: 'ok', rubric: toRubric(roomId, updated) };
  }

  async finishInterview(roomId: string): Promise<RoomRubric> {
    const existing = await this.rubrics.findOne({ _id: roomId });
    if (existing?.finished) {
      return toRubric(roomId, existing);
    }

    const now = new Date();
    const updated = await this.rubrics.findOneAndUpdate(
      { _id: roomId },
      {
        $set: { finished: true, finishedAt: now, updatedAt: now },
        $setOnInsert: { entries: {} },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return toRubric(roomId, updated);
  }
}

export class InMemoryInterviewerStore implements InterviewerStore {
  private readonly notes: StoredNote[] = [];
  private readonly rubrics = new Map<string, StoredRubric>();

  async listNotes(roomId: string): Promise<InterviewerNote[]> {
    return this.notes
      .filter((n) => n.roomId === roomId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(toNote);
  }

  async createNote(input: CreateNoteInput): Promise<InterviewerNote> {
    const doc: StoredNote = {
      _id: crypto.randomUUID(),
      roomId: input.roomId,
      text: input.text,
      submissionId: input.submissionId ?? null,
      createdAt: new Date(),
    };
    this.notes.push(doc);
    return toNote(doc);
  }

  async getRubric(roomId: string): Promise<RoomRubric> {
    return toRubric(roomId, this.rubrics.get(roomId) ?? null);
  }

  async saveRubric(roomId: string, entries: RubricEntries): Promise<SaveRubricResult> {
    const existing = this.rubrics.get(roomId);
    if (existing?.finished) {
      return { status: 'locked' };
    }

    const now = new Date();
    const doc: StoredRubric = {
      _id: roomId,
      entries,
      finished: false,
      finishedAt: null,
      updatedAt: now,
    };
    this.rubrics.set(roomId, doc);
    return { status: 'ok', rubric: toRubric(roomId, doc) };
  }

  async finishInterview(roomId: string): Promise<RoomRubric> {
    const existing = this.rubrics.get(roomId);
    if (existing?.finished) {
      return toRubric(roomId, existing);
    }

    const now = new Date();
    const doc: StoredRubric = {
      _id: roomId,
      entries: existing?.entries ?? {},
      finished: true,
      finishedAt: now,
      updatedAt: now,
    };
    this.rubrics.set(roomId, doc);
    return toRubric(roomId, doc);
  }
}
