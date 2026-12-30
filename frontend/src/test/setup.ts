import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/dom';

// Lazy route chunks resolve asynchronously; give Testing Library queries
// enough headroom when the jsdom worker is busy compiling them.
configure({ asyncUtilTimeout: 5000 });
