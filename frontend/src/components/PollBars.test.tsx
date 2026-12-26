import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PollBars } from './PollBars';

const BAR_COLORS = ['#FFD23F', '#35D0FF', '#FF5C8A', '#8CF26B'];

describe('PollBars', () => {
  it('renders thick bars in vote-tile colour order and keeps percentages readable', () => {
    render(
      <PollBars
        options={['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']}
        counts={{ Alpha: 4, Beta: 3, Gamma: 2, Delta: 1, Epsilon: 0 }}
        size="large"
      />,
    );

    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    const fills = document.querySelectorAll<HTMLElement>('.poll-bar-fill');
    expect(fills).toHaveLength(5);

    fills.forEach((fill, index) => {
      const expectedColor = BAR_COLORS[index % BAR_COLORS.length];
      expect(fill).toHaveStyle({ backgroundColor: expectedColor });
      expect(fill.parentElement).toHaveClass('h-9', 'sm:h-12');
    });

    const betaRow = rows[1];
    expect(within(betaRow).getByText('Beta')).toBeInTheDocument();
    expect(betaRow).toHaveTextContent('3');
    const betaPercent = within(betaRow).getByText('(30%)');
    expect(betaPercent).toHaveClass('bg-[#15102B]', 'text-white', 'text-2xl', 'sm:text-3xl');
  });

  it('adds the bouncy animation only for grow and race motions', () => {
    const { rerender } = render(
      <PollBars options={['Alpha', 'Beta']} counts={{ Alpha: 1, Beta: 1 }} motion="grow" />,
    );

    let fills = document.querySelectorAll<HTMLElement>('.poll-bar-fill');
    expect(fills[0]).toHaveClass('poll-bar-fill-bouncy');
    expect(fills[0]).not.toHaveClass('poll-bar-fill-race');
    expect(fills[0]).not.toHaveClass('poll-bar-fill-static');

    rerender(<PollBars options={['Alpha', 'Beta']} counts={{ Alpha: 1, Beta: 1 }} motion="race" />);
    fills = document.querySelectorAll<HTMLElement>('.poll-bar-fill');
    expect(fills[0]).toHaveClass('poll-bar-fill-race', 'poll-bar-fill-bouncy');
    expect(fills[0].style.animationDelay).toBe('0ms');
    expect(fills[1].style.animationDelay).toBe('90ms');

    rerender(
      <PollBars options={['Alpha', 'Beta']} counts={{ Alpha: 1, Beta: 1 }} motion="static" />,
    );
    fills = document.querySelectorAll<HTMLElement>('.poll-bar-fill');
    expect(fills[0]).toHaveClass('poll-bar-fill-static');
    expect(fills[0]).not.toHaveClass('poll-bar-fill-bouncy');
  });

  it('gates the bouncy animation behind prefers-reduced-motion', () => {
    render(<PollBars options={['Alpha']} counts={{ Alpha: 1 }} />);

    const style = document.querySelector('style');
    expect(style?.textContent).toContain('@media (prefers-reduced-motion: no-preference)');
    expect(style?.textContent).toContain('poll-bar-grow-bouncy');
    expect(style?.textContent).toContain('poll-bar-race-bouncy');
  });

  it('keeps winner markers and labels for single and tied winners', () => {
    render(
      <PollBars
        options={['Alpha', 'Beta']}
        counts={{ Alpha: 2, Beta: 2 }}
        total={4}
        winners={['Alpha', 'Beta']}
        motion="static"
      />,
    );

    const rows = screen.getAllByRole('listitem');
    for (const row of rows) {
      expect(row).toHaveAttribute('data-winner', 'true');
      expect(within(row).getByText('Tied winner')).toBeInTheDocument();
    }
    expect(rows[0]).toHaveTextContent('Alpha');
    expect(rows[0]).toHaveTextContent('2 (50%)');
    expect(rows[1]).toHaveTextContent('Beta');
  });
});
