import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';

import { createQueryClient } from '../lib/queryClient';
import { routes } from '../router';

export function renderApp(initialEntries: string[] = ['/']) {
  const queryClient = createQueryClient();
  const router = createMemoryRouter(routes, { initialEntries });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...view, router, queryClient };
}
