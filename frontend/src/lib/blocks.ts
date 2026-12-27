export type BlockType = 'welcome' | 'content' | 'poll' | 'emoji_battle';

export interface WelcomeConfig {
  title: string;
  body: string;
}

export interface ContentConfig {
  title: string;
  body: string;
  image_url: string | null;
}

export interface PollConfig {
  question: string;
  options: string[];
}

export interface EmojiBattleConfig {
  title: string;
  emojis: string[];
}

export type BlockConfig = WelcomeConfig | ContentConfig | PollConfig | EmojiBattleConfig;

export interface WelcomeBlock {
  id: string;
  type: 'welcome';
  position: number;
  config: WelcomeConfig;
}

export interface ContentBlock {
  id: string;
  type: 'content';
  position: number;
  config: ContentConfig;
}

export interface PollBlock {
  id: string;
  type: 'poll';
  position: number;
  config: PollConfig;
}

export interface EmojiBattleBlock {
  id: string;
  type: 'emoji_battle';
  position: number;
  config: EmojiBattleConfig;
}

export type Block = WelcomeBlock | ContentBlock | PollBlock | EmojiBattleBlock;

export interface PublishedSnapshot {
  title: string;
  description: string;
  blocks: Block[];
}

export interface BlockMeta {
  label: string;
  blurb: string;
  accent: string;
  badge: string;
  dot: string;
}

export const BLOCK_TYPES: readonly BlockType[] = [
  'welcome',
  'content',
  'poll',
  'emoji_battle',
] as const;

export const BLOCK_META: Record<BlockType, BlockMeta> = {
  welcome: {
    label: 'Welcome',
    blurb: 'Warm opening with a title and a short message.',
    accent: 'border-t-primary',
    badge: 'bg-primary-soft text-primary-strong',
    dot: 'bg-primary',
  },
  content: {
    label: 'Content',
    blurb: 'Share a message with an optional image URL.',
    accent: 'border-t-sky',
    badge: 'bg-sky-soft text-sky-ink',
    dot: 'bg-sky',
  },
  poll: {
    label: 'Poll',
    blurb: 'Ask a single-choice question with 2–8 options.',
    accent: 'border-t-green',
    badge: 'bg-green-soft text-green-ink',
    dot: 'bg-green',
  },
  emoji_battle: {
    label: 'Emoji battle',
    blurb: 'Two emojis face off while participants tap to score.',
    accent: 'border-t-purple',
    badge: 'bg-purple-soft text-purple-ink',
    dot: 'bg-purple',
  },
};

export const BLOCK_LIMITS = {
  welcomeTitle: 80,
  welcomeBody: 300,
  contentTitle: 80,
  contentBody: 1000,
  contentImageUrl: 500,
  pollQuestion: 200,
  pollOption: 100,
  pollMinOptions: 2,
  pollMaxOptions: 8,
  emojiBattleTitle: 80,
  emojiBattleEmoji: 16,
  emojiBattleSides: 2,
} as const;

export const DEFAULT_BLOCK_CONFIGS: { [K in BlockType]: BlockConfig } = {
  welcome: { title: 'Welcome', body: '' },
  content: { title: 'Content', body: '', image_url: null },
  poll: { question: 'New poll', options: ['Option 1', 'Option 2'] },
  emoji_battle: { title: 'Emoji battle', emojis: ['🔥', '💧'] },
};

export interface BlockFormDraft {
  title?: string;
  body?: string;
  image_url?: string;
  question?: string;
  options?: string[];
  emojis?: string[];
}

export interface BlockValidationResult {
  config: BlockConfig | null;
  errors: string[];
}

export function formFromBlock(block: Block): BlockFormDraft {
  if (block.type === 'welcome') {
    return { title: block.config.title, body: block.config.body };
  }
  if (block.type === 'content') {
    return {
      title: block.config.title,
      body: block.config.body,
      image_url: block.config.image_url ?? '',
    };
  }
  if (block.type === 'emoji_battle') {
    return { title: block.config.title, emojis: [...block.config.emojis] };
  }
  return { question: block.config.question, options: [...block.config.options] };
}

function isValidHttpUrl(value: string): boolean {
  if (/\s/.test(value)) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

/**
 * Client-side mirror of the backend's block config validation (PLAN.md §8).
 * Returns the normalized config (trimmed strings, defaults filled in) or a list
 * of human-readable errors. The server remains the source of truth.
 */
export function validateAndNormalizeBlock(
  type: BlockType,
  draft: BlockFormDraft,
): BlockValidationResult {
  const errors: string[] = [];

  if (type === 'welcome') {
    const title = (draft.title ?? '').trim();
    const body = (draft.body ?? '').trim();
    if (!title) {
      errors.push('Welcome title is required.');
    } else if (title.length > BLOCK_LIMITS.welcomeTitle) {
      errors.push(`Welcome title must be at most ${BLOCK_LIMITS.welcomeTitle} characters.`);
    }
    if (body.length > BLOCK_LIMITS.welcomeBody) {
      errors.push(`Welcome body must be at most ${BLOCK_LIMITS.welcomeBody} characters.`);
    }
    if (errors.length > 0) {
      return { config: null, errors };
    }
    return { config: { title, body }, errors };
  }

  if (type === 'content') {
    const title = (draft.title ?? '').trim();
    const body = (draft.body ?? '').trim();
    const rawUrl = (draft.image_url ?? '').trim();
    if (title.length > BLOCK_LIMITS.contentTitle) {
      errors.push(`Content title must be at most ${BLOCK_LIMITS.contentTitle} characters.`);
    }
    if (body.length > BLOCK_LIMITS.contentBody) {
      errors.push(`Content body must be at most ${BLOCK_LIMITS.contentBody} characters.`);
    }
    let image_url: string | null = null;
    if (rawUrl) {
      if (rawUrl.length > BLOCK_LIMITS.contentImageUrl) {
        errors.push(`Image URL must be at most ${BLOCK_LIMITS.contentImageUrl} characters.`);
      }
      if (!isValidHttpUrl(rawUrl)) {
        errors.push('Image URL must be a valid http(s) URL.');
      } else {
        image_url = rawUrl;
      }
    }
    if (errors.length > 0) {
      return { config: null, errors };
    }
    return { config: { title, body, image_url }, errors };
  }

  if (type === 'emoji_battle') {
    const title = (draft.title ?? '').trim();
    if (title.length > BLOCK_LIMITS.emojiBattleTitle) {
      errors.push(
        `Emoji battle title must be at most ${BLOCK_LIMITS.emojiBattleTitle} characters.`,
      );
    }
    const rawEmojis = draft.emojis ?? [];
    if (rawEmojis.length !== BLOCK_LIMITS.emojiBattleSides) {
      errors.push(`Provide exactly ${BLOCK_LIMITS.emojiBattleSides} emojis.`);
    }
    const emojis = rawEmojis.map((emoji) => emoji.trim());
    const seen = new Map<string, number>();
    emojis.forEach((emoji, index) => {
      const label = `Emoji ${index + 1}`;
      const characters = [...emoji];
      if (!emoji) {
        errors.push(`${label} must not be blank.`);
        return;
      }
      if (characters.length > BLOCK_LIMITS.emojiBattleEmoji) {
        errors.push(`${label} must be at most ${BLOCK_LIMITS.emojiBattleEmoji} characters.`);
      }
      if (
        characters.some((character) => {
          const code = character.codePointAt(0) ?? 0;
          return code < 32 || code === 127;
        })
      ) {
        errors.push(`${label} must not contain control characters.`);
      }
      const existing = seen.get(emoji);
      if (existing !== undefined) {
        errors.push(`${label} duplicates emoji ${existing + 1}.`);
        return;
      }
      seen.set(emoji, index);
    });
    if (errors.length > 0) {
      return { config: null, errors };
    }
    return { config: { title, emojis }, errors };
  }

  const question = (draft.question ?? '').trim();
  const rawOptions = draft.options ?? [];
  if (!question) {
    errors.push('Poll question is required.');
  } else if (question.length > BLOCK_LIMITS.pollQuestion) {
    errors.push(`Poll question must be at most ${BLOCK_LIMITS.pollQuestion} characters.`);
  }
  if (
    rawOptions.length < BLOCK_LIMITS.pollMinOptions ||
    rawOptions.length > BLOCK_LIMITS.pollMaxOptions
  ) {
    errors.push(
      `Provide between ${BLOCK_LIMITS.pollMinOptions} and ${BLOCK_LIMITS.pollMaxOptions} options.`,
    );
  }
  const options = rawOptions.map((option) => option.trim());
  const seen = new Map<string, number>();
  options.forEach((option, index) => {
    const label = `Option ${index + 1}`;
    if (!option) {
      errors.push(`${label} must not be blank.`);
      return;
    }
    if (option.length > BLOCK_LIMITS.pollOption) {
      errors.push(`${label} must be at most ${BLOCK_LIMITS.pollOption} characters.`);
    }
    const existing = seen.get(option);
    if (existing !== undefined) {
      errors.push(`${label} duplicates option ${existing + 1}.`);
      return;
    }
    seen.set(option, index);
  });
  if (errors.length > 0) {
    return { config: null, errors };
  }
  return { config: { question, options }, errors };
}

export function blockSummary(block: Block): string {
  if (block.type === 'welcome') {
    return block.config.title;
  }
  if (block.type === 'content') {
    const title = block.config.title.trim();
    if (title) {
      return title;
    }
    const body = block.config.body.trim();
    return body ? body.split('\n')[0] : 'Untitled content';
  }
  if (block.type === 'emoji_battle') {
    const title = block.config.title.trim();
    if (title) {
      return title;
    }
    const emojis = block.config.emojis.map((emoji) => emoji.trim()).filter(Boolean);
    return emojis.length === 2 ? `${emojis[0]} vs ${emojis[1]}` : 'Emoji battle';
  }
  return block.config.question;
}

export function blockFormDraftFromConfig(type: BlockType, config: BlockConfig): BlockFormDraft {
  if (type === 'welcome') {
    const welcome = config as WelcomeConfig;
    return { title: welcome.title, body: welcome.body };
  }
  if (type === 'content') {
    const content = config as ContentConfig;
    return { title: content.title, body: content.body, image_url: content.image_url ?? '' };
  }
  if (type === 'emoji_battle') {
    const battle = config as EmojiBattleConfig;
    return { title: battle.title, emojis: [...battle.emojis] };
  }
  const poll = config as PollConfig;
  return { question: poll.question, options: [...poll.options] };
}
