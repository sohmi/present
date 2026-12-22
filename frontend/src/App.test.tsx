import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { App } from './App';
import { routes } from './router';

describe('M0 frontend shell', () => {
  it('renders the landing shell with the join code, blocks and status tokens', () => {
    render(<App />);

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /run a live session people can join in seconds/i,
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('join-code')).toHaveTextContent('K7M2QX');
    expect(screen.getByText('M0 shell')).toBeInTheDocument();

    for (const block of ['Welcome', 'Content', 'Poll']) {
      expect(screen.getAllByText(block).length).toBeGreaterThan(0);
    }
    for (const status of ['Lobby', 'Live', 'Paused', 'Ended']) {
      expect(screen.getAllByText(status).length).toBeGreaterThan(0);
    }
  });

  it('renders a not-found screen for unknown routes', () => {
    const memoryRouter = createMemoryRouter(routes, {
      initialEntries: ['/missing-page'],
      future: {
        v7_relativeSplatPath: true,
      },
    });
    render(<RouterProvider router={memoryRouter} future={{ v7_startTransition: true }} />);

    expect(
      screen.getByRole('heading', { level: 1, name: /this page isn't on the bill/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to the shell/i })).toHaveAttribute('href', '/');
  });
});
