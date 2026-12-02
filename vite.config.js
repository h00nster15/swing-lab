import { defineConfig } from 'vite';
import { resolve } from 'node:path';
// base './' so the built site works from any folder (GitHub Pages, a USB stick, …)
export default defineConfig({
  base: './',
  server: { port: 5181 },
  preview: { port: 5182 },
  build: { rollupOptions: { input: { main: resolve(import.meta.dirname, 'index.html'), label: resolve(import.meta.dirname, 'label.html') } } },
});
