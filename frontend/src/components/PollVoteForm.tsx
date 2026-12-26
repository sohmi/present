import { useState, type FormEvent } from 'react';
import { nanoid } from 'nanoid';

import { ApiError, type SubmitResponseInput, type SubmitResponseResult } from '../lib/api';
import { isVoteRetryable, voteErrorMessage } from '../lib/sessionUi';

const OPTION_TILE_COLORS = ['#FFD23F', '#35D0FF', '#FF5C8A', '#8CF26B'] as const;

interface PollVoteFormProps {
  blockId: string;
  options: string[];
  submit: (input: SubmitResponseInput) => Promise<SubmitResponseResult>;
  onAccepted: (result: SubmitResponseResult) => void;
  onAlreadySubmitted: (existingAnswer: string | null) => void;
  onStateError: () => void;
}

/**
 * Mobile voting form for an open, live poll. A failed submission that may have
 * reached the server (network drop / 5xx) is retried with the same idempotency
 * key so the backend can replay the stored vote instead of creating another.
 */
export function PollVoteForm({
  blockId,
  options,
  submit,
  onAccepted,
  onAlreadySubmitted,
  onStateError,
}: PollVoteFormProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<{ answer: string; key: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || pending) {
      return;
    }
    const answer = selected;
    const key = attempt && attempt.answer === answer ? attempt.key : nanoid();
    setAttempt({ answer, key });
    setPending(true);
    setError(null);
    setRetryable(false);
    try {
      const result = await submit({ block_id: blockId, answer, idempotency_key: key });
      setAttempt(null);
      onAccepted(result);
    } catch (caught) {
      if (caught instanceof ApiError) {
        if (caught.code === 'already_submitted') {
          const existingAnswer =
            typeof caught.details.existing_answer === 'string'
              ? caught.details.existing_answer
              : null;
          setAttempt(null);
          setError(null);
          onAlreadySubmitted(existingAnswer);
          return;
        }
        if (isVoteRetryable(caught)) {
          // Keep the attempt so Try again reuses the same idempotency key.
          setError(voteErrorMessage(caught));
          setRetryable(true);
          return;
        }
        setAttempt(null);
        setError(voteErrorMessage(caught));
        setRetryable(false);
        if (caught.code !== 'invalid_answer' && caught.code !== 'validation_error') {
          onStateError();
        }
        return;
      }
      // Network failure: the vote may have committed, so reuse the key on retry.
      setError(voteErrorMessage(caught));
      setRetryable(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      aria-label="Vote in this poll"
      onSubmit={(event) => void handleSubmit(event)}
      className="mt-5 space-y-4 sm:mt-6"
    >
      <fieldset disabled={pending}>
        <legend className="text-sm font-bold uppercase tracking-[0.14em] text-white/80">
          Choose one answer
        </legend>
        <div className="mt-3 space-y-3">
          {options.map((option, index) => {
            const checked = selected === option;
            const tileColor =
              OPTION_TILE_COLORS[index % OPTION_TILE_COLORS.length] ?? OPTION_TILE_COLORS[0];
            return (
              <label
                key={`${index}-${option}`}
                style={{ backgroundColor: tileColor }}
                className={`flex min-h-24 cursor-pointer items-center gap-3 rounded-card border-2 px-5 py-4 text-xl font-bold text-[#15102B] shadow-soft motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out motion-safe:active:translate-y-0.5 motion-safe:active:scale-[0.97] motion-reduce:transition-none active:brightness-95 sm:min-h-28 sm:text-2xl ${
                  checked ? 'border-[#15102B] ring-4 ring-white/80' : 'border-transparent'
                }`}
              >
                <input
                  type="radio"
                  name={`poll-${blockId}`}
                  value={option}
                  checked={checked}
                  onChange={() => {
                    setSelected(option);
                    setError(null);
                    setRetryable(false);
                  }}
                  className="h-5 w-5 shrink-0 accent-[#15102B] sm:h-6 sm:w-6"
                />
                <span
                  aria-hidden="true"
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-pill bg-black/10 text-base font-extrabold text-[#15102B] sm:h-11 sm:w-11 sm:text-lg"
                >
                  {String.fromCharCode(65 + index)}
                </span>
                <span className="min-w-0 break-words">{option}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {error ? (
        <p
          role="alert"
          className="rounded-card border-2 border-primary bg-primary-soft px-4 py-3 text-base font-semibold text-primary-strong"
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={!selected || pending}
        className="inline-flex min-h-14 w-full items-center justify-center rounded-pill bg-primary px-6 text-lg font-bold text-ink shadow-card transition-colors duration-150 hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-16 sm:text-xl"
      >
        {pending ? 'Submitting…' : retryable ? 'Try again' : 'Submit vote'}
      </button>
    </form>
  );
}
