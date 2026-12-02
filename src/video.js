// Small video helpers shared by Swing Lab and the ball labeller.

/** Seeks and resolves once the frame is ready (or after 4 s, so a bad seek never hangs). */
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

const STANDARD_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 100, 119.88, 120, 240];

/**
 * The video's frame rate, measured by playing a moment of it and reading each frame's
 * presentation time. Returns null if the browser can't tell.
 */
export async function detectFps(video) {
  if (!('requestVideoFrameCallback' in video)) return null;
  const stamps = [];
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 4000);
    const cb = (_now, md) => {
      stamps.push(md.mediaTime);
      if (stamps.length >= 20) { clearTimeout(timer); resolve(); } else video.requestVideoFrameCallback(cb);
    };
    video.requestVideoFrameCallback(cb);
    video.muted = true;
    video.play().catch(() => { clearTimeout(timer); resolve(); });
  });
  video.pause();
  // Smallest gap between presented frames = one frame (dropped frames only make gaps bigger)
  let dt = Infinity;
  for (let i = 1; i < stamps.length; i++) {
    const d = stamps[i] - stamps[i - 1];
    if (d > 0.001 && d < dt) dt = d;
  }
  if (!Number.isFinite(dt)) return null;
  const fps = 1 / dt;
  const snap = STANDARD_FPS.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
  return Math.abs(snap - fps) / snap < 0.02 ? snap : Math.round(fps * 100) / 100;
}
