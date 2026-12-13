import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  base: './',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    // Browser dev: `npm run dev` runs the server on 3210 with no token, and Vite proxies /api to it.
    proxy: { '/api': 'http://127.0.0.1:3210' },
  },
  build: { outDir: path.join(root, 'dist'), emptyOutDir: true },
  test: { environment: 'jsdom', globals: true, include: ['src/**/*.test.{js,jsx}'], env: { TZ: 'Europe/London' } }, // pinned so date-only assertions (Overdue 2d) do not depend on the machine
});
