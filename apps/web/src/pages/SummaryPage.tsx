import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { RUBRIC_CATEGORIES, RUBRIC_CATEGORY_LABELS, type RoomSummary } from '@interviewr/shared';
import { ProblemStatement } from '../components/ProblemStatement';
import { API_URL } from '../config';

export function SummaryPage() {
  const { roomId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [summary, setSummary] = useState<RoomSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();

    async function loadSummary() {
      if (!roomId || !token) {
        setError('Missing room ID or interviewer token.');
        setLoading(false);
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `${API_URL}/rooms/${encodeURIComponent(roomId)}/summary?token=${encodeURIComponent(token)}`,
          { signal: controller.signal },
        );
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Access denied (HTTP ${res.status})`);
        }
        const data = (await res.json()) as RoomSummary;
        setSummary(data);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Unable to load interview summary');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadSummary();
    return () => controller.abort();
  }, [roomId, token]);

  if (loading) {
    return (
      <main className="container">
        <div className="card">
          <h2>Loading interview summary...</h2>
        </div>
      </main>
    );
  }

  if (error || !summary) {
    return (
      <main className="container">
        <div className="card">
          <h2>Summary Unavailable</h2>
          <p className="error-text">{error ?? 'Interviewer token required'}</p>
          <Link className="btn-link" to="/">
            Back to Home
          </Link>
        </div>
      </main>
    );
  }

  const scoredValues = RUBRIC_CATEGORIES.map((c) => summary.rubric.entries[c]?.score).filter(
    (s): s is number => typeof s === 'number',
  );
  const avgScore =
    scoredValues.length > 0
      ? (scoredValues.reduce((a, b) => a + b, 0) / scoredValues.length).toFixed(2)
      : '—';

  const roomPath = `/rooms/${encodeURIComponent(summary.roomId)}?token=${encodeURIComponent(token)}`;
  const replayPath = `/rooms/${encodeURIComponent(summary.roomId)}/replay?token=${encodeURIComponent(token)}`;

  return (
    <main className="container">
      <header className="header">
        <div>
          <h1>Interview Summary — Room {summary.roomId}</h1>
          <p className="subtitle">
            Created {new Date(summary.createdAt).toLocaleString()} · Language: {summary.language}
          </p>
        </div>
        <div className="toolbar-group">
          <span className={`badge ${summary.rubric.finished ? 'badge-ok' : 'badge-warn'}`}>
            {summary.rubric.finished ? 'Finished' : 'In Progress'}
          </span>
          <Link className="btn-link btn-secondary" to={replayPath}>
            Session Replay
          </Link>
          <Link className="btn-link btn-secondary" to={roomPath}>
            Back to Room
          </Link>
        </div>
      </header>

      <div className="stack">
        <section className="card">
          <div className="card-header">
            <h2>Problem Used</h2>
            {summary.problem && (
              <span className="badge badge-info">{summary.problem.difficulty.toUpperCase()}</span>
            )}
          </div>
          {summary.problem ? (
            <>
              <p>
                <strong>{summary.problem.title}</strong> ({summary.problem.testCases.length} tests,{' '}
                {summary.problem.timeLimitMs}ms)
              </p>
              <ProblemStatement markdown={summary.problem.statement} />
            </>
          ) : (
            <p className="muted">No problem was attached to this room.</p>
          )}
        </section>

        <section className="card">
          <div className="card-header">
            <h2>Rubric Evaluation</h2>
            <span className="badge badge-info">Average: {avgScore} / 4</span>
          </div>
          <div className="grid-two">
            {RUBRIC_CATEGORIES.map((category) => {
              const entry = summary.rubric.entries[category];
              return (
                <div key={category} className="rubric-card">
                  <div className="sample-card-header">
                    <strong>{RUBRIC_CATEGORY_LABELS[category]}</strong>
                    <span className="badge badge-idle">
                      {entry ? `${entry.score} / 4` : 'Unscored'}
                    </span>
                  </div>
                  <p className="muted">{entry?.evidence || 'No evidence recorded.'}</p>
                </div>
              );
            })}
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h2>Interviewer Notes ({summary.notes.length})</h2>
          </div>
          {summary.notes.length === 0 ? (
            <p className="muted">No interviewer notes recorded.</p>
          ) : (
            <ul className="notes-list">
              {summary.notes.map((note) => (
                <li key={note.noteId} className="note-card">
                  <div className="sample-card-header">
                    <span className="muted">{new Date(note.createdAt).toLocaleString()}</span>
                    {note.submissionId && (
                      <span className="badge badge-info">
                        Submission {note.submissionId.slice(0, 8)}
                      </span>
                    )}
                  </div>
                  <p className="note-text">{note.text}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <div className="card-header">
            <h2>Submission History ({summary.submissions.length})</h2>
          </div>
          {summary.submissions.length === 0 ? (
            <p className="muted">No submissions recorded.</p>
          ) : (
            <div className="ops-table-wrap">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Time</th>
                    <th>By</th>
                    <th>Language</th>
                    <th>Status</th>
                    <th>Passed</th>
                    <th>Runtime</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.submissions.map((sub) => (
                    <tr key={sub.submissionId}>
                      <td>
                        <code>{sub.submissionId.slice(0, 8)}</code>
                      </td>
                      <td>{new Date(sub.createdAt).toLocaleTimeString()}</td>
                      <td>{sub.role}</td>
                      <td>{sub.language}</td>
                      <td>{sub.result?.verdict ?? sub.status}</td>
                      <td>
                        {sub.result?.totalCount !== undefined
                          ? `${sub.result.passedCount ?? 0} / ${sub.result.totalCount}`
                          : '—'}
                      </td>
                      <td>{sub.result ? `${sub.result.durationMs} ms` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
