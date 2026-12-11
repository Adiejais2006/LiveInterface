import type { RoomLanguage, RoomRole } from './rooms.js';

export type ProblemDifficulty = 'easy' | 'medium' | 'hard';

export const PROBLEM_DIFFICULTIES: readonly ProblemDifficulty[] = [
  'easy',
  'medium',
  'hard',
] as const;

export function isProblemDifficulty(value: unknown): value is ProblemDifficulty {
  return value === 'easy' || value === 'medium' || value === 'hard';
}

export interface TestCase {
  input: string;
  expectedOutput: string;
  isHidden: boolean;
}

export interface Problem {
  problemId: string;
  title: string;
  statement: string;
  difficulty: ProblemDifficulty;
  starterCode: Record<RoomLanguage, string>;
  testCases: TestCase[];
  timeLimitMs: number;
  memoryLimitMb: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProblemInput {
  problemId?: string;
  title: string;
  statement: string;
  difficulty: ProblemDifficulty;
  starterCode: Record<RoomLanguage, string>;
  testCases: TestCase[];
  timeLimitMs: number;
  memoryLimitMb: number;
}

export type UpdateProblemInput = Partial<Omit<CreateProblemInput, 'problemId'>>;

/**
 * Normalize stdout/expectedOutput before comparison by converting CRLF to LF,
 * trimming trailing horizontal whitespace on each line, and trimming trailing
 * whitespace/newlines at the end.
 */
export function normalizeOutput(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\s+$/g, '');
}

export function maskProblemForRole(problem: Problem, role: RoomRole): Problem {
  if (role === 'interviewer') {
    return problem;
  }

  return {
    ...problem,
    testCases: problem.testCases.filter((tc) => !tc.isHidden),
  };
}
