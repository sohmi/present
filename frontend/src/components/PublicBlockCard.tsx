import { useEffect, useState, type ReactNode } from 'react';

import type { PublicBlock, PublicSessionState } from '../lib/api';
import { blockAccentClass, blockEyebrowClass, blockLabel, blockStageClass } from '../lib/blockUi';
import {
  findPollWinners,
  REVEAL_COUNTDOWN_SECONDS,
  REVEAL_COUNTDOWN_STEP_MS,
} from '../lib/pollReveal';
import { usePrefersReducedMotion } from '../lib/usePrefersReducedMotion';
import { Confetti } from './Confetti';
import { PollBars } from './PollBars';

type PublicBlockCardProps = {
  block: PublicBlock;
  state: Pick<PublicSessionState, 'current_block_id' | 'distribution' | 'submission_count'>;
  variant?: 'phone' | 'present';
  /** Interactive voting form (phone only); replaces the read-only options list. */
  voteForm?: ReactNode;
  /** Vote acknowledgement or paused notice shown above the poll body. */
  voteStatus?: ReactNode;
  /** Token that changes when this poll is revealed live while the screen is open. */
  revealSignal?: number | null;
};

interface PollStageProps {
  block: PublicBlock;
  state: Pick<PublicSessionState, 'current_block_id' | 'distribution' | 'submission_count'>;
  present: boolean;
  revealSignal: number | null;
  reducedMotion: boolean;
  voteForm?: ReactNode;
  voteStatus?: ReactNode;
  stageClass: string;
  contentClass: string;
  headingClass: string;
  eyebrowClass: string;
  blobs: ReactNode;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function ContentImage({ src, alt, present }: { src: string; alt: string; present: boolean }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (failedSrc === src) {
    return null;
  }

  return (
    <div
      className={`flex min-h-0 w-full flex-1 items-center justify-center ${
        present ? 'mt-6' : 'mt-5'
      }`}
    >
      <img
        src={src}
        alt={alt}
        data-testid="content-image"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailedSrc(src)}
        className={
          present
            ? 'max-h-full max-w-full rounded-lg2 border-4 border-surface object-contain shadow-card'
            : 'max-h-full max-w-full rounded-card border-2 border-surface object-contain shadow-soft'
        }
      />
    </div>
  );
}

/**
 * Full-screen stage for the public projection's current block. Present and
 * Participant share it so block content, colour, typography and transitions stay
 * consistent; Participant adds voting slots while Present remains read-only.
 * A pending poll carries only its question, so no options are rendered and the
 * screen shows "Waiting for the poll to open".
 */
export function PublicBlockCard({
  block,
  state,
  variant = 'phone',
  voteForm,
  voteStatus,
  revealSignal = null,
}: PublicBlockCardProps) {
  const present = variant === 'present';
  const reducedMotion = usePrefersReducedMotion();
  const stageClass = `block-enter relative isolate flex min-h-0 w-full flex-1 flex-col overflow-hidden ${blockStageClass[block.type]} ${
    present
      ? 'justify-center px-6 py-10 sm:px-12 sm:py-12 lg:px-20'
      : 'justify-center px-5 py-8 sm:px-8 sm:py-10'
  }`;
  const contentClass = `relative z-10 mx-auto flex w-full flex-col ${present ? 'max-w-6xl' : 'max-w-2xl'}`;
  const headingClass = present
    ? 'mt-4 break-words text-balance font-display text-5xl font-extrabold leading-[0.98] sm:text-7xl lg:text-8xl'
    : 'mt-3 break-words text-balance font-display text-4xl font-extrabold leading-[1.05] sm:text-5xl';
  const bodyClass = present
    ? 'mt-6 max-w-5xl whitespace-pre-line text-2xl leading-relaxed text-white/80 sm:text-3xl'
    : 'mt-4 whitespace-pre-line text-lg leading-relaxed text-white/80 sm:text-xl';
  const eyebrowClass = present
    ? `text-base font-extrabold uppercase tracking-[0.28em] sm:text-lg ${blockEyebrowClass[block.type]}`
    : `text-sm font-extrabold uppercase tracking-[0.2em] ${blockEyebrowClass[block.type]}`;

  const blobs = (
    <>
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full opacity-10 blur-2xl sm:h-96 sm:w-96 ${blockAccentClass[block.type]}`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-28 -left-20 h-56 w-56 rounded-full opacity-10 blur-2xl sm:h-80 sm:w-80 ${blockAccentClass[block.type]}`}
      />
    </>
  );

  if (block.type === 'welcome') {
    return (
      <article data-block-type="welcome" data-block-state={block.state} className={stageClass}>
        {blobs}
        <div className={contentClass}>
          <p className={eyebrowClass}>{blockLabel.welcome}</p>
          <h2 className={headingClass}>{asText(block.config.title)}</h2>
          {asText(block.config.body) ? (
            <p className={bodyClass}>{asText(block.config.body)}</p>
          ) : null}
        </div>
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
      <article data-block-type="content" data-block-state={block.state} className={stageClass}>
        {blobs}
        <div className={`${contentClass} ${imageUrl ? 'h-full min-h-0' : ''}`}>
          <p className={`shrink-0 ${eyebrowClass}`}>{blockLabel.content}</p>
          {title ? <h2 className={`shrink-0 ${headingClass}`}>{title}</h2> : null}
          {body ? <p className={`shrink-0 ${bodyClass}`}>{body}</p> : null}
          {imageUrl ? (
            <ContentImage
              key={imageUrl}
              src={imageUrl}
              alt={title || 'Content image'}
              present={present}
            />
          ) : null}
          {!title && !body && !imageUrl ? (
            <p className={`${bodyClass} italic`}>This content block is empty.</p>
          ) : null}
        </div>
      </article>
    );
  }

  return (
    <PollStage
      key={revealSignal ?? 'static'}
      block={block}
      state={state}
      present={present}
      revealSignal={revealSignal}
      reducedMotion={reducedMotion}
      voteForm={voteForm}
      voteStatus={voteStatus}
      stageClass={stageClass}
      contentClass={contentClass}
      headingClass={headingClass}
      eyebrowClass={eyebrowClass}
      blobs={blobs}
    />
  );
}

/**
 * Poll-specific stage. It is remounted with a key derived from the reveal
 * signal token, so a new live reveal starts cleanly in its countdown phase
 * without flashing final results first. Initial loads, refreshes, reconnects
 * and revisits have no token and render final results immediately.
 */
function PollStage({
  block,
  state,
  present,
  revealSignal,
  reducedMotion,
  voteForm,
  voteStatus,
  stageClass,
  contentClass,
  headingClass,
  eyebrowClass,
  blobs,
}: PollStageProps) {
  const [countdownStep, setCountdownStep] = useState<number | null>(() =>
    block.state === 'revealed' && revealSignal !== null && !reducedMotion
      ? REVEAL_COUNTDOWN_SECONDS
      : null,
  );
  const [celebrating, setCelebrating] = useState(false);

  useEffect(() => {
    if (countdownStep === null || reducedMotion) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (countdownStep > 1) {
        setCountdownStep(countdownStep - 1);
      } else {
        setCountdownStep(null);
        setCelebrating(true);
      }
    }, REVEAL_COUNTDOWN_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [countdownStep, reducedMotion]);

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
  const counting = revealed && countdownStep !== null && !reducedMotion;
  const showResults = distribution !== null && !counting;
  const winners =
    revealed && distribution !== null
      ? findPollWinners(options, distribution.counts, distribution.total)
      : [];
  const revealRace = revealed && celebrating && !reducedMotion;
  const showConfetti = revealRace && showResults && winners.length > 0;
  const tied = revealed && winners.length > 1;
  const emptyPoll = revealed && distribution !== null && distribution.total <= 0;
  const compactPresentOptions = present && Boolean(distribution) && !counting;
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
    <article data-block-type="poll" data-block-state={block.state} className={stageClass}>
      {blobs}
      <div className={contentClass}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className={eyebrowClass}>{blockLabel.poll}</p>
          {stateLabel ? (
            <span
              className={`rounded-pill border border-green bg-surface font-extrabold text-green-ink shadow-soft ${
                present ? 'px-4 py-1.5 text-sm sm:text-base' : 'px-3 py-1 text-xs sm:text-sm'
              }`}
            >
              {stateLabel}
            </span>
          ) : null}
        </div>
        <h2 className={headingClass}>{question}</h2>

        {pending ? (
          <div
            role="status"
            data-testid="poll-waiting"
            className={`rounded-lg2 border-2 border-sunflower bg-surface text-center shadow-soft ${
              present ? 'mt-8 px-6 py-10 sm:px-10 sm:py-12' : 'mt-6 px-5 py-7'
            }`}
          >
            <p
              className={
                present
                  ? 'font-display text-3xl font-extrabold text-sunflower-ink sm:text-4xl'
                  : 'font-display text-2xl font-extrabold text-sunflower-ink'
              }
            >
              Waiting for the poll to open
            </p>
            <p
              className={
                present
                  ? 'mt-3 text-lg text-sunflower-ink sm:text-xl'
                  : 'mt-2 text-base text-sunflower-ink'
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
                className={
                  present
                    ? compactPresentOptions
                      ? 'mt-6 flex flex-wrap gap-3'
                      : 'mt-8 space-y-4'
                    : 'mt-5 space-y-3'
                }
              >
                {options.map((option, index) => (
                  <li
                    key={`${index}-${option}`}
                    className={
                      present
                        ? compactPresentOptions
                          ? 'flex items-center gap-2.5 rounded-pill border border-green bg-surface px-4 py-2 text-sm font-bold text-green-ink shadow-soft sm:text-base'
                          : 'flex min-h-20 items-center gap-4 rounded-lg2 border-2 border-line bg-surface px-6 py-5 text-2xl font-bold text-ink shadow-soft sm:text-3xl'
                        : 'flex min-h-14 items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-lg font-semibold text-ink shadow-soft'
                    }
                  >
                    <span
                      aria-hidden="true"
                      className={
                        present
                          ? compactPresentOptions
                            ? 'grid h-6 w-6 shrink-0 place-items-center rounded-pill bg-green-soft text-xs font-extrabold text-green-ink'
                            : 'grid h-12 w-12 shrink-0 place-items-center rounded-pill bg-green-soft text-xl font-extrabold text-green-ink'
                          : 'grid h-9 w-9 shrink-0 place-items-center rounded-pill bg-green-soft text-base font-extrabold text-green-ink'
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
                    ? 'mt-6 font-display text-2xl font-bold text-[#8CF26B] sm:text-3xl'
                    : 'mt-5 font-display text-lg font-bold text-[#8CF26B]'
                }
              >
                {submissionCount} {submissionCount === 1 ? 'vote' : 'votes'} in
              </p>
            ) : null}

            {distribution && showResults ? (
              <section
                aria-label="Poll results"
                data-testid="poll-results"
                className={
                  present
                    ? 'mt-6 rounded-lg2 border-2 border-green bg-surface p-6 text-ink shadow-card sm:p-8'
                    : 'mt-5 rounded-card border-2 border-green bg-surface p-4 text-ink shadow-soft sm:p-5'
                }
              >
                <h3
                  className={
                    present
                      ? 'font-display text-2xl font-extrabold text-green-ink sm:text-3xl'
                      : 'font-display text-xl font-bold text-green-ink'
                  }
                >
                  {revealed ? 'Results' : 'Live results'}
                </h3>
                {emptyPoll ? (
                  <p
                    data-testid="poll-empty"
                    className={
                      present
                        ? 'mt-2 text-lg font-semibold text-ink-muted'
                        : 'mt-1 text-sm font-semibold text-ink-muted'
                    }
                  >
                    No votes were cast.
                  </p>
                ) : null}
                {tied ? (
                  <p
                    data-testid="poll-tie"
                    className={
                      present
                        ? 'mt-2 font-display text-xl font-bold text-sunflower-ink'
                        : 'mt-1 text-sm font-bold text-sunflower-ink'
                    }
                  >
                    It&apos;s a tie — the top options share the lead.
                  </p>
                ) : null}
                <div className={present ? 'mt-6' : 'mt-4'}>
                  <PollBars
                    options={options}
                    counts={distribution.counts}
                    total={distribution.total}
                    size={present ? 'large' : 'compact'}
                    ariaLabel={revealed ? 'Revealed results' : 'Live results'}
                    winners={revealed ? winners : []}
                    motion={
                      reducedMotion ? 'static' : !revealed ? 'grow' : revealRace ? 'race' : 'static'
                    }
                  />
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>
      {showConfetti ? <Confetti variant={present ? 'present' : 'phone'} /> : null}
      {counting ? (
        <div
          role="status"
          aria-live="assertive"
          data-testid="reveal-countdown"
          className="absolute inset-0 z-40 grid place-items-center bg-[#15102B]"
        >
          <div className="text-center">
            <p
              className={
                present
                  ? 'text-lg font-extrabold uppercase tracking-[0.28em] text-white/80 sm:text-2xl'
                  : 'text-sm font-extrabold uppercase tracking-[0.2em] text-white/80'
              }
            >
              Results in
            </p>
            <p
              key={countdownStep}
              data-testid="reveal-countdown-number"
              className={`reveal-count mt-2 font-display font-extrabold leading-none text-[#FFD23F] ${
                present ? 'text-[10rem] sm:text-[14rem]' : 'text-[8rem]'
              }`}
            >
              {countdownStep}
            </p>
          </div>
        </div>
      ) : null}
    </article>
  );
}
