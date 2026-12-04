import { defineConfig } from 'vitest/config';

// GitHub Pages serves the site from /tabweft/.
export default defineConfig({
  base: '/tabweft/',
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
