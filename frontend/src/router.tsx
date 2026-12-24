import { createBrowserRouter, type RouteObject } from 'react-router-dom';

import { GuestOnly, RequireAuth } from './components/RequireAuth';
import { Landing } from './pages/Landing';
import { NotFound } from './pages/NotFound';
import { Login } from './pages/auth/Login';
import { Signup } from './pages/auth/Signup';
import { Dashboard } from './pages/dashboard/Dashboard';
import { Editor } from './pages/editor/Editor';
import { Preview } from './pages/editor/Preview';
import { Join } from './pages/participant/Join';
import { Participant } from './pages/participant/Participant';
import { ControlRoom } from './pages/session/ControlRoom';
import { Present } from './pages/session/Present';

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Landing />,
  },
  {
    path: '/join',
    element: <Join />,
  },
  {
    path: '/s/:code',
    element: <Join />,
  },
  {
    path: '/participant',
    element: <Participant />,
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
        element: <Editor />,
      },
      {
        path: '/experiences/:id/preview',
        element: <Preview />,
      },
      {
        path: '/sessions/:id/control',
        element: <ControlRoom />,
      },
      {
        path: '/sessions/:id/present',
        element: <Present />,
      },
    ],
  },
  {
    path: '*',
    element: <NotFound />,
  },
];

export const router = createBrowserRouter(routes);
