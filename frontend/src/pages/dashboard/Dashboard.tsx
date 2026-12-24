import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Brand } from '../../components/Brand';
import { SessionStatusBadge } from '../../components/SessionStatusBadge';
import { ApiError, type ExperienceSummary } from '../../lib/api';
import { useLogout, useMe } from '../../lib/auth';
import {
  useCreateExperience,
  useDeleteExperience,
  useDuplicateExperience,
  useExperiences,
  useUpdateExperience,
} from '../../lib/experiences';
import { useCreateSession, useSessions } from '../../lib/sessions';
import { formatSessionTime } from '../../lib/sessionUi';

const cardAccents = ['border-t-primary', 'border-t-sky', 'border-t-green'] as const;

const inputClass =
  'mt-1.5 min-h-12 w-full rounded-card border border-line bg-cream px-4 text-base text-ink outline-none transition-colors duration-150 focus:border-primary';

const secondaryButtonClass =
  'inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-cream px-4 text-sm font-bold text-ink transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-60';

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function Dashboard() {
  const { data: user } = useMe();
  const navigate = useNavigate();
  const logout = useLogout();
  const experiencesQuery = useExperiences();
  const sessionsQuery = useSessions();
  const createExperience = useCreateExperience();
  const createSession = useCreateSession();
  const updateExperience = useUpdateExperience();
  const duplicateExperience = useDuplicateExperience();
  const deleteExperience = useDeleteExperience();

  const [newTitle, setNewTitle] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);

  const handleLogout = async () => {
    setActionError(null);
    try {
      await logout.mutateAsync();
      navigate('/login', { replace: true });
    } catch (error) {
      setActionError(errorMessage(error, 'Could not log out.'));
    }
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title) {
      return;
    }
    setActionError(null);
    setStaleNotice(null);
    try {
      await createExperience.mutateAsync({ title });
      setNewTitle('');
    } catch (error) {
      setActionError(errorMessage(error, 'Could not create the experience.'));
    }
  };

  const startRename = (experience: ExperienceSummary) => {
    setActionError(null);
    setStaleNotice(null);
    setConfirmingDeleteId(null);
    setEditingId(experience.id);
    setEditTitle(experience.title);
  };

  const handleRename = async (event: FormEvent<HTMLFormElement>, experience: ExperienceSummary) => {
    event.preventDefault();
    const title = editTitle.trim();
    if (!title) {
      return;
    }
    setActionError(null);
    setStaleNotice(null);
    try {
      await updateExperience.mutateAsync({
        id: experience.id,
        draftVersion: experience.draft_version,
        changes: { title },
      });
      setEditingId(null);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stale_draft') {
        setStaleNotice(
          'This experience changed in another tab or request. The latest version has been loaded.',
        );
        setEditingId(null);
      } else {
        setActionError(errorMessage(error, 'Could not rename the experience.'));
      }
    }
  };

  const handleDuplicate = async (experience: ExperienceSummary) => {
    setActionError(null);
    setStaleNotice(null);
    try {
      await duplicateExperience.mutateAsync(experience.id);
    } catch (error) {
      setActionError(errorMessage(error, 'Could not duplicate the experience.'));
    }
  };

  const handleStartSession = async (experience: ExperienceSummary) => {
    setActionError(null);
    setStaleNotice(null);
    try {
      const session = await createSession.mutateAsync(experience.id);
      navigate(`/sessions/${session.session_id}/control`);
    } catch (error) {
      setActionError(errorMessage(error, 'Could not start the session.'));
    }
  };

  const handleDelete = async (experience: ExperienceSummary) => {
    setActionError(null);
    setStaleNotice(null);
    try {
      await deleteExperience.mutateAsync(experience.id);
      setConfirmingDeleteId(null);
      if (editingId === experience.id) {
        setEditingId(null);
      }
    } catch (error) {
      setActionError(errorMessage(error, 'Could not delete the experience.'));
    }
  };

  const experiences = experiencesQuery.data ?? [];

  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-shell flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-8">
          <Brand />
          <div className="flex items-center gap-3">
            {user ? (
              <span className="hidden text-sm font-semibold text-ink-muted sm:inline">
                Signed in as <span className="text-ink">{user.display_name}</span>
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={logout.isPending}
              className={secondaryButtonClass}
            >
              {logout.isPending ? 'Logging out…' : 'Log out'}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-shell px-5 pb-16 pt-8 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
              Host dashboard
            </p>
            <h1 className="mt-1 font-display text-3xl font-extrabold sm:text-4xl">
              Your experiences
            </h1>
            <p className="mt-2 max-w-xl text-ink-muted">
              Create an experience, build and reorder its blocks, preview it, and publish a snapshot
              when it is ready. You can also rename or duplicate one to reuse.
            </p>
          </div>
          {user ? (
            <p className="rounded-pill bg-primary-soft px-4 py-2 text-sm font-bold text-primary-strong">
              Hi, {user.display_name}
            </p>
          ) : null}
        </div>

        {actionError ? (
          <div
            role="alert"
            className="mt-6 rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
          >
            {actionError}
          </div>
        ) : null}

        <section
          aria-labelledby="new-experience-heading"
          className="mt-8 rounded-lg border border-line bg-surface p-5 shadow-soft sm:p-6"
        >
          <h2 id="new-experience-heading" className="font-display text-xl font-bold">
            New experience
          </h2>
          <form
            onSubmit={handleCreate}
            className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1">
              <label htmlFor="new-experience-title" className="block text-sm font-bold">
                Experience title
              </label>
              <input
                id="new-experience-title"
                name="title"
                type="text"
                required
                maxLength={120}
                placeholder="e.g. Friday team warm-up"
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
                className={inputClass}
              />
            </div>
            <button
              type="submit"
              disabled={createExperience.isPending}
              className="inline-flex min-h-12 items-center justify-center rounded-pill bg-primary px-6 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-60"
            >
              {createExperience.isPending ? 'Creating…' : 'Create experience'}
            </button>
          </form>
        </section>

        <section aria-labelledby="experience-list-heading" className="mt-10">
          <h2 id="experience-list-heading" className="font-display text-2xl font-bold">
            Saved experiences
          </h2>

          {staleNotice ? (
            <div
              role="alert"
              className="mt-4 rounded-card border border-sunflower bg-sunflower-soft px-4 py-3 text-sm font-semibold text-sunflower-ink"
            >
              {staleNotice}
            </div>
          ) : null}

          {experiencesQuery.isPending ? (
            <p role="status" className="mt-4 text-ink-muted">
              Loading experiences…
            </p>
          ) : experiencesQuery.isError ? (
            <div
              role="alert"
              className="mt-4 rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
            >
              <p>{errorMessage(experiencesQuery.error, 'Could not load your experiences.')}</p>
              <button
                type="button"
                onClick={() => void experiencesQuery.refetch()}
                className="mt-3 inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-surface px-4 text-sm font-bold text-ink hover:border-primary"
              >
                Try again
              </button>
            </div>
          ) : experiences.length === 0 ? (
            <div className="mt-4 rounded-card border border-dashed border-line bg-surface p-8 text-center">
              <p className="font-display text-lg font-bold">No experiences yet</p>
              <p className="mt-1 text-sm text-ink-muted">
                Use the form above to create your first one.
              </p>
            </div>
          ) : (
            <ul className="mt-4 grid gap-4 md:grid-cols-2">
              {experiences.map((experience, index) => {
                const isRenaming =
                  updateExperience.isPending && updateExperience.variables?.id === experience.id;
                const isDuplicating =
                  duplicateExperience.isPending && duplicateExperience.variables === experience.id;
                const isDeleting =
                  deleteExperience.isPending && deleteExperience.variables === experience.id;
                const isStarting =
                  createSession.isPending && createSession.variables === experience.id;

                return (
                  <li key={experience.id}>
                    <article
                      aria-labelledby={`experience-title-${experience.id}`}
                      className={`flex h-full flex-col rounded-card border border-t-4 border-line bg-surface p-5 shadow-soft ${cardAccents[index % cardAccents.length]}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <h3
                          id={`experience-title-${experience.id}`}
                          className="font-display text-xl font-bold"
                        >
                          {experience.title}
                        </h3>
                        {experience.published_revision > 0 ? (
                          <span className="shrink-0 rounded-pill bg-green-soft px-3 py-1 text-xs font-bold text-green-ink">
                            Published v{experience.published_revision}
                          </span>
                        ) : (
                          <span className="shrink-0 rounded-pill bg-neutral-soft px-3 py-1 text-xs font-bold text-neutral-ink">
                            Draft
                          </span>
                        )}
                      </div>
                      {experience.description ? (
                        <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                          {experience.description}
                        </p>
                      ) : null}
                      <p className="mt-3 text-xs font-semibold text-ink-muted">
                        Draft v{experience.draft_version} · Updated{' '}
                        {formatDate(experience.updated_at)}
                      </p>

                      {editingId === experience.id ? (
                        <form
                          onSubmit={(event) => void handleRename(event, experience)}
                          className="mt-4 space-y-2"
                          aria-label={`Rename ${experience.title}`}
                        >
                          <label
                            htmlFor={`rename-${experience.id}`}
                            className="block text-sm font-bold"
                          >
                            New title
                          </label>
                          <input
                            id={`rename-${experience.id}`}
                            name="title"
                            type="text"
                            required
                            maxLength={120}
                            value={editTitle}
                            onChange={(event) => setEditTitle(event.target.value)}
                            className={inputClass}
                          />
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="submit"
                              disabled={isRenaming}
                              className="inline-flex min-h-10 items-center justify-center rounded-pill bg-primary px-4 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {isRenaming ? 'Saving…' : 'Save name'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className={secondaryButtonClass}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="mt-5 flex flex-wrap gap-2">
                          {experience.published_revision > 0 ? (
                            <button
                              type="button"
                              onClick={() => void handleStartSession(experience)}
                              disabled={isStarting}
                              className="inline-flex min-h-10 items-center justify-center rounded-pill border border-green bg-green-soft px-4 text-sm font-bold text-green-ink transition-colors duration-150 hover:border-green-ink disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {isStarting ? 'Starting…' : 'Start session'}
                            </button>
                          ) : null}
                          <Link
                            to={`/experiences/${experience.id}/editor`}
                            className="inline-flex min-h-10 items-center justify-center rounded-pill bg-primary px-4 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
                          >
                            Edit
                          </Link>
                          <Link
                            to={`/experiences/${experience.id}/preview`}
                            className={secondaryButtonClass}
                          >
                            Preview
                          </Link>
                          <button
                            type="button"
                            onClick={() => startRename(experience)}
                            className={secondaryButtonClass}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDuplicate(experience)}
                            disabled={isDuplicating}
                            className={secondaryButtonClass}
                          >
                            {isDuplicating ? 'Duplicating…' : 'Duplicate'}
                          </button>
                          {confirmingDeleteId === experience.id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleDelete(experience)}
                                disabled={isDeleting}
                                className="inline-flex min-h-10 items-center justify-center rounded-pill bg-primary-strong px-4 text-sm font-bold text-white transition-colors duration-150 hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {isDeleting ? 'Deleting…' : 'Confirm delete'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmingDeleteId(null)}
                                className={secondaryButtonClass}
                              >
                                Keep it
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmingDeleteId(experience.id);
                                setEditingId(null);
                              }}
                              className={secondaryButtonClass}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      )}
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="recent-sessions-heading" className="mt-12">
          <div className="max-w-2xl">
            <h2 id="recent-sessions-heading" className="font-display text-2xl font-bold">
              Recent sessions
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Every session you have launched, newest first. Ended sessions stay here even if their
              experience was later deleted.
            </p>
          </div>

          {sessionsQuery.isPending ? (
            <p role="status" className="mt-4 text-ink-muted">
              Loading sessions…
            </p>
          ) : sessionsQuery.isError ? (
            <div
              role="alert"
              className="mt-4 rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
            >
              <p>{errorMessage(sessionsQuery.error, 'Could not load your sessions.')}</p>
              <button
                type="button"
                onClick={() => void sessionsQuery.refetch()}
                className="mt-3 inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-surface px-4 text-sm font-bold text-ink hover:border-primary"
              >
                Try again
              </button>
            </div>
          ) : (sessionsQuery.data ?? []).length === 0 ? (
            <div className="mt-4 rounded-card border border-dashed border-line bg-surface p-8 text-center">
              <p className="font-display text-lg font-bold">No sessions yet</p>
              <p className="mt-1 text-sm text-ink-muted">
                Publish an experience and choose Start session to launch your first one.
              </p>
            </div>
          ) : (
            <ul aria-label="Recent sessions" className="mt-4 grid gap-4 md:grid-cols-2">
              {(sessionsQuery.data ?? []).map((session) => {
                const created = formatSessionTime(session.created_at);
                const ended = formatSessionTime(session.ended_at);
                return (
                  <li key={session.id}>
                    <article
                      aria-labelledby={`session-title-${session.id}`}
                      className="flex h-full flex-col rounded-card border border-t-4 border-line border-t-sky bg-surface p-5 shadow-soft"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h3
                          id={`session-title-${session.id}`}
                          className="min-w-0 break-words font-display text-lg font-bold"
                        >
                          {session.experience_title}
                        </h3>
                        <SessionStatusBadge status={session.status} />
                      </div>
                      <p className="mt-2 text-sm font-semibold text-ink-muted">
                        Join code{' '}
                        <span className="font-display font-bold tracking-[0.12em] text-ink">
                          {session.join_code}
                        </span>
                        {' · '}Published rev {session.published_revision}
                      </p>
                      <p className="mt-1 text-xs font-semibold text-ink-muted">
                        {created ? `Created ${created}` : null}
                        {ended ? ` · Ended ${ended}` : null}
                      </p>
                      <div className="mt-4 flex flex-wrap gap-2">
                        <Link
                          to={`/sessions/${encodeURIComponent(session.id)}/control`}
                          className="inline-flex min-h-10 items-center justify-center rounded-pill bg-primary px-4 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
                        >
                          {session.status === 'ended' ? 'View session' : 'Open control room'}
                        </Link>
                        <Link
                          to={`/sessions/${encodeURIComponent(session.id)}/present`}
                          className={secondaryButtonClass}
                        >
                          Present
                        </Link>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
