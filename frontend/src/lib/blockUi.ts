import type { BlockType } from './blocks';

/** Consistent block colours used by the full-screen Present and Participant stages. */
export const blockStageClass: Record<BlockType, string> = {
  welcome: 'bg-primary-soft',
  content: 'bg-sky-soft',
  poll: 'bg-green-soft',
};

export const blockAccentClass: Record<BlockType, string> = {
  welcome: 'bg-primary',
  content: 'bg-sky',
  poll: 'bg-green',
};

export const blockEyebrowClass: Record<BlockType, string> = {
  welcome: 'text-primary-strong',
  content: 'text-sky-ink',
  poll: 'text-green-ink',
};

export const blockLabel: Record<BlockType, string> = {
  welcome: 'Welcome',
  content: 'Content',
  poll: 'Poll',
};
