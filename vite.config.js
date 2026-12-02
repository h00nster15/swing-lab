import { defineConfig } from 'vite';
// base './' so the built site works from any folder (GitHub Pages, a USB stick, …)
export default defineConfig({ base: './', server: { port: 5181 }, preview: { port: 5182 } });
