import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { PublicBlock } from '../lib/api';
import type { ContentBlock } from '../lib/blocks';
import { BlockRenderer } from './BlockRenderer';
import { PublicBlockCard } from './PublicBlockCard';

const contentBlock: ContentBlock = {
  id: 'content-1',
  type: 'content',
  position: 0,
  config: {
    title: 'Agenda',
    body: 'Today',
    image_url: 'https://example.com/agenda.png',
  },
};

const publicContentBlock: PublicBlock = {
  id: 'content-1',
  type: 'content',
  position: 0,
  state: 'open',
  config: contentBlock.config,
};

const state = {
  current_block_id: 'content-1',
  distribution: null,
  submission_count: null,
};

describe('content block images', () => {
  it('shows a fitted image in the editor preview and reports a link that cannot load', () => {
    const { rerender } = render(<BlockRenderer block={contentBlock} compact />);
    const image = screen.getByRole('img', { name: 'Agenda' });
    expect(image).toHaveAttribute('src', 'https://example.com/agenda.png');
    expect(image).toHaveAttribute('decoding', 'async');
    expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(image).toHaveClass('object-contain', 'max-h-36');

    fireEvent.error(image);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load an image from this link")).toBeInTheDocument();

    rerender(
      <BlockRenderer
        block={{
          ...contentBlock,
          config: { ...contentBlock.config, image_url: 'https://example.com/new.png' },
        }}
        compact
      />,
    );
    expect(screen.getByRole('img', { name: 'Agenda' })).toHaveAttribute(
      'src',
      'https://example.com/new.png',
    );
    expect(screen.queryByText("Couldn't load an image from this link")).not.toBeInTheDocument();
  });

  it('shows a fitted image in the full preview and reports a link that cannot load', () => {
    render(<BlockRenderer block={contentBlock} />);
    const image = screen.getByRole('img', { name: 'Agenda' });
    expect(image).toHaveClass('object-contain', 'max-h-80');

    fireEvent.error(image);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load an image from this link")).toBeInTheDocument();
  });

  it.each(['phone', 'present'] as const)(
    'shows a fitted image on %s and hides it if it cannot load',
    (variant) => {
      render(<PublicBlockCard block={publicContentBlock} state={state} variant={variant} />);
      const image = screen.getByRole('img', { name: 'Agenda' });
      expect(image).toHaveAttribute('src', 'https://example.com/agenda.png');
      expect(image).toHaveAttribute('decoding', 'async');
      expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
      expect(image).toHaveClass('object-contain', 'max-w-full');

      fireEvent.error(image);
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      expect(screen.getByText('Today')).toBeInTheDocument();
    },
  );
});
