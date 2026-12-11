import crypto from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import type { RoomLanguage } from './rooms.js';
import type {
  CreateProblemInput,
  Problem,
  ProblemDifficulty,
  TestCase,
  UpdateProblemInput,
} from './problems.js';

export interface StoredProblem {
  _id: string;
  title: string;
  statement: string;
  difficulty: ProblemDifficulty;
  starterCode: Record<RoomLanguage, string>;
  testCases: TestCase[];
  timeLimitMs: number;
  memoryLimitMb: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProblemStore {
  listProblems(): Promise<Problem[]>;
  getProblem(problemId: string): Promise<Problem | null>;
  createProblem(input: CreateProblemInput): Promise<Problem>;
  updateProblem(problemId: string, input: UpdateProblemInput): Promise<Problem | null>;
  deleteProblem(problemId: string): Promise<boolean>;
  seedIfEmpty(problems: CreateProblemInput[]): Promise<number>;
}

function toProblem(doc: StoredProblem): Problem {
  return {
    problemId: doc._id,
    title: doc.title,
    statement: doc.statement,
    difficulty: doc.difficulty,
    starterCode: doc.starterCode,
    testCases: doc.testCases,
    timeLimitMs: doc.timeLimitMs,
    memoryLimitMb: doc.memoryLimitMb,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function makeProblemId(input: CreateProblemInput): string {
  if (input.problemId && input.problemId.trim().length > 0) {
    return input.problemId.trim();
  }
  const slug = input.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = crypto.randomBytes(3).toString('hex');
  return slug ? `${slug}-${suffix}` : crypto.randomUUID();
}

export class MongoProblemStore implements ProblemStore {
  private readonly collection: Collection<StoredProblem>;

  constructor(db: Db) {
    this.collection = db.collection<StoredProblem>('problems');
  }

  async listProblems(): Promise<Problem[]> {
    const docs = await this.collection.find({}).sort({ createdAt: 1 }).toArray();
    return docs.map(toProblem);
  }

  async getProblem(problemId: string): Promise<Problem | null> {
    const doc = await this.collection.findOne({ _id: problemId });
    return doc ? toProblem(doc) : null;
  }

  async createProblem(input: CreateProblemInput): Promise<Problem> {
    const now = new Date();
    const doc: StoredProblem = {
      _id: makeProblemId(input),
      title: input.title,
      statement: input.statement,
      difficulty: input.difficulty,
      starterCode: input.starterCode,
      testCases: input.testCases,
      timeLimitMs: input.timeLimitMs,
      memoryLimitMb: input.memoryLimitMb,
      createdAt: now,
      updatedAt: now,
    };

    await this.collection.insertOne(doc);
    return toProblem(doc);
  }

  async updateProblem(problemId: string, input: UpdateProblemInput): Promise<Problem | null> {
    const updated = await this.collection.findOneAndUpdate(
      { _id: problemId },
      { $set: { ...input, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    return updated ? toProblem(updated) : null;
  }

  async deleteProblem(problemId: string): Promise<boolean> {
    const result = await this.collection.deleteOne({ _id: problemId });
    return result.deletedCount > 0;
  }

  async seedIfEmpty(problems: CreateProblemInput[]): Promise<number> {
    const count = await this.collection.countDocuments();
    if (count > 0 || problems.length === 0) return 0;

    const now = new Date();
    const docs: StoredProblem[] = problems.map((item) => ({
      _id: makeProblemId(item),
      title: item.title,
      statement: item.statement,
      difficulty: item.difficulty,
      starterCode: item.starterCode,
      testCases: item.testCases,
      timeLimitMs: item.timeLimitMs,
      memoryLimitMb: item.memoryLimitMb,
      createdAt: now,
      updatedAt: now,
    }));

    await this.collection.insertMany(docs);
    return docs.length;
  }
}

export class InMemoryProblemStore implements ProblemStore {
  private readonly problems = new Map<string, StoredProblem>();

  async listProblems(): Promise<Problem[]> {
    return Array.from(this.problems.values()).map(toProblem);
  }

  async getProblem(problemId: string): Promise<Problem | null> {
    const doc = this.problems.get(problemId);
    return doc ? toProblem(doc) : null;
  }

  async createProblem(input: CreateProblemInput): Promise<Problem> {
    const now = new Date();
    const doc: StoredProblem = {
      _id: makeProblemId(input),
      title: input.title,
      statement: input.statement,
      difficulty: input.difficulty,
      starterCode: input.starterCode,
      testCases: input.testCases,
      timeLimitMs: input.timeLimitMs,
      memoryLimitMb: input.memoryLimitMb,
      createdAt: now,
      updatedAt: now,
    };
    this.problems.set(doc._id, doc);
    return toProblem(doc);
  }

  async updateProblem(problemId: string, input: UpdateProblemInput): Promise<Problem | null> {
    const existing = this.problems.get(problemId);
    if (!existing) return null;

    const updated: StoredProblem = {
      ...existing,
      ...input,
      updatedAt: new Date(),
    };
    this.problems.set(problemId, updated);
    return toProblem(updated);
  }

  async deleteProblem(problemId: string): Promise<boolean> {
    return this.problems.delete(problemId);
  }

  async seedIfEmpty(problems: CreateProblemInput[]): Promise<number> {
    if (this.problems.size > 0) return 0;
    for (const item of problems) {
      await this.createProblem(item);
    }
    return problems.length;
  }
}
