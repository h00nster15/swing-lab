// Copies MediaPipe's WebAssembly files into public/ so the app runs fully offline (no CDN).
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const root = join(import.meta.dirname, '..');
const src = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
if (!existsSync(src)) { console.error('Run npm install first.'); process.exit(1); }
cpSync(src, join(root, 'public/mediapipe/wasm'), { recursive: true });
