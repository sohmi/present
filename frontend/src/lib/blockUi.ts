import type { BlockType } from './blocks';

/** Consistent dark stage colours used by the full-screen Present and Participant stages. */
export const blockStageClass: Record<BlockType, string> = {
  welcome: 'bg-[#15102B] text-white',
  content: 'bg-[#15102B] text-white',
  poll: 'bg-[#15102B] text-white',
};

export const blockAccentClass: Record<BlockType, string> = {
  welcome: 'bg-[#FFD23F]',
  content: 'bg-[#35D0FF]',
  poll: 'bg-[#FF5C8A]',
};

export const blockEyebrowClass: Record<BlockType, string> = {
  welcome: 'text-[#FFD23F]',
  content: 'text-[#35D0FF]',
  poll: 'text-[#8CF26B]',
};

export const blockLabel: Record<BlockType, string> = {
  welcome: 'Welcome',
  content: 'Content',
  poll: 'Poll',
};
