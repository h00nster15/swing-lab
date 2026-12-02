// Builds the test videos in tests/fixtures (not committed: they come from a local promo video).
//   node scripts/make-fixtures.mjs [path-to-source.mp4]
// lesson.mp4      — 4 s lesson clip (two people, one lunging forehand), H.264
// rally-synth.mp4 — 30 s: that clip looped, with synthetic ball-hit clicks in two "rallies"
//                   (3.0–9.3 s every 0.9 s, 16.0–25.6 s every 0.8 s) over quiet noise
import { execFileSync } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import ffmpeg from 'ffmpeg-static';

const src = process.argv[2] || join(homedir(), 'OneDrive/문서/카카오톡 받은 파일/서울시전연령대회.mp4');
if (!existsSync(src)) { console.error('Source video not found:', src); process.exit(1); }
const out = (f) => join(import.meta.dirname, '..', 'tests', 'fixtures', f);
const run = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });

run(['-ss', '7.6', '-t', '4', '-i', src, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '20', '-c:a', 'aac', out('lesson.mp4')]);

// Synthetic audio: 30 s mono 22050 Hz, low noise + sharp decaying clicks at the hit times.
const sr = 22050, len = 30 * sr, pcm = new Int16Array(len);
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
for (let i = 0; i < len; i++) pcm[i] = rnd() * 300;
const hits = [];
for (let t = 3.0; t <= 9.31; t += 0.9) hits.push(t);
for (let t = 16.0; t <= 25.61; t += 0.8) hits.push(t);
for (const t of hits) {
  const s = Math.round(t * sr);
  for (let k = 0; k < 0.04 * sr; k++) {
    const v = Math.exp(-k / (0.004 * sr)) * Math.sin(2 * Math.PI * 2500 * k / sr) * 20000 + rnd() * 4000 * Math.exp(-k / 60);
    pcm[s + k] = Math.max(-32767, Math.min(32767, pcm[s + k] + v));
  }
}
const wav = Buffer.alloc(44 + len * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + len * 2, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(len * 2, 40); Buffer.from(pcm.buffer).copy(wav, 44);
writeFileSync(out('hits.wav'), wav);
run(['-stream_loop', '-1', '-i', out('lesson.mp4'), '-i', out('hits.wav'), '-map', '0:v', '-map', '1:a', '-t', '30',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '26', '-c:a', 'aac', out('rally-synth.mp4')]);
writeFileSync(out('hits.json'), JSON.stringify(hits.map((t) => +t.toFixed(2))));
console.log('fixtures written');
