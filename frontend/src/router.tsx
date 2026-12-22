import { createBrowserRouter, type RouteObject } from 'react-router-dom';

import { GuestOnly, RequireAuth } from './components/RequireAuth';
import { Landing } from './pages/Landing';
import { NotFound } from './pages/NotFound';
import { Login } from './pages/auth/Login';
import { Signup } from './pages/auth/Signup';
import { Dashboard } from './pages/dashboard/Dashboard';

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Landing />,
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
    ],
  },
  {
    path: '*',
    element: <NotFound />,
  },
];

export const router = createBrowserRouter(routes, {
  future: {
    v7_relativeSplatPath: true,
  },
});
