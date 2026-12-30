import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { App } from './App';
import { renderApp } from './test/renderApp';

describe('frontend shell', () => {
  it('renders the landing page with join code, blocks, status tokens and auth links', () => {
    render(<App />);

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /run a live session people can join in seconds/i,
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('join-code')).toHaveTextContent('K7M2QX');
    expect(screen.getByRole('link', { name: 'Create account' })).toHaveAttribute('href', '/signup');
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
    expect(screen.getByRole('link', { name: /create your host account/i })).toHaveAttribute(
      'href',
      '/signup',
    );

    for (const block of ['Welcome', 'Content', 'Poll', 'Emoji battle']) {
      expect(screen.getAllByText(block).length).toBeGreaterThan(0);
    }
    expect(
      screen.getByRole('heading', { level: 2, name: /four building blocks/i }),
    ).toBeInTheDocument();
    for (const status of ['Lobby', 'Live', 'Paused', 'Ended']) {
      expect(screen.getAllByText(status).length).toBeGreaterThan(0);
    }
  });

  it('renders a not-found screen for unknown routes', () => {
    renderApp(['/missing-page']);

    expect(
      screen.getByRole('heading', { level: 1, name: /this page isn't on the bill/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to home/i })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: /go to dashboard/i })).toHaveAttribute(
      'href',
      '/dashboard',
    );
  });
});
