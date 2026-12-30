import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Dev LAN setup (PLAN.md §13):
// - bind 0.0.0.0 so phones on the same network can reach the Vite dev server
// - keep changeOrigin false so the browser's Origin header reaches the backend
//   unchanged for the explicit ALLOWED_ORIGINS WebSocket allowlist
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: false,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8000',
        ws: true,
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.ts',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    css: false,
    maxWorkers: 4,
    testTimeout: 15_000,
  },
});
