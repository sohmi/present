import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import { BlockRenderer } from '../../components/BlockRenderer';
import { Brand } from '../../components/Brand';
import { ApiError } from '../../lib/api';
import { useExperience } from '../../lib/experiences';

const secondaryButtonClass =
  'inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-cream px-4 text-sm font-bold text-ink transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-50';

type PreviewSource = 'draft' | 'published';

function formatPublishedAt(iso: string | null): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function PreviewShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-shell items-center justify-between gap-3 px-5 py-4 sm:px-8">
          <Brand />
          <Link to="/dashboard" className={secondaryButtonClass}>
            Back to dashboard
          </Link>
        </div>
      </header>
      {children}
    </div>
  );
}

export function Preview() {
  const { id } = useParams<{ id: string }>();
  const experienceQuery = useExperience(id);
  const [source, setSource] = useState<PreviewSource>('draft');

  if (experienceQuery.isPending) {
    return (
      <PreviewShell>
        <main className="mx-auto w-full max-w-shell px-5 py-10 sm:px-8">
          <p role="status" className="text-ink-muted">
            Loading preview…
          </p>
        </main>
      </PreviewShell>
    );
  }

  if (experienceQuery.isError) {
    return (
      <PreviewShell>
        <main className="mx-auto w-full max-w-shell px-5 py-10 sm:px-8">
          <div
            role="alert"
            className="rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
          >
            <p>
              {experienceQuery.error instanceof ApiError
                ? experienceQuery.error.message
                : 'Could not load this experience.'}
            </p>
            <button
              type="button"
              onClick={() => void experienceQuery.refetch()}
              className="mt-3 inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-surface px-4 text-sm font-bold text-ink hover:border-primary"
            >
              Try again
            </button>
          </div>
        </main>
      </PreviewShell>
    );
  }

  const experience = experienceQuery.data;
  const snapshot = experience.published_snapshot;
  const viewingPublished = source === 'published' && snapshot !== null;
  const title = viewingPublished ? snapshot.title : experience.title;
  const description = viewingPublished ? snapshot.description : experience.description;
  const blocks = viewingPublished
    ? [...snapshot.blocks].sort((a, b) => a.position - b.position)
    : experience.blocks;
  const publishedAt = formatPublishedAt(experience.published_at);

  return (
    <PreviewShell>
      <main className="mx-auto w-full max-w-shell px-5 pb-16 pt-7 sm:px-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
              Experience preview
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-bold">
              {experience.published_revision > 0 ? (
                <span className="rounded-pill bg-green-soft px-3 py-1 text-green-ink">
                  Published revision {experience.published_revision}
                </span>
              ) : (
                <span className="rounded-pill bg-neutral-soft px-3 py-1 text-neutral-ink">
                  Not published yet
                </span>
              )}
              <span className="rounded-pill bg-neutral-soft px-3 py-1 text-neutral-ink">
                Draft v{experience.draft_version}
              </span>
            </div>
          </div>
          <Link to={`/experiences/${experience.id}/editor`} className={secondaryButtonClass}>
            Back to editor
          </Link>
        </div>

        <section
          aria-labelledby="preview-source-heading"
          className="mt-6 rounded-card border border-line bg-surface p-5 shadow-soft"
        >
          <h2 id="preview-source-heading" className="font-display text-lg font-bold">
            What are you previewing?
          </h2>
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Preview source">
            <button
              type="button"
              aria-pressed={!viewingPublished}
              onClick={() => setSource('draft')}
              className={
                !viewingPublished
                  ? 'inline-flex min-h-10 items-center justify-center rounded-pill bg-primary px-4 text-sm font-bold text-ink shadow-soft'
                  : secondaryButtonClass
              }
            >
              Draft
            </button>
            <button
              type="button"
              aria-pressed={viewingPublished}
              onClick={() => setSource('published')}
              disabled={snapshot === null}
              title={
                snapshot === null ? 'Publish the experience from the editor first.' : undefined
              }
              className={
                viewingPublished
                  ? 'inline-flex min-h-10 items-center justify-center rounded-pill bg-primary px-4 text-sm font-bold text-ink shadow-soft'
                  : secondaryButtonClass
              }
            >
              Published snapshot
            </button>
          </div>
          <p className="mt-3 text-sm text-ink-muted">
            {viewingPublished
              ? `Viewing the published snapshot from revision ${experience.published_revision}${
                  publishedAt ? ` (${publishedAt})` : ''
                }. Later draft edits do not change it.`
              : snapshot === null
                ? 'No published snapshot yet. Publish from the editor to preview what participants will see.'
                : 'Viewing the latest draft, including edits made after publishing. Switch to Published snapshot to see the frozen version.'}
          </p>
        </section>

        <section
          aria-labelledby="preview-content-heading"
          className="mt-8"
          data-preview-source={viewingPublished ? 'published' : 'draft'}
        >
          <div className="max-w-3xl rounded-lg border border-line bg-surface p-6 shadow-card sm:p-8">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
              {viewingPublished
                ? `Published snapshot · revision ${experience.published_revision}`
                : 'Draft preview'}
            </p>
            <h1
              id="preview-content-heading"
              className="mt-2 break-words font-display text-3xl font-extrabold sm:text-4xl"
            >
              {title}
            </h1>
            {description ? (
              <p className="mt-3 whitespace-pre-line text-lg leading-relaxed text-ink-muted">
                {description}
              </p>
            ) : null}
          </div>

          {blocks.length === 0 ? (
            <div className="mt-5 max-w-3xl rounded-card border border-dashed border-line bg-surface p-8 text-center">
              <p className="font-display text-lg font-bold">
                {viewingPublished ? 'This snapshot has no blocks' : 'No blocks in this draft yet'}
              </p>
              <p className="mt-1 text-sm text-ink-muted">
                {viewingPublished
                  ? 'Publish a draft with at least one block to update the snapshot.'
                  : 'Open the editor to add welcome, content, or poll blocks.'}
              </p>
              <Link
                to={`/experiences/${experience.id}/editor`}
                className="mt-4 inline-flex min-h-10 items-center justify-center rounded-pill bg-primary px-5 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
              >
                Open editor
              </Link>
            </div>
          ) : (
            <div className="mt-5 max-w-3xl space-y-5">
              {blocks.map((block) => (
                <div key={block.id} data-block-id={block.id}>
                  <BlockRenderer block={block} />
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </PreviewShell>
  );
}
