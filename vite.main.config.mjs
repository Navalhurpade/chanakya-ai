import { defineConfig } from 'vite';

// https://vitejs.dev/config
export default defineConfig({
  build: {
    rollupOptions: {
      // Keep native & dynamic Node packages external so Forge packages them from node_modules
      external: [
        'crawlee',
        'playwright-core',
        'jsdom',
        '@mozilla/readability',
        'turndown',
      ],
    },
  },
});
