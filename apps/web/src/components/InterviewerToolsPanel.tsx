import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  MAX_AI_JD_CHARS,
  MAX_EVIDENCE_LENGTH,
  MAX_NOTE_LENGTH,
  RUBRIC_CATEGORIES,
  RUBRIC_CATEGORY_LABELS,
  type AiFailureExplanation,
  type AiFeatureResponse,
  type AiJdBlueprint,
  type AiRubricSuggestions,
  type InterviewerNote,
  type RoomRubric,
  type RubricCategory,
  type RubricEntries,
  type SubmissionView,
} from '@interviewr/shared';
import { API_URL } from '../config';

interface InterviewerToolsPanelProps {
  roomId: string;
  token: string;
  submissions: SubmissionView[];
}

interface AiStatusResponse {
  status: 'available' | 'unavailable';
  available: boolean;
}

export function InterviewerToolsPanel({ roomId, token, submissions }: InterviewerToolsPanelProps) {
  const [activeTab, setActiveTab] = useState<'notes' | 'rubric' | 'blueprint'>('notes');
  const [notes, setNotes] = useState<InterviewerNote[]>([]);
  const [noteText, setNoteText] = useState('');
  const [linkedSubmissionId, setLinkedSubmissionId] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const [rubric, setRubric] = useState<RoomRubric | null>(null);
  const [draftEntries, setDraftEntries] = useState<RubricEntries>({});
  const [savingRubric, setSavingRubric] = useState(false);
  const [finishing, setFinishing] = useState(false);

  const [aiAvailable, setAiAvailable] = useState<boolean>(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [failureExplanation, setFailureExplanation] = useState<{
    submissionId: string;
    data: AiFailureExplanation;
  } | null>(null);
  const [jobDescription, setJobDescription] = useState('');
  const [blueprint, setBlueprint] = useState<AiJdBlueprint | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadToolsData = useCallback(async () => {
    try {
      const [notesRes, rubricRes, aiRes] = await Promise.all([
        fetch(
          `${API_URL}/rooms/${encodeURIComponent(roomId)}/notes?token=${encodeURIComponent(token)}`,
        ),
        fetch(
          `${API_URL}/rooms/${encodeURIComponent(roomId)}/rubric?token=${encodeURIComponent(token)}`,
        ),
        fetch(`${API_URL}/ai/status`),
      ]);

      if (notesRes.ok) {
        const notesData = (await notesRes.json()) as { notes: InterviewerNote[] };
        setNotes(notesData.notes);
      }
      if (rubricRes.ok) {
        const rubricData = (await rubricRes.json()) as RoomRubric;
        setRubric(rubricData);
        setDraftEntries(rubricData.entries);
      }
      if (aiRes.ok) {
        const aiData = (await aiRes.json()) as AiStatusResponse;
        setAiAvailable(aiData.available);
      }
    } catch {
      // Keep UI usable on transient fetch issues
    }
  }, [roomId, token]);

  useEffect(() => {
    void loadToolsData();
  }, [loadToolsData]);

  async function handleAddNote(e: FormEvent) {
    e.preventDefault();
    const trimmed = noteText.trim();
    if (!trimmed) return;

    setSavingNote(true);
    setError(null);
    setStatusMessage(null);

    try {
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(roomId)}/notes?token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: trimmed,
            submissionId: linkedSubmissionId || null,
          }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Failed to save note (HTTP ${res.status})`);
      }

      const created = (await res.json()) as InterviewerNote;
      setNotes((prev) => [created, ...prev]);
      setNoteText('');
      setLinkedSubmissionId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save note');
    } finally {
      setSavingNote(false);
    }
  }

  function updateCategory(
    category: RubricCategory,
    patch: Partial<{ score: number; evidence: string }>,
  ) {
    setDraftEntries((prev) => {
      const current = prev[category] ?? { score: 3, evidence: '' };
      return {
        ...prev,
        [category]: {
          score: patch.score ?? current.score,
          evidence: patch.evidence ?? current.evidence,
        },
      };
    });
  }

  async function handleSaveRubric(e: FormEvent) {
    e.preventDefault();
    setSavingRubric(true);
    setError(null);
    setStatusMessage(null);

    try {
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(roomId)}/rubric?token=${encodeURIComponent(token)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries: draftEntries }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Failed to save rubric (HTTP ${res.status})`);
      }

      const updated = (await res.json()) as RoomRubric;
      setRubric(updated);
      setDraftEntries(updated.entries);
      setStatusMessage('Rubric saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save rubric');
    } finally {
      setSavingRubric(false);
    }
  }

  async function handleFinishInterview() {
    setFinishing(true);
    setError(null);
    setStatusMessage(null);

    try {
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(roomId)}/finish?token=${encodeURIComponent(token)}`,
        { method: 'POST' },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Failed to finish interview (HTTP ${res.status})`);
      }
      const updated = (await res.json()) as RoomRubric;
      setRubric(updated);
      setStatusMessage('Interview marked finished; rubric is now locked.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to finish interview');
    } finally {
      setFinishing(false);
    }
  }

  async function handleSuggestRubric() {
    setAiLoading(true);
    setError(null);
    setStatusMessage(null);

    try {
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(roomId)}/ai/rubric-suggestions?token=${encodeURIComponent(token)}`,
        { method: 'POST' },
      );
      const body = (await res.json().catch(() => ({}))) as
        AiFeatureResponse<AiRubricSuggestions> | { status?: string; error?: string };

      if (res.status === 503 || ('status' in body && body.status === 'unavailable')) {
        setAiAvailable(false);
        throw new Error('AI features are unavailable.');
      }
      if (!res.ok || !('data' in body)) {
        throw new Error(
          ('error' in body && body.error) || `AI request failed (HTTP ${res.status})`,
        );
      }

      setDraftEntries(body.data);
      setStatusMessage(
        'AI-generated rubric suggestions loaded into draft — review and click Save Rubric to store.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to suggest rubric');
    } finally {
      setAiLoading(false);
    }
  }

  async function handleExplainFailure() {
    const targetSubmissionId = linkedSubmissionId || submissions[0]?.submissionId;
    if (!targetSubmissionId) {
      setError('Select or run a submission first to explain its failure.');
      return;
    }

    setAiLoading(true);
    setError(null);
    setStatusMessage(null);

    try {
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(roomId)}/ai/explain-failure?token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ submissionId: targetSubmissionId }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as
        AiFeatureResponse<AiFailureExplanation> | { status?: string; error?: string };

      if (res.status === 503 || ('status' in body && body.status === 'unavailable')) {
        setAiAvailable(false);
        throw new Error('AI features are unavailable.');
      }
      if (!res.ok || !('data' in body)) {
        throw new Error(
          ('error' in body && body.error) || `AI request failed (HTTP ${res.status})`,
        );
      }

      setFailureExplanation({ submissionId: targetSubmissionId, data: body.data });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to explain failure');
    } finally {
      setAiLoading(false);
    }
  }

  async function handleGenerateBlueprint(e: FormEvent) {
    e.preventDefault();
    if (!jobDescription.trim()) return;

    setAiLoading(true);
    setError(null);
    setStatusMessage(null);

    try {
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(roomId)}/ai/jd-blueprint?token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobDescription }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as
        AiFeatureResponse<AiJdBlueprint> | { status?: string; error?: string };

      if (res.status === 503 || ('status' in body && body.status === 'unavailable')) {
        setAiAvailable(false);
        throw new Error('AI features are unavailable.');
      }
      if (!res.ok || !('data' in body)) {
        throw new Error(
          ('error' in body && body.error) || `AI request failed (HTTP ${res.status})`,
        );
      }

      setBlueprint(body.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate blueprint');
    } finally {
      setAiLoading(false);
    }
  }

  const isFinished = rubric?.finished ?? false;
  const summaryPath = `/rooms/${encodeURIComponent(roomId)}/summary?token=${encodeURIComponent(token)}`;
  const replayPath = `/rooms/${encodeURIComponent(roomId)}/replay?token=${encodeURIComponent(token)}`;

  return (
    <aside className="interviewer-pane" aria-label="Interviewer tools">
      <div className="interviewer-header">
        <div>
          <h3>Interviewer Tools</h3>
          <span className="muted">Private — never sent to candidate</span>
        </div>
        <div className="toolbar-group">
          <Link className="btn-link btn-small-link" to={replayPath}>
            Replay
          </Link>
          <Link className="btn-link btn-small-link" to={summaryPath}>
            Summary
          </Link>
        </div>
      </div>

      <div className="interviewer-controls">
        <div className="tab-group">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'notes' ? 'tab-active' : ''}`}
            onClick={() => setActiveTab('notes')}
          >
            Notes ({notes.length})
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'rubric' ? 'tab-active' : ''}`}
            onClick={() => setActiveTab('rubric')}
          >
            Rubric
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'blueprint' ? 'tab-active' : ''}`}
            onClick={() => setActiveTab('blueprint')}
          >
            JD AI
          </button>
        </div>

        {isFinished ? (
          <span className="badge badge-ok">Finished</span>
        ) : (
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => void handleFinishInterview()}
            disabled={finishing}
          >
            {finishing ? 'Finishing...' : 'Finish'}
          </button>
        )}
      </div>

      {error && <p className="error-text">{error}</p>}
      {statusMessage && <p className="success-text">{statusMessage}</p>}

      {activeTab === 'notes' && (
        <div className="interviewer-body">
          <form className="stack" onSubmit={(e) => void handleAddNote(e)}>
            <textarea
              rows={3}
              maxLength={MAX_NOTE_LENGTH}
              placeholder="Add private timestamped observation..."
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              required
            />

            <label className="field">
              <span>Submission (for note link or AI explain)</span>
              <select
                value={linkedSubmissionId}
                onChange={(e) => setLinkedSubmissionId(e.target.value)}
              >
                <option value="">Latest / None</option>
                {submissions.map((sub) => (
                  <option key={sub.submissionId} value={sub.submissionId}>
                    {sub.submissionId.slice(0, 8)} · {sub.language}
                    {sub.result?.totalCount !== undefined
                      ? ` (${sub.result.passedCount ?? 0}/${sub.result.totalCount})`
                      : ''}
                  </option>
                ))}
              </select>
            </label>

            <div className="toolbar-group">
              <button type="submit" disabled={savingNote}>
                {savingNote ? 'Saving...' : 'Add Note'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={!aiAvailable || aiLoading || submissions.length === 0}
                onClick={() => void handleExplainFailure()}
              >
                {!aiAvailable
                  ? 'AI: unavailable'
                  : aiLoading
                    ? 'Explaining...'
                    : 'AI: Explain Failure'}
              </button>
            </div>
          </form>

          {failureExplanation && (
            <div className="ai-card" aria-label="AI failure explanation">
              <div className="sample-card-header">
                <strong>AI-Generated Explanation</strong>
                <span className="badge badge-info">
                  {failureExplanation.submissionId.slice(0, 8)}
                </span>
              </div>
              <p className="note-text">
                <strong>Summary:</strong> {failureExplanation.data.summary}
              </p>
              <p className="note-text">
                <strong>Root Cause:</strong> {failureExplanation.data.likelyRootCause}
              </p>
              <p className="note-text">
                <strong>Time Complexity:</strong> {failureExplanation.data.estimatedTimeComplexity}
              </p>
              <p className="note-text">
                <strong>Follow-up:</strong> {failureExplanation.data.followUpPrompt}
              </p>
            </div>
          )}

          <ul className="notes-list">
            {notes.length === 0 ? (
              <li className="muted">No notes recorded yet.</li>
            ) : (
              notes.map((note) => (
                <li key={note.noteId} className="note-card">
                  <div className="sample-card-header">
                    <span className="muted">{new Date(note.createdAt).toLocaleTimeString()}</span>
                    {note.submissionId && (
                      <span className="badge badge-info">Sub {note.submissionId.slice(0, 8)}</span>
                    )}
                  </div>
                  <p className="note-text">{note.text}</p>
                </li>
              ))
            )}
          </ul>
        </div>
      )}

      {activeTab === 'rubric' && (
        <form className="interviewer-body stack" onSubmit={(e) => void handleSaveRubric(e)}>
          <button
            type="button"
            className="btn-secondary"
            disabled={!aiAvailable || aiLoading || isFinished || notes.length === 0}
            onClick={() => void handleSuggestRubric()}
          >
            {!aiAvailable
              ? 'AI: unavailable'
              : aiLoading
                ? 'Analyzing Notes...'
                : 'AI: Suggest Rubric from Notes'}
          </button>

          {isFinished && (
            <p className="muted">Interview is marked finished. Rubric is read-only.</p>
          )}

          {RUBRIC_CATEGORIES.map((category) => {
            const entry = draftEntries[category];
            return (
              <div key={category} className="rubric-card">
                <div className="sample-card-header">
                  <strong>{RUBRIC_CATEGORY_LABELS[category]}</strong>
                  <select
                    aria-label={`${RUBRIC_CATEGORY_LABELS[category]} score`}
                    value={entry?.score ?? ''}
                    disabled={isFinished}
                    onChange={(e) => updateCategory(category, { score: Number(e.target.value) })}
                  >
                    <option value="" disabled>
                      Score (1-4)
                    </option>
                    <option value="1">1 - Needs improvement</option>
                    <option value="2">2 - Developing</option>
                    <option value="3">3 - Strong</option>
                    <option value="4">4 - Exceptional</option>
                  </select>
                </div>
                <textarea
                  rows={2}
                  maxLength={MAX_EVIDENCE_LENGTH}
                  placeholder={`Evidence for ${RUBRIC_CATEGORY_LABELS[category]}...`}
                  value={entry?.evidence ?? ''}
                  disabled={isFinished}
                  onChange={(e) => updateCategory(category, { evidence: e.target.value })}
                />
              </div>
            );
          })}

          <button type="submit" disabled={savingRubric || isFinished}>
            {savingRubric ? 'Saving...' : 'Save Rubric'}
          </button>
        </form>
      )}

      {activeTab === 'blueprint' && (
        <div className="interviewer-body">
          <form className="stack" onSubmit={(e) => void handleGenerateBlueprint(e)}>
            <textarea
              rows={5}
              maxLength={MAX_AI_JD_CHARS}
              placeholder="Paste a job description to get an AI-suggested interview blueprint (advice only)..."
              value={jobDescription}
              onChange={(e) => setJobDescription(e.target.value)}
              required
            />
            <button type="submit" disabled={!aiAvailable || aiLoading}>
              {!aiAvailable
                ? 'AI: unavailable'
                : aiLoading
                  ? 'Generating Blueprint...'
                  : 'AI: JD to Blueprint'}
            </button>
          </form>

          {blueprint && (
            <div className="ai-card" aria-label="AI JD blueprint">
              <div className="sample-card-header">
                <strong>AI-Generated Blueprint (Advice Only)</strong>
              </div>
              <p className="note-text">
                <strong>Skills:</strong> {blueprint.skills.join(', ')}
              </p>
              <p className="note-text">
                <strong>Difficulty Mix:</strong> Easy {blueprint.difficultyMix.easy} · Medium{' '}
                {blueprint.difficultyMix.medium} · Hard {blueprint.difficultyMix.hard}
              </p>
              <p className="note-text">
                <strong>Question Types:</strong> {blueprint.questionTypes.join(', ')}
              </p>
              <p className="note-text">
                <strong>Guidance:</strong> {blueprint.notes}
              </p>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
