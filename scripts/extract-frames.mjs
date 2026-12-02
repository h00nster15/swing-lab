// Turns a labelled video into a training folder for a TrackNet-style ball tracker:
//   node scripts/extract-frames.mjs <video> <labels.csv> [out-dir]
// Writes <out-dir>/frames/000123.jpg for every frame from the first to the last labelled one
// (the model looks at runs of consecutive frames, so the unlabelled gaps are included too)
// and copies the labels to <out-dir>/labels.csv.
// Frame numbers must mean the same thing here and in the labelling page: that holds for
// constant-frame-rate video. Phone video can be variable-rate — re-encode it at a fixed rate first
// (e.g. ffmpeg -i in.mp4 -r 60 -c:v libx264 out.mp4) and label that file.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import ffmpeg from 'ffmpeg-static';

const [video, csv, outArg] = process.argv.slice(2);
if (!video || !csv) {
  console.error('Usage: node scripts/extract-frames.mjs <video> <labels.csv> [out-dir]');
  process.exit(1);
}
const out = outArg || join('training', basename(video).replace(/\.[^.]+$/, ''));
const rows = readFileSync(csv, 'utf8').trim().split(/\r?\n/).slice(1).map((l) => Number(l.split(',')[0])).filter(Number.isInteger);
if (!rows.length) { console.error('No labelled frames in', csv); process.exit(1); }
const first = Math.min(...rows), last = Math.max(...rows);

const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', video], { encoding: 'utf8' }).stderr;
const fps = probe.match(/, ([\d.]+) fps/)?.[1];
console.log(`Video frame rate (ffmpeg): ${fps ?? 'unknown'} fps — must match the rate used in the labelling page.`);

mkdirSync(join(out, 'frames'), { recursive: true });
execFileSync(ffmpeg, [
  '-hide_banner', '-loglevel', 'error', '-y', '-i', video,
  '-vf', `select='between(n\,${first}\,${last})'`, '-fps_mode', 'passthrough',
  '-start_number', String(first), '-q:v', '2', join(out, 'frames', '%06d.jpg'),
], { stdio: 'inherit' });
copyFileSync(csv, join(out, 'labels.csv'));
const n = readdirSync(join(out, 'frames')).length;
console.log(`Wrote ${n} frames (${first}–${last}) and ${rows.length} labels to ${out}`);
if (n !== last - first + 1) console.warn(`Expected ${last - first + 1} frames — the video may be variable-frame-rate; see the note at the top of this script.`);
