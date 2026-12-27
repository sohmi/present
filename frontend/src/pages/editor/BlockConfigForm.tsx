import { useState, type FormEvent } from 'react';

import {
  BLOCK_LIMITS,
  BLOCK_META,
  formFromBlock,
  validateAndNormalizeBlock,
  type Block,
  type BlockConfig,
  type BlockFormDraft,
} from '../../lib/blocks';

interface BlockConfigFormProps {
  block: Block;
  disabled: boolean;
  saving: boolean;
  onSave: (config: BlockConfig) => Promise<boolean>;
}

const inputClass =
  'mt-1.5 min-h-11 w-full rounded-card border border-line bg-cream px-3 text-base text-ink outline-none transition-colors duration-150 focus:border-primary disabled:cursor-not-allowed disabled:opacity-60';

const secondaryButtonClass =
  'inline-flex min-h-9 items-center justify-center rounded-pill border border-line bg-surface px-3 text-xs font-bold text-ink transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-50';

export function BlockConfigForm({ block, disabled, saving, onSave }: BlockConfigFormProps) {
  const [draft, setDraft] = useState<BlockFormDraft>(() => formFromBlock(block));
  const [errors, setErrors] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const meta = BLOCK_META[block.type];

  const update = (changes: Partial<BlockFormDraft>) => {
    setDraft((current) => ({ ...current, ...changes }));
    setDirty(true);
    setErrors([]);
  };

  const setOptions = (options: string[]) => {
    update({ options });
  };

  const addOption = () => {
    const options = draft.options ?? [];
    if (options.length >= BLOCK_LIMITS.pollMaxOptions) {
      return;
    }
    setOptions([...options, '']);
  };

  const removeOption = (index: number) => {
    const options = draft.options ?? [];
    if (options.length <= BLOCK_LIMITS.pollMinOptions) {
      return;
    }
    setOptions(options.filter((_option, optionIndex) => optionIndex !== index));
  };

  const setEmoji = (index: number, value: string) => {
    const emojis = [...(draft.emojis ?? [])];
    emojis[index] = value;
    update({ emojis });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) {
      return;
    }
    setErrors([]);
    const result = validateAndNormalizeBlock(block.type, draft);
    if (!result.config) {
      setErrors(result.errors);
      return;
    }
    const saved = await onSave(result.config);
    if (saved) {
      setDirty(false);
    }
  };

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      noValidate
      aria-label={`Configure ${meta.label.toLowerCase()} block`}
      className="mt-4"
    >
      <p className="text-xs font-semibold text-ink-muted">
        {meta.label} block · position {block.position + 1}
      </p>

      {block.type === 'welcome' ? (
        <div className="mt-3 space-y-4">
          <div>
            <label htmlFor="block-title" className="block text-sm font-bold">
              Title
            </label>
            <input
              id="block-title"
              name="title"
              type="text"
              required
              maxLength={BLOCK_LIMITS.welcomeTitle}
              value={draft.title ?? ''}
              disabled={disabled}
              onChange={(event) => update({ title: event.target.value })}
              className={inputClass}
            />
            <p className="mt-1 text-right text-xs text-ink-muted">
              {(draft.title ?? '').length}/{BLOCK_LIMITS.welcomeTitle}
            </p>
          </div>
          <div>
            <label htmlFor="block-body" className="block text-sm font-bold">
              Body <span className="font-normal text-ink-muted">(optional)</span>
            </label>
            <textarea
              id="block-body"
              name="body"
              rows={4}
              maxLength={BLOCK_LIMITS.welcomeBody}
              value={draft.body ?? ''}
              disabled={disabled}
              onChange={(event) => update({ body: event.target.value })}
              className={inputClass}
            />
            <p className="mt-1 text-right text-xs text-ink-muted">
              {(draft.body ?? '').length}/{BLOCK_LIMITS.welcomeBody}
            </p>
          </div>
        </div>
      ) : null}

      {block.type === 'content' ? (
        <div className="mt-3 space-y-4">
          <div>
            <label htmlFor="block-title" className="block text-sm font-bold">
              Title <span className="font-normal text-ink-muted">(optional)</span>
            </label>
            <input
              id="block-title"
              name="title"
              type="text"
              maxLength={BLOCK_LIMITS.contentTitle}
              value={draft.title ?? ''}
              disabled={disabled}
              onChange={(event) => update({ title: event.target.value })}
              className={inputClass}
            />
            <p className="mt-1 text-right text-xs text-ink-muted">
              {(draft.title ?? '').length}/{BLOCK_LIMITS.contentTitle}
            </p>
          </div>
          <div>
            <label htmlFor="block-body" className="block text-sm font-bold">
              Body <span className="font-normal text-ink-muted">(optional)</span>
            </label>
            <textarea
              id="block-body"
              name="body"
              rows={5}
              maxLength={BLOCK_LIMITS.contentBody}
              value={draft.body ?? ''}
              disabled={disabled}
              onChange={(event) => update({ body: event.target.value })}
              className={inputClass}
            />
            <p className="mt-1 text-right text-xs text-ink-muted">
              {(draft.body ?? '').length}/{BLOCK_LIMITS.contentBody}
            </p>
          </div>
          <div>
            <label htmlFor="block-image-url" className="block text-sm font-bold">
              Image URL <span className="font-normal text-ink-muted">(optional)</span>
            </label>
            <input
              id="block-image-url"
              name="image_url"
              type="url"
              inputMode="url"
              maxLength={BLOCK_LIMITS.contentImageUrl}
              placeholder="https://example.com/photo.jpg"
              value={draft.image_url ?? ''}
              disabled={disabled}
              onChange={(event) => update({ image_url: event.target.value })}
              className={inputClass}
            />
            <p className="mt-1 text-xs text-ink-muted">
              Must start with http:// or https://. Leave blank for no image.
            </p>
          </div>
        </div>
      ) : null}

      {block.type === 'poll' ? (
        <div className="mt-3 space-y-4">
          <div>
            <label htmlFor="block-question" className="block text-sm font-bold">
              Question
            </label>
            <input
              id="block-question"
              name="question"
              type="text"
              required
              maxLength={BLOCK_LIMITS.pollQuestion}
              value={draft.question ?? ''}
              disabled={disabled}
              onChange={(event) => update({ question: event.target.value })}
              className={inputClass}
            />
            <p className="mt-1 text-right text-xs text-ink-muted">
              {(draft.question ?? '').length}/{BLOCK_LIMITS.pollQuestion}
            </p>
          </div>
          <fieldset>
            <legend className="text-sm font-bold">
              Options{' '}
              <span className="font-normal text-ink-muted">
                ({(draft.options ?? []).length}/{BLOCK_LIMITS.pollMaxOptions})
              </span>
            </legend>
            <p className="mt-1 text-xs text-ink-muted">
              Single-choice poll. Add {BLOCK_LIMITS.pollMinOptions}–{BLOCK_LIMITS.pollMaxOptions}{' '}
              unique options.
            </p>
            <ul className="mt-3 space-y-2">
              {(draft.options ?? []).map((option, index) => (
                <li key={index} className="flex items-center gap-2">
                  <label htmlFor={`block-option-${index}`} className="sr-only">
                    Option {index + 1}
                  </label>
                  <input
                    id={`block-option-${index}`}
                    name={`option-${index + 1}`}
                    type="text"
                    maxLength={BLOCK_LIMITS.pollOption}
                    value={option}
                    disabled={disabled}
                    onChange={(event) => {
                      const next = [...(draft.options ?? [])];
                      next[index] = event.target.value;
                      setOptions(next);
                    }}
                    className={inputClass}
                  />
                  <button
                    type="button"
                    onClick={() => removeOption(index)}
                    disabled={
                      disabled || (draft.options ?? []).length <= BLOCK_LIMITS.pollMinOptions
                    }
                    aria-label={`Remove option ${index + 1}`}
                    className={`${secondaryButtonClass} shrink-0`}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={addOption}
              disabled={disabled || (draft.options ?? []).length >= BLOCK_LIMITS.pollMaxOptions}
              className={`${secondaryButtonClass} mt-3`}
            >
              Add option
            </button>
          </fieldset>
        </div>
      ) : null}

      {block.type === 'emoji_battle' ? (
        <div className="mt-3 space-y-4">
          <div>
            <label htmlFor="block-title" className="block text-sm font-bold">
              Title <span className="font-normal text-ink-muted">(optional)</span>
            </label>
            <input
              id="block-title"
              name="title"
              type="text"
              maxLength={BLOCK_LIMITS.emojiBattleTitle}
              value={draft.title ?? ''}
              disabled={disabled}
              onChange={(event) => update({ title: event.target.value })}
              className={inputClass}
            />
            <p className="mt-1 text-right text-xs text-ink-muted">
              {(draft.title ?? '').length}/{BLOCK_LIMITS.emojiBattleTitle}
            </p>
          </div>
          <fieldset>
            <legend className="text-sm font-bold">Emojis</legend>
            <p className="mt-1 text-xs text-ink-muted">
              Two distinct emojis, up to {BLOCK_LIMITS.emojiBattleEmoji} characters each. Emoji 1 is
              Side A and Emoji 2 is Side B.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {[0, 1].map((index) => (
                <div key={index}>
                  <label htmlFor={`block-emoji-${index}`} className="block text-sm font-bold">
                    Emoji {index + 1}
                  </label>
                  <input
                    id={`block-emoji-${index}`}
                    name={`emoji-${index + 1}`}
                    type="text"
                    value={(draft.emojis ?? [])[index] ?? ''}
                    disabled={disabled}
                    onChange={(event) => setEmoji(index, event.target.value)}
                    className={inputClass}
                  />
                  <p className="mt-1 text-xs text-ink-muted">
                    Side {index === 0 ? 'A' : 'B'} · at most {BLOCK_LIMITS.emojiBattleEmoji}{' '}
                    characters
                  </p>
                </div>
              ))}
            </div>
          </fieldset>
        </div>
      ) : null}

      {errors.length > 0 ? (
        <div
          role="alert"
          className="mt-4 rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
        >
          <ul className="list-inside list-disc space-y-1">
            {errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={disabled}
          className="inline-flex min-h-11 items-center justify-center rounded-pill bg-primary px-5 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? 'Saving…' : 'Save changes'}
        </button>
        <p role="status" className="text-xs font-semibold text-ink-muted">
          {dirty ? 'Unsaved changes' : 'No unsaved changes'}
        </p>
      </div>
    </form>
  );
}
