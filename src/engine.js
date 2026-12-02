// Runs MediaPipe pose detection over a video, frame by frame, and decodes the audio track.
import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { packPose } from './lib/pose.js';

const BASE = import.meta.env.BASE_URL;

async function createLandmarker(model, numPoses) {
  const fileset = await FilesetResolver.forVisionTasks(new URL(`${BASE}mediapipe/wasm`, location.href).href);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: new URL(`${BASE}models/pose_landmarker_${model}.task`, location.href).href, delegate },
    runningMode: 'VIDEO',
    numPoses,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  try {
    return await PoseLandmarker.createFromOptions(fileset, opts('GPU'));
  } catch (e) {
    console.warn('GPU pose model failed, using CPU', e);
    return PoseLandmarker.createFromOptions(fileset, opts('CPU'));
  }
}

export function seek(video, t) {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - t) < 1e-4 && video.readyState >= 2) return resolve();
    let timer;
    const done = () => { clearTimeout(timer); video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    timer = setTimeout(done, 4000);
    video.currentTime = t;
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
export async function analyzeVideo(video, { fps, model = 'full', numPoses = 2, onFrame, signal }) {
  const lm = await createLandmarker(model, numPoses);
  const step = 1 / fps, dur = video.duration;
  const times = [], frames = [];
  let ts = 0;
  try {
    for (let i = 0; i * step < dur - 1e-3; i++) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const t = i * step;
      await seek(video, t);
      ts += Math.max(1, Math.round(step * 1000)); // VIDEO mode needs strictly increasing timestamps
      const r = lm.detectForVideo(video, ts);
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
