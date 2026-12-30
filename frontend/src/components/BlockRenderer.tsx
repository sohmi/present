import { useState } from 'react';

import type { Block } from '../lib/blocks';

const blockSurface: Record<Block['type'], string> = {
  welcome: 'border-t-primary',
  content: 'border-t-sky',
  poll: 'border-t-green',
  emoji_battle: 'border-t-purple',
};

const blockTint: Record<Block['type'], string> = {
  welcome: 'text-primary-strong',
  content: 'text-sky-ink',
  poll: 'text-green-ink',
  emoji_battle: 'text-purple-ink',
};

interface BlockRendererProps {
  block: Block;
  /** Compact mode is used inside editor cards; preview keeps the roomy layout. */
  compact?: boolean;
}

function ContentImage({ src, alt, compact }: { src: string; alt: string; compact: boolean }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (failedSrc === src) {
    return (
      <p
        role="status"
        data-testid="content-image-error"
        className={
          compact
            ? 'mt-3 rounded-card border border-line bg-cream px-3 py-2 text-xs font-semibold text-primary-strong'
            : 'mt-5 rounded-card border border-line bg-cream px-4 py-3 text-sm font-semibold text-primary-strong'
        }
      >
        Couldn&apos;t load an image from this link
      </p>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      data-testid="content-image"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
      className={
        compact
          ? 'mx-auto mt-3 block h-auto max-h-36 w-auto max-w-full rounded-card border border-line bg-cream object-contain'
          : 'mx-auto mt-5 block h-auto max-h-80 w-auto max-w-full rounded-card border border-line bg-cream object-contain'
      }
    />
  );
}

/**
 * Shared block renderer used by the editor canvas preview and the full preview
 * page (and later by the host control room, Present screen and participant
 * phone). It always renders the persisted, server-validated block shape.
 */
export function BlockRenderer({ block, compact = false }: BlockRendererProps) {
  const cardClass = compact
    ? 'rounded-card border border-t-2 border-line bg-cream p-3.5'
    : 'rounded-lg border border-t-4 border-line bg-surface p-6 shadow-soft sm:p-8';
  const eyebrowClass = 'text-xs font-bold uppercase tracking-[0.16em]';
  const headingClass = compact
    ? 'mt-1 break-words font-display text-lg font-bold'
    : 'mt-2 break-words font-display text-2xl font-extrabold';
  const bodyClass = compact
    ? 'mt-1.5 whitespace-pre-line text-sm leading-relaxed text-ink-muted'
    : 'mt-3 whitespace-pre-line text-lg leading-relaxed text-ink-muted';

  if (block.type === 'welcome') {
    return (
      <article
        data-block-type="welcome"
        className={`${cardClass} ${compact ? 'border-t-primary' : blockSurface.welcome}`}
      >
        {compact ? null : <p className={`${eyebrowClass} ${blockTint.welcome}`}>Welcome</p>}
        {compact ? (
          <h2 className={headingClass}>{block.config.title}</h2>
        ) : (
          <h2 className="mt-2 break-words font-display text-3xl font-extrabold">
            {block.config.title}
          </h2>
        )}
        {block.config.body ? <p className={bodyClass}>{block.config.body}</p> : null}
      </article>
    );
  }

  if (block.type === 'content') {
    const { title, body, image_url } = block.config;
    const hasText = Boolean(title || body);
    return (
      <article
        data-block-type="content"
        className={`${cardClass} ${compact ? 'border-t-sky' : blockSurface.content}`}
      >
        {compact ? null : <p className={`${eyebrowClass} ${blockTint.content}`}>Content</p>}
        {title ? <h2 className={headingClass}>{title}</h2> : null}
        {body ? <p className={bodyClass}>{body}</p> : null}
        {image_url ? (
          <ContentImage
            key={image_url}
            src={image_url}
            alt={title || 'Content image'}
            compact={compact}
          />
        ) : null}
        {!hasText && !image_url ? (
          <p
            className={
              compact ? 'text-sm italic text-ink-muted' : 'mt-2 text-base italic text-ink-muted'
            }
          >
            This content block is empty. Add a title, body, or image URL in the editor.
          </p>
        ) : null}
      </article>
    );
  }

  if (block.type === 'emoji_battle') {
    const title = block.config.title.trim() || 'Emoji battle';
    const leftEmoji = block.config.emojis[0] ?? '';
    const rightEmoji = block.config.emojis[1] ?? '';
    const tileClass = compact
      ? 'flex min-h-20 flex-col items-center justify-center gap-1 rounded-card border border-line bg-surface px-3 py-3'
      : 'flex min-h-32 flex-col items-center justify-center gap-2 rounded-card border border-line bg-cream px-4 py-5';
    const emojiClass = compact ? 'text-3xl leading-none' : 'text-5xl leading-none';
    return (
      <article
        data-block-type="emoji_battle"
        className={`${cardClass} ${compact ? 'border-t-purple' : blockSurface.emoji_battle}`}
      >
        {compact ? null : (
          <p className={`${eyebrowClass} ${blockTint.emoji_battle}`}>Emoji battle</p>
        )}
        <h2 className={headingClass}>{title}</h2>
        <div
          className={
            compact
              ? 'mt-3 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2'
              : 'mt-5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3'
          }
        >
          <div className={tileClass}>
            <span aria-hidden="true" className={emojiClass}>
              {leftEmoji}
            </span>
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-purple-ink">
              Side A
            </span>
          </div>
          <span className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">vs</span>
          <div className={tileClass}>
            <span aria-hidden="true" className={emojiClass}>
              {rightEmoji}
            </span>
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-purple-ink">
              Side B
            </span>
          </div>
        </div>
        {compact ? null : (
          <p className="mt-4 text-xs font-semibold text-ink-muted">
            Tap battle · 3 s get ready · 20 s round · 1 s grace
          </p>
        )}
      </article>
    );
  }

  return (
    <article
      data-block-type="poll"
      className={`${cardClass} ${compact ? 'border-t-green' : blockSurface.poll}`}
    >
      {compact ? null : <p className={`${eyebrowClass} ${blockTint.poll}`}>Poll</p>}
      <h2 className={headingClass}>{block.config.question}</h2>
      <ol className={compact ? 'mt-3 space-y-1.5' : 'mt-5 space-y-3'}>
        {block.config.options.map((option, index) => (
          <li
            key={`${index}-${option}`}
            className={
              compact
                ? 'flex items-center gap-2 rounded-card border border-line bg-surface px-3 py-1.5 text-sm font-semibold'
                : 'flex items-center gap-3 rounded-card border border-line bg-cream px-4 py-3 text-base font-semibold'
            }
          >
            <span
              aria-hidden="true"
              className={
                compact
                  ? 'grid h-6 w-6 shrink-0 place-items-center rounded-pill bg-green-soft text-xs font-bold text-green-ink'
                  : 'grid h-8 w-8 shrink-0 place-items-center rounded-pill bg-green-soft text-sm font-bold text-green-ink'
              }
            >
              {String.fromCharCode(65 + index)}
            </span>
            <span className="min-w-0 break-words">{option}</span>
          </li>
        ))}
      </ol>
      {compact ? null : (
        <p className="mt-4 text-xs font-semibold text-ink-muted">
          Single-choice poll · {block.config.options.length} options
        </p>
      )}
    </article>
  );
}
