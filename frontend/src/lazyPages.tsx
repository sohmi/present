import { lazy } from 'react';

// Loaded on demand by the router so the landing/auth shell stays small.
export const Join = lazy(() =>
  import('./pages/participant/Join').then((module) => ({ default: module.Join })),
);
export const Participant = lazy(() =>
  import('./pages/participant/Participant').then((module) => ({ default: module.Participant })),
);
export const Editor = lazy(() =>
  import('./pages/editor/Editor').then((module) => ({ default: module.Editor })),
);
export const ControlRoom = lazy(() =>
  import('./pages/session/ControlRoom').then((module) => ({ default: module.ControlRoom })),
);
export const Present = lazy(() =>
  import('./pages/session/Present').then((module) => ({ default: module.Present })),
);
