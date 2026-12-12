import express from 'express';
import cors from 'cors';
import {
  MAX_CODE_BYTES,
  MAX_EVIDENCE_LENGTH,
  MAX_NOTE_LENGTH,
  ROOM_RATE_LIMIT_MAX,
  isProblemDifficulty,
  isRoomLanguage,
  isRubricCategory,
  maskProblemForRole,
  maskSubmissionViewForRole,
  type CreateProblemInput,
  type CreateRoomRequest,
  type HealthCheckResponse,
  type OpsMetrics,
  type ReplaySubmissionMarker,
  type ReplayUpdateFrame,
  type RoomReplay,
  type RoomRole,
  type RoomSummary,
  type RubricEntries,
  type TestCase,
  type UpdateProblemInput,
} from '@interviewr/shared';
import {
  InMemoryInterviewerStore,
  type InterviewerStore,
} from '@interviewr/shared/interviewer-store';
import type { ProblemStore } from '@interviewr/shared/problem-store';
import { InMemoryReplayStore, type ReplayStore } from '@interviewr/shared/replay-store';
import type { RoomStore } from '@interviewr/shared/room-store';
import { toSubmissionView, type SubmissionStore } from '@interviewr/shared/submission-store';
import type { RoomRateLimiter, StatusPublisher, SubmissionQueue } from './submission-infra.js';

export interface ApiAppDeps {
  roomStore: RoomStore;
  problemStore: ProblemStore;
  submissionStore: SubmissionStore;
  interviewerStore?: InterviewerStore;
  replayStore?: ReplayStore;
  submissionQueue: SubmissionQueue;
  rateLimiter: RoomRateLimiter;
  statusPublisher: StatusPublisher;
  corsOrigin: string;
}

function extractToken(req: express.Request): string {
  if (typeof req.query.token === 'string' && req.query.token.trim().length > 0) {
    return req.query.token.trim();
  }

  const authHeader = req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }

  return '';
}

function extractRoomIdHeaderOrQuery(req: express.Request): string {
  if (typeof req.query.roomId === 'string' && req.query.roomId.trim().length > 0) {
    return req.query.roomId.trim();
  }
  const header = req.header('x-room-id');
  return header ? header.trim() : '';
}

function isValidTestCase(value: unknown): value is TestCase {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.input === 'string' &&
    typeof candidate.expectedOutput === 'string' &&
    typeof candidate.isHidden === 'boolean'
  );
}

function validateCreateProblemBody(
  body: unknown,
): { ok: true; data: CreateProblemInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const raw = body as Record<string, unknown>;

  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) {
    return { ok: false, error: 'Problem title must be a non-empty string.' };
  }
  if (typeof raw.statement !== 'string') {
    return { ok: false, error: 'Problem statement must be a string.' };
  }
  if (!isProblemDifficulty(raw.difficulty)) {
    return { ok: false, error: 'Difficulty must be "easy", "medium", or "hard".' };
  }
  if (
    !raw.starterCode ||
    typeof raw.starterCode !== 'object' ||
    typeof (raw.starterCode as Record<string, unknown>).python !== 'string' ||
    typeof (raw.starterCode as Record<string, unknown>).javascript !== 'string'
  ) {
    return { ok: false, error: 'starterCode must provide python and javascript strings.' };
  }
  if (
    !Array.isArray(raw.testCases) ||
    raw.testCases.length === 0 ||
    !raw.testCases.every(isValidTestCase)
  ) {
    return {
      ok: false,
      error: 'testCases must be a non-empty array of { input, expectedOutput, isHidden }.',
    };
  }
  if (typeof raw.timeLimitMs !== 'number' || raw.timeLimitMs <= 0) {
    return { ok: false, error: 'timeLimitMs must be a positive number.' };
  }
  if (typeof raw.memoryLimitMb !== 'number' || raw.memoryLimitMb <= 0) {
    return { ok: false, error: 'memoryLimitMb must be a positive number.' };
  }

  return {
    ok: true,
    data: {
      ...(typeof raw.problemId === 'string' && raw.problemId.trim()
        ? { problemId: raw.problemId.trim() }
        : {}),
      title: raw.title.trim(),
      statement: raw.statement,
      difficulty: raw.difficulty,
      starterCode: {
        python: (raw.starterCode as Record<string, string>).python,
        javascript: (raw.starterCode as Record<string, string>).javascript,
      },
      testCases: raw.testCases,
      timeLimitMs: raw.timeLimitMs,
      memoryLimitMb: raw.memoryLimitMb,
    },
  };
}

function validateUpdateProblemBody(
  body: unknown,
): { ok: true; data: UpdateProblemInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const raw = body as Record<string, unknown>;
  const data: UpdateProblemInput = {};

  if (raw.title !== undefined) {
    if (typeof raw.title !== 'string' || raw.title.trim().length === 0) {
      return { ok: false, error: 'Problem title must be a non-empty string.' };
    }
    data.title = raw.title.trim();
  }
  if (raw.statement !== undefined) {
    if (typeof raw.statement !== 'string') {
      return { ok: false, error: 'Problem statement must be a string.' };
    }
    data.statement = raw.statement;
  }
  if (raw.difficulty !== undefined) {
    if (!isProblemDifficulty(raw.difficulty)) {
      return { ok: false, error: 'Difficulty must be "easy", "medium", or "hard".' };
    }
    data.difficulty = raw.difficulty;
  }
  if (raw.starterCode !== undefined) {
    if (
      !raw.starterCode ||
      typeof raw.starterCode !== 'object' ||
      typeof (raw.starterCode as Record<string, unknown>).python !== 'string' ||
      typeof (raw.starterCode as Record<string, unknown>).javascript !== 'string'
    ) {
      return { ok: false, error: 'starterCode must provide python and javascript strings.' };
    }
    data.starterCode = {
      python: (raw.starterCode as Record<string, string>).python,
      javascript: (raw.starterCode as Record<string, string>).javascript,
    };
  }
  if (raw.testCases !== undefined) {
    if (
      !Array.isArray(raw.testCases) ||
      raw.testCases.length === 0 ||
      !raw.testCases.every(isValidTestCase)
    ) {
      return {
        ok: false,
        error: 'testCases must be a non-empty array of { input, expectedOutput, isHidden }.',
      };
    }
    data.testCases = raw.testCases;
  }
  if (raw.timeLimitMs !== undefined) {
    if (typeof raw.timeLimitMs !== 'number' || raw.timeLimitMs <= 0) {
      return { ok: false, error: 'timeLimitMs must be a positive number.' };
    }
    data.timeLimitMs = raw.timeLimitMs;
  }
  if (raw.memoryLimitMb !== undefined) {
    if (typeof raw.memoryLimitMb !== 'number' || raw.memoryLimitMb <= 0) {
      return { ok: false, error: 'memoryLimitMb must be a positive number.' };
    }
    data.memoryLimitMb = raw.memoryLimitMb;
  }

  return { ok: true, data };
}

export function createApiApp(deps: ApiAppDeps): express.Express {
  const {
    roomStore,
    problemStore,
    submissionStore,
    interviewerStore = new InMemoryInterviewerStore(),
    replayStore = new InMemoryReplayStore(),
    submissionQueue,
    rateLimiter,
    statusPublisher,
    corsOrigin,
  } = deps;

  const app = express();
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: '128kb' }));

  async function authenticateRoom(
    req: express.Request,
    res: express.Response,
    roomId: string,
    requiredRole?: RoomRole,
  ) {
    const token = extractToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing room token' });
      return null;
    }
    if (!roomId) {
      res.status(401).json({ error: 'Missing room ID' });
      return null;
    }

    const auth = await roomStore.validateToken(roomId, token);
    if (auth.status === 'not_found') {
      res.status(404).json({ error: 'Room not found' });
      return null;
    }
    if (auth.status === 'unauthorized') {
      res.status(401).json({ error: 'Invalid room token' });
      return null;
    }
    if (requiredRole && auth.room.role !== requiredRole) {
      res.status(403).json({ error: 'Interviewer token required' });
      return null;
    }

    return auth.room;
  }

  app.get('/health', (_req, res) => {
    const payload: HealthCheckResponse = {
      status: 'ok',
      service: 'api',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      version: '0.1.0',
    };
    res.status(200).json(payload);
  });

  app.get('/ops/metrics', async (_req, res, next) => {
    try {
      const [queueMetrics, windowStats] = await Promise.all([
        submissionQueue.getMetrics
          ? submissionQueue.getMetrics()
          : Promise.resolve({ queueDepth: 0, activeJobs: 0, activeWorkers: 0 }),
        submissionStore.getOpsWindowStats(60_000),
      ]);

      const payload: OpsMetrics = {
        timestamp: new Date().toISOString(),
        ...queueMetrics,
        ...windowStats,
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  app.post('/rooms', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as CreateRoomRequest;
      const language = body.language ?? 'javascript';

      if (!isRoomLanguage(language)) {
        res.status(400).json({
          error: 'Unsupported language. Expected "python" or "javascript".',
        });
        return;
      }

      const created = await roomStore.createRoom(language);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.get('/rooms/:id', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id);
      if (!room) return;
      res.status(200).json(room);
    } catch (err) {
      next(err);
    }
  });

  // Problem CRUD: strictly enforced interviewer-only in the API.
  app.get('/problems', async (req, res, next) => {
    try {
      const roomId = extractRoomIdHeaderOrQuery(req);
      const auth = await authenticateRoom(req, res, roomId, 'interviewer');
      if (!auth) return;

      const problems = await problemStore.listProblems();
      res.status(200).json({ problems });
    } catch (err) {
      next(err);
    }
  });

  app.get('/problems/:problemId', async (req, res, next) => {
    try {
      const roomId = extractRoomIdHeaderOrQuery(req);
      const auth = await authenticateRoom(req, res, roomId, 'interviewer');
      if (!auth) return;

      const problem = await problemStore.getProblem(req.params.problemId);
      if (!problem) {
        res.status(404).json({ error: 'Problem not found' });
        return;
      }
      res.status(200).json(problem);
    } catch (err) {
      next(err);
    }
  });

  app.post('/problems', async (req, res, next) => {
    try {
      const roomId = extractRoomIdHeaderOrQuery(req);
      const auth = await authenticateRoom(req, res, roomId, 'interviewer');
      if (!auth) return;

      const parsed = validateCreateProblemBody(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const created = await problemStore.createProblem(parsed.data);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  async function handleUpdateProblem(
    req: express.Request<{ problemId: string }>,
    res: express.Response,
    next: express.NextFunction,
  ) {
    try {
      const roomId = extractRoomIdHeaderOrQuery(req);
      const auth = await authenticateRoom(req, res, roomId, 'interviewer');
      if (!auth) return;

      const parsed = validateUpdateProblemBody(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const updated = await problemStore.updateProblem(req.params.problemId, parsed.data);
      if (!updated) {
        res.status(404).json({ error: 'Problem not found' });
        return;
      }
      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  }

  app.put('/problems/:problemId', handleUpdateProblem);
  app.patch('/problems/:problemId', handleUpdateProblem);

  app.delete('/problems/:problemId', async (req, res, next) => {
    try {
      const roomId = extractRoomIdHeaderOrQuery(req);
      const auth = await authenticateRoom(req, res, roomId, 'interviewer');
      if (!auth) return;

      const deleted = await problemStore.deleteProblem(req.params.problemId);
      if (!deleted) {
        res.status(404).json({ error: 'Problem not found' });
        return;
      }
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  // Attach a problem to a room (interviewer only).
  app.post('/rooms/:id/problem', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id, 'interviewer');
      if (!room) return;

      const body = (req.body ?? {}) as { problemId?: unknown };
      if (body.problemId !== null && typeof body.problemId !== 'string') {
        res.status(400).json({ error: 'problemId must be a string or null.' });
        return;
      }

      const nextProblemId = body.problemId ? body.problemId.trim() : null;
      let attachedProblem = null;

      if (nextProblemId) {
        attachedProblem = await problemStore.getProblem(nextProblemId);
        if (!attachedProblem) {
          res.status(404).json({ error: 'Problem not found' });
          return;
        }
      }

      await roomStore.setRoomProblem(room.roomId, nextProblemId);
      res.status(200).json({
        roomId: room.roomId,
        problemId: nextProblemId,
        problem: attachedProblem,
      });
    } catch (err) {
      next(err);
    }
  });

  // Read the room's attached problem; candidates NEVER see hidden test cases.
  app.get('/rooms/:id/problem', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id);
      if (!room) return;

      if (!room.problemId) {
        res.status(404).json({ error: 'No problem attached to this room' });
        return;
      }

      const problem = await problemStore.getProblem(room.problemId);
      if (!problem) {
        res.status(404).json({ error: 'Attached problem not found' });
        return;
      }

      res.status(200).json(maskProblemForRole(problem, room.role));
    } catch (err) {
      next(err);
    }
  });

  app.post('/rooms/:id/submissions', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id);
      if (!room) return;

      const body = (req.body ?? {}) as { language?: unknown; code?: unknown };

      if (!isRoomLanguage(body.language)) {
        res.status(400).json({
          error: 'Unsupported language. Expected "python" or "javascript".',
        });
        return;
      }

      if (typeof body.code !== 'string') {
        res.status(400).json({ error: 'Code must be a string.' });
        return;
      }

      const byteLength = Buffer.byteLength(body.code, 'utf8');
      if (byteLength > MAX_CODE_BYTES) {
        res.status(400).json({
          error: `Code exceeds maximum size of ${MAX_CODE_BYTES} bytes (64 KB).`,
        });
        return;
      }

      const rate = await rateLimiter.consume(room.roomId);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Rate limit exceeded: maximum ${ROOM_RATE_LIMIT_MAX} submissions per minute per room.`,
        });
        return;
      }

      // Candidate code is NEVER executed in the API process. We only persist and enqueue.
      const record = await submissionStore.createSubmission({
        roomId: room.roomId,
        role: room.role,
        language: body.language,
        problemId: room.problemId,
        code: body.code,
      });

      await submissionQueue.enqueue({
        submissionId: record.submissionId,
        roomId: record.roomId,
        language: record.language,
        code: record.code,
        problemId: record.problemId,
      });

      await statusPublisher.publish({
        type: 'submission.status',
        submissionId: record.submissionId,
        roomId: record.roomId,
        status: record.status,
        result: record.result,
        updatedAt: record.updatedAt,
      });

      res.status(201).json(maskSubmissionViewForRole(toSubmissionView(record), room.role));
    } catch (err) {
      next(err);
    }
  });

  app.get('/rooms/:id/submissions', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id);
      if (!room) return;

      const records = await submissionStore.listRoomSubmissions(room.roomId);
      const submissions = records.map((record) =>
        maskSubmissionViewForRole(toSubmissionView(record), room.role),
      );
      res.status(200).json({ submissions });
    } catch (err) {
      next(err);
    }
  });

  app.get('/rooms/:id/submissions/:submissionId', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id);
      if (!room) return;

      const record = await submissionStore.getSubmission(room.roomId, req.params.submissionId);
      if (!record) {
        res.status(404).json({ error: 'Submission not found' });
        return;
      }

      res.status(200).json(maskSubmissionViewForRole(toSubmissionView(record), room.role));
    } catch (err) {
      next(err);
    }
  });

  // Interviewer-only notes, rubric, finish, and summary endpoints.
  // Candidate tokens always receive 403 Forbidden via authenticateRoom(..., 'interviewer').
  app.get('/rooms/:id/notes', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id, 'interviewer');
      if (!room) return;

      const notes = await interviewerStore.listNotes(room.roomId);
      res.status(200).json({ notes });
    } catch (err) {
      next(err);
    }
  });

  app.post('/rooms/:id/notes', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id, 'interviewer');
      if (!room) return;

      const body = (req.body ?? {}) as { text?: unknown; submissionId?: unknown };
      if (typeof body.text !== 'string' || body.text.trim().length === 0) {
        res.status(400).json({ error: 'Note text must be a non-empty string.' });
        return;
      }
      if (body.text.length > MAX_NOTE_LENGTH) {
        res.status(400).json({
          error: `Note text exceeds maximum length of ${MAX_NOTE_LENGTH} characters.`,
        });
        return;
      }

      let submissionId: string | null = null;
      if (
        body.submissionId !== undefined &&
        body.submissionId !== null &&
        body.submissionId !== ''
      ) {
        if (typeof body.submissionId !== 'string') {
          res.status(400).json({ error: 'submissionId must be a string.' });
          return;
        }
        const linked = await submissionStore.getSubmission(room.roomId, body.submissionId);
        if (!linked) {
          res.status(404).json({ error: 'Linked submission not found in this room.' });
          return;
        }
        submissionId = linked.submissionId;
      }

      const created = await interviewerStore.createNote({
        roomId: room.roomId,
        text: body.text.trim(),
        submissionId,
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.get('/rooms/:id/rubric', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id, 'interviewer');
      if (!room) return;

      const rubric = await interviewerStore.getRubric(room.roomId);
      res.status(200).json(rubric);
    } catch (err) {
      next(err);
    }
  });

  app.put('/rooms/:id/rubric', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id, 'interviewer');
      if (!room) return;

      const body = (req.body ?? {}) as { entries?: unknown };
      if (!body.entries || typeof body.entries !== 'object' || Array.isArray(body.entries)) {
        res.status(400).json({ error: 'entries must be an object keyed by rubric category.' });
        return;
      }

      const validatedEntries: RubricEntries = {};
      for (const [key, rawValue] of Object.entries(body.entries as Record<string, unknown>)) {
        if (!isRubricCategory(key)) {
          res.status(400).json({ error: `Unknown rubric category: "${key}".` });
          return;
        }
        if (rawValue === undefined || rawValue === null) continue;
        if (typeof rawValue !== 'object' || Array.isArray(rawValue)) {
          res.status(400).json({ error: `Invalid rubric entry for "${key}".` });
          return;
        }
        const entry = rawValue as { score?: unknown; evidence?: unknown };
        if (
          typeof entry.score !== 'number' ||
          !Number.isInteger(entry.score) ||
          entry.score < 1 ||
          entry.score > 4
        ) {
          res.status(400).json({
            error: `Rubric score for "${key}" must be an integer between 1 and 4.`,
          });
          return;
        }
        if (typeof entry.evidence !== 'string') {
          res.status(400).json({ error: `Rubric evidence for "${key}" must be a string.` });
          return;
        }
        if (entry.evidence.length > MAX_EVIDENCE_LENGTH) {
          res.status(400).json({
            error: `Rubric evidence for "${key}" exceeds ${MAX_EVIDENCE_LENGTH} characters.`,
          });
          return;
        }

        validatedEntries[key] = {
          score: entry.score,
          evidence: entry.evidence,
        };
      }

      const saved = await interviewerStore.saveRubric(room.roomId, validatedEntries);
      if (saved.status === 'locked') {
        res.status(409).json({ error: 'Interview is finished; rubric cannot be edited.' });
        return;
      }

      res.status(200).json(saved.rubric);
    } catch (err) {
      next(err);
    }
  });

  app.post('/rooms/:id/finish', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id, 'interviewer');
      if (!room) return;

      const rubric = await interviewerStore.finishInterview(room.roomId);
      res.status(200).json(rubric);
    } catch (err) {
      next(err);
    }
  });

  app.get('/rooms/:id/summary', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id, 'interviewer');
      if (!room) return;

      const [problem, rubric, notes, submissionRecords] = await Promise.all([
        room.problemId ? problemStore.getProblem(room.problemId) : Promise.resolve(null),
        interviewerStore.getRubric(room.roomId),
        interviewerStore.listNotes(room.roomId),
        submissionStore.listRoomSubmissions(room.roomId, 100),
      ]);

      const summary: RoomSummary = {
        roomId: room.roomId,
        language: room.language,
        createdAt: room.createdAt,
        problem,
        rubric,
        notes,
        submissions: submissionRecords.map(toSubmissionView),
      };

      res.status(200).json(summary);
    } catch (err) {
      next(err);
    }
  });

  app.get('/rooms/:id/replay', async (req, res, next) => {
    try {
      const room = await authenticateRoom(req, res, req.params.id, 'interviewer');
      if (!room) return;

      const [replayData, submissionRecords] = await Promise.all([
        replayStore.getRoomReplayData(room.roomId),
        submissionStore.listRoomSubmissions(room.roomId, 500),
      ]);

      const allTimes = [
        ...replayData.events.map((e) => Date.parse(e.timestamp)),
        ...submissionRecords.map((s) => Date.parse(s.createdAt)),
      ].filter((t) => Number.isFinite(t));

      const startMs = allTimes.length > 0 ? Math.min(...allTimes) : Date.parse(room.createdAt);

      const updates: ReplayUpdateFrame[] = replayData.events.map((ev) => ({
        seq: ev.seq,
        timestamp: ev.timestamp,
        offsetMs: Math.max(0, Date.parse(ev.timestamp) - startMs),
        updateBase64: ev.updateBase64,
      }));

      const submissions: ReplaySubmissionMarker[] = [...submissionRecords]
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .map((sub) => ({
          submissionId: sub.submissionId,
          timestamp: sub.createdAt,
          offsetMs: Math.max(0, Date.parse(sub.createdAt) - startMs),
          language: sub.language,
          status: sub.status,
          verdict: sub.result?.verdict ?? null,
          passedCount: sub.result?.passedCount ?? null,
          totalCount: sub.result?.totalCount ?? null,
          durationMs: sub.result?.durationMs ?? null,
        }));

      const maxUpdateOffset = updates[updates.length - 1]?.offsetMs ?? 0;
      const maxSubOffset = submissions[submissions.length - 1]?.offsetMs ?? 0;
      const durationMs = Math.max(maxUpdateOffset, maxSubOffset);

      const payload: RoomReplay = {
        roomId: room.roomId,
        startedAt: new Date(startMs).toISOString(),
        durationMs,
        totalBytes: replayData.totalBytes,
        capped: replayData.capped,
        updates,
        submissions,
      };

      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      console.error('[api] unhandled error:', err);
      res.status(500).json({ error: 'Internal server error' });
    },
  );

  return app;
}
