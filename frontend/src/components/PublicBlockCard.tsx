import type { ReactNode } from 'react';

import type { PublicBlock, PublicSessionState } from '../lib/api';
import { PollBars } from './PollBars';

type PublicBlockCardProps = {
  block: PublicBlock;
  state: Pick<PublicSessionState, 'current_block_id' | 'distribution' | 'submission_count'>;
  variant?: 'phone' | 'present';
  /** Interactive voting form (phone only); replaces the read-only options list. */
  voteForm?: ReactNode;
  /** Vote acknowledgement or paused notice shown above the poll body. */
  voteStatus?: ReactNode;
};

const surfaceClass = {
  welcome: 'border-t-primary',
  content: 'border-t-sky',
  poll: 'border-t-green',
} as const;

const eyebrowClass = {
  welcome: 'text-primary-strong',
  content: 'text-sky-ink',
  poll: 'text-green-ink',
} as const;

const eyebrowLabel = {
  welcome: 'Welcome',
  content: 'Content',
  poll: 'Poll',
} as const;

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Renders the public projection's current block for Present and participant
 * screens. A pending poll carries only its question, so no options are rendered
 * and the screen shows "Waiting for the poll to open".
 */
export function PublicBlockCard({
  block,
  state,
  variant = 'phone',
  voteForm,
  voteStatus,
}: PublicBlockCardProps) {
  const present = variant === 'present';
  const cardClass = present
    ? 'rounded-lg border border-t-4 border-line bg-surface p-8 shadow-card sm:p-12'
    : 'rounded-card border border-t-4 border-line bg-surface p-5 shadow-soft';
  const headingClass = present
    ? 'mt-3 break-words font-display text-4xl font-extrabold leading-tight sm:text-6xl'
    : 'mt-2 break-words font-display text-2xl font-extrabold leading-tight';
  const bodyClass = present
    ? 'mt-4 whitespace-pre-line text-xl leading-relaxed text-ink-muted sm:text-2xl'
    : 'mt-2.5 whitespace-pre-line text-base leading-relaxed text-ink-muted';
  const eyebrowText = present
    ? 'text-sm font-bold uppercase tracking-[0.2em]'
    : 'text-xs font-bold uppercase tracking-[0.16em]';

  if (block.type === 'welcome') {
    return (
      <article
        data-block-type="welcome"
        data-block-state={block.state}
        className={`${cardClass} ${surfaceClass.welcome}`}
      >
        <p className={`${eyebrowText} ${eyebrowClass.welcome}`}>{eyebrowLabel.welcome}</p>
        <h2 className={headingClass}>{asText(block.config.title)}</h2>
        {asText(block.config.body) ? (
          <p className={bodyClass}>{asText(block.config.body)}</p>
        ) : null}
      </article>
    );
  }

  if (block.type === 'content') {
    const title = asText(block.config.title);
    const body = asText(block.config.body);
    const imageUrl =
      typeof block.config.image_url === 'string' && block.config.image_url
        ? block.config.image_url
        : null;
    return (
      <article
        data-block-type="content"
        data-block-state={block.state}
        className={`${cardClass} ${surfaceClass.content}`}
      >
        <p className={`${eyebrowText} ${eyebrowClass.content}`}>{eyebrowLabel.content}</p>
        {title ? <h2 className={headingClass}>{title}</h2> : null}
        {body ? <p className={bodyClass}>{body}</p> : null}
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={title || 'Content image'}
            className={
              present
                ? 'mt-6 max-h-[28rem] w-full rounded-card border border-line object-contain'
                : 'mt-4 max-h-72 w-full rounded-card border border-line object-cover'
            }
            loading="lazy"
          />
        ) : null}
        {!title && !body && !imageUrl ? (
          <p className={`${bodyClass} italic`}>This content block is empty.</p>
        ) : null}
      </article>
    );
  }

  const question = asText(block.config.question);
  const options = Array.isArray(block.config.options)
    ? block.config.options.filter((option): option is string => typeof option === 'string')
    : [];
  const pending = block.state === 'pending';
  const revealed = block.state === 'revealed';
  const distribution =
    !pending && state.distribution !== null && state.current_block_id === block.id
      ? state.distribution
      : null;
  const submissionCount =
    !pending && typeof state.submission_count === 'number' ? state.submission_count : null;
  const stateLabel =
    block.state === 'open'
      ? 'Voting is open'
      : block.state === 'closed'
        ? 'Voting is closed'
        : block.state === 'revealed'
          ? 'Results are in'
          : null;

  return (
    <article
      data-block-type="poll"
      data-block-state={block.state}
      className={`${cardClass} ${surfaceClass.poll}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={`${eyebrowText} ${eyebrowClass.poll}`}>{eyebrowLabel.poll}</p>
        {stateLabel ? (
          <span className="rounded-pill bg-green-soft px-3 py-1 text-xs font-bold text-green-ink">
            {stateLabel}
          </span>
        ) : null}
      </div>
      <h2 className={headingClass}>{question}</h2>

      {pending ? (
        <div
          role="status"
          data-testid="poll-waiting"
          className={
            present
              ? 'mt-7 rounded-card border border-sunflower bg-sunflower-soft px-6 py-8 text-center'
              : 'mt-5 rounded-card border border-sunflower bg-sunflower-soft px-4 py-5 text-center'
          }
        >
          <p
            className={
              present
                ? 'font-display text-3xl font-extrabold text-sunflower-ink'
                : 'font-display text-xl font-bold text-sunflower-ink'
            }
          >
            Waiting for the poll to open
          </p>
          <p
            className={
              present ? 'mt-2 text-lg text-sunflower-ink' : 'mt-1.5 text-sm text-sunflower-ink'
            }
          >
            Options will appear here when the host opens the poll.
          </p>
        </div>
      ) : (
        <>
          {voteStatus}

          {!present && voteForm ? (
            voteForm
          ) : (
            <ol
              aria-label="Poll options"
              className={present ? 'mt-7 space-y-4' : 'mt-5 space-y-2.5'}
            >
              {options.map((option, index) => (
                <li
                  key={`${index}-${option}`}
                  className={
                    present
                      ? 'flex min-h-16 items-center gap-4 rounded-card border border-line bg-cream px-5 py-4 text-xl font-semibold sm:text-2xl'
                      : 'flex min-h-12 items-center gap-3 rounded-card border border-line bg-cream px-4 py-3 text-base font-semibold'
                  }
                >
                  <span
                    aria-hidden="true"
                    className={
                      present
                        ? 'grid h-11 w-11 shrink-0 place-items-center rounded-pill bg-green-soft text-lg font-bold text-green-ink'
                        : 'grid h-8 w-8 shrink-0 place-items-center rounded-pill bg-green-soft text-sm font-bold text-green-ink'
                    }
                  >
                    {String.fromCharCode(65 + index)}
                  </span>
                  <span className="min-w-0 break-words">{option}</span>
                </li>
              ))}
            </ol>
          )}

          {submissionCount !== null ? (
            <p
              data-testid="submission-count"
              className={
                present
                  ? 'mt-6 font-display text-2xl font-bold text-green-ink'
                  : 'mt-4 font-display text-base font-bold text-green-ink'
              }
            >
              {submissionCount} {submissionCount === 1 ? 'vote' : 'votes'} in
            </p>
          ) : null}

          {distribution ? (
            <section
              aria-label="Poll results"
              data-testid="poll-results"
              className="mt-6 rounded-card border border-line bg-cream p-5 sm:p-6"
            >
              <h3
                className={
                  present
                    ? 'font-display text-2xl font-extrabold'
                    : 'font-display text-lg font-bold'
                }
              >
                {revealed ? 'Results' : 'Live results'}
              </h3>
              <div className="mt-4">
                <PollBars
                  options={options}
                  counts={distribution.counts}
                  total={distribution.total}
                  size={present ? 'large' : 'compact'}
                  ariaLabel={revealed ? 'Revealed results' : 'Live results'}
                />
              </div>
            </section>
          ) : null}
        </>
      )}
    </article>
  );
}
