// Runs MediaPipe pose detection over a video, frame by frame, and decodes the audio track.
import { FilesetResolver, PoseLandmarker, ObjectDetector } from '@mediapipe/tasks-vision';
import { packPose } from './lib/pose.js';
import { seek } from './video.js';

export { seek };

const BASE = import.meta.env.BASE_URL;

let filesetP;
const fileset = () => (filesetP ??= FilesetResolver.forVisionTasks(new URL(`${BASE}mediapipe/wasm`, location.href).href));

async function createLandmarker(model, numPoses) {
  const files = await fileset();
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: new URL(`${BASE}models/pose_landmarker_${model}.task`, location.href).href, delegate },
    runningMode: 'VIDEO',
    numPoses,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  try {
    return await PoseLandmarker.createFromOptions(files, opts('GPU'));
  } catch (e) {
    console.warn('GPU pose model failed, using CPU', e);
    return PoseLandmarker.createFromOptions(files, opts('CPU'));
  }
}

/** Resolves when the page is visible again (or the signal aborts). */
function whenVisible(signal) {
  return new Promise((resolve) => {
    const done = () => { document.removeEventListener('visibilitychange', check); signal?.removeEventListener('abort', done); resolve(); };
    const check = () => { if (!document.hidden) done(); };
    document.addEventListener('visibilitychange', check);
    signal?.addEventListener('abort', done);
    check();
  });
}

/** Samples per second to analyse when the user leaves it on Auto. */
export function autoFps(duration) {
  return duration <= 15 ? 60 : duration <= 90 ? 30 : 10;
}

/**
 * Detects up to `numPoses` people every 1/fps seconds.
 * @returns {Promise<{times:number[], frames:Float32Array[][]}>}
 */
export async function analyzeVideo(video, { fps, model = 'full', numPoses = 2, onFrame, onPause, signal }) {
  let lm = await createLandmarker(model, numPoses);
  const step = 1 / fps, dur = video.duration;
  const times = [], frames = [];
  let ts = 0;
  try {
    for (let i = 0; i * step < dur - 1e-3; i++) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      // Phones freeze or throttle a page in the background: wait until it's back, then carry on
      if (document.hidden) {
        onPause?.(true);
        await whenVisible(signal);
        onPause?.(false);
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      }
      const t = i * step;
      await seek(video, t);
      if (document.hidden) { i--; continue; } // hidden mid-seek: the frame may not be ready, redo it
      ts += Math.max(1, Math.round(step * 1000)); // VIDEO mode needs strictly increasing timestamps
      let r;
      try {
        r = lm.detectForVideo(video, ts);
      } catch (e) {
        // The phone can drop the GPU while the page is away: start a fresh model and try the frame again
        console.warn('pose model failed, restarting it', e);
        try { lm.close(); } catch { /* already gone */ }
        lm = await createLandmarker(model, numPoses);
        ts += 1000;
        r = lm.detectForVideo(video, ts);
      }
      times.push(t);
      frames.push(r.landmarks.map((l, k) => packPose(l, r.worldLandmarks?.[k])));
      onFrame?.(t / dur, times, frames);
    }
  } finally {
    lm.close();
  }
  return { times, frames };
}

const AUDIO_RATE = 16000;
const AUDIO_MAX_BYTES = 700 * 1024 * 1024;

/** Mono samples of the file's audio track, or null (no audio, too big, or undecodable). */
export async function decodeAudio(file) {
  if (file.size > AUDIO_MAX_BYTES) return { samples: null, sr: AUDIO_RATE, reason: 'File too large for audio analysis' };
  try {
    const ctx = new OfflineAudioContext(1, 1, AUDIO_RATE);
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const n = buf.length, out = new Float32Array(n);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < n; i++) out[i] += d[i] / buf.numberOfChannels;
    }
    return { samples: out, sr: buf.sampleRate };
  } catch (e) {
    return { samples: null, sr: AUDIO_RATE, reason: 'No usable audio track' };
  }
}

let detectorP;
function racketDetector() {
  detectorP ??= (async () => {
    const files = await fileset();
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: new URL(`${BASE}models/efficientdet_lite2.tflite`, location.href).href, delegate },
      runningMode: 'IMAGE',
      scoreThreshold: 0.12,
      maxResults: 5,
      categoryAllowlist: ['tennis racket'], // the COCO class; squash rackets look the same to it
    });
    try {
      return await ObjectDetector.createFromOptions(files, opts('GPU'));
    } catch (e) {
      console.warn('GPU detector failed, using CPU', e);
      return ObjectDetector.createFromOptions(files, opts('CPU'));
    }
  })();
  return detectorP;
}

/**
 * Racket boxes (normalised) at each requested time, from a general object detector. It finds a
 * sharp racket well but often misses a motion-blurred one at contact — callers fall back to an
 * estimate and let the coach correct it. Uses a hidden copy of the video so the one on screen
 * doesn't jump around. (Tried: zoomed crops around the hand — found rackets less often.)
 */
export async function detectRackets(url, times) {
  const det = await racketDetector();
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.src = url;
  await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error('video')); });
  const W = v.videoWidth, H = v.videoHeight, out = [];
  for (const t of times) {
    await seek(v, t);
    out.push(det.detect(v).detections.map((d) => {
      const b = d.boundingBox;
      return { x0: b.originX / W, y0: b.originY / H, x1: (b.originX + b.width) / W, y1: (b.originY + b.height) / H, score: d.categories[0].score };
    }));
  }
  v.removeAttribute('src'); v.load();
  return out;
}
