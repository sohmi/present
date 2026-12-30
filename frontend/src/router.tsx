import { Suspense, type ReactNode } from 'react';
import { createBrowserRouter, type RouteObject } from 'react-router-dom';

import { GuestOnly, RequireAuth } from './components/RequireAuth';
import { RouteFallback } from './components/RouteFallback';
import { ControlRoom, Editor, Join, Participant, Present } from './lazyPages';
import { Landing } from './pages/Landing';
import { NotFound } from './pages/NotFound';
import { Login } from './pages/auth/Login';
import { Signup } from './pages/auth/Signup';
import { Dashboard } from './pages/dashboard/Dashboard';
import { Preview } from './pages/editor/Preview';

function deferred(element: ReactNode) {
  return <Suspense fallback={<RouteFallback />}>{element}</Suspense>;
}

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Landing />,
  },
  {
    path: '/join',
    element: deferred(<Join />),
  },
  {
    path: '/s/:code',
    element: deferred(<Join />),
  },
  {
    path: '/participant',
    element: deferred(<Participant />),
  },
  {
    element: <GuestOnly />,
    children: [
      {
        path: '/signup',
        element: <Signup />,
      },
      {
        path: '/login',
        element: <Login />,
      },
    ],
  },
  {
    element: <RequireAuth />,
    children: [
      {
        path: '/dashboard',
        element: <Dashboard />,
      },
      {
        path: '/experiences/:id/editor',
        element: deferred(<Editor />),
      },
      {
        path: '/experiences/:id/preview',
        element: <Preview />,
      },
      {
        path: '/sessions/:id/control',
        element: deferred(<ControlRoom />),
      },
      {
        path: '/sessions/:id/present',
        element: deferred(<Present />),
      },
    ],
  },
  {
    path: '*',
    element: <NotFound />,
  },
];

export const router = createBrowserRouter(routes);
