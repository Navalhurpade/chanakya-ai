import { defineConfig } from 'vite';

// https://vitejs.dev/config
export default defineConfig({
  build: {
    rollupOptions: {
      // Keep native & dynamic Node packages external so Forge packages them from node_modules
      external: [
        'better-sqlite3',
        'crawlee',
        'playwright-core',
        'jsdom',
        '@mozilla/readability',
        'turndown',
        'sherpa-onnx-node',
      ],
    },
  },
});
