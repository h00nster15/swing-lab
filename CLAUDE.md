# Swing Lab — notes for Claude

Owner is a squash business owner (Wellperion), not a developer. Plain language in replies.

- Web app (Vite, vanilla JS). Everything runs client-side; never add an upload/server step
  without asking — "video never leaves your computer" is a feature.
- Analysis logic lives in `src/lib/*` as pure functions with unit tests in `tests/unit`.
  Keep it that way so it can move into the Reps app (React Native) later.
- E2E tests use Playwright with `channel: 'msedge'` because Playwright's own Chromium has no
  H.264/AAC. Fixtures come from `node scripts/make-fixtures.mjs` (source: a promo video in the
  owner's OneDrive KakaoTalk folder) and are gitignored.
- Swing checks' thresholds are starter values in `src/lib/swing.js` (`CHECKS`) — coaches may
  want to tune them.
- Not yet validated on real match footage from a back-wall camera (movement + rallies were
  tested on synthetic data and a short lesson clip). Ask the owner for a recorded match.

- Racket detection uses MediaPipe ObjectDetector (EfficientDet-Lite2, COCO "tennis racket").
  It misses motion-blurred rackets at contact on the lesson clip, so the hand estimate + drag-to-
  correct matter. Tried zoomed crops around the hand: worse (4/35 vs 8/35 frames). A custom racket
  model trained on our own labels would fix this.
- Swing path numbers are relative to the hip centre (body travel reported separately) and the
  path is smoothed — raw wrist jitter inflated travel ~30 %.
- Ball labeller (label.html, src/label.js, src/lib/labels.js): frame f is shown by seeking to
  (f + 0.5) / fps; verified identical to ffmpeg frame n on the 24 fps fixture.
- Side-by-side compare: time mapping is `src/lib/compare.js` (anchor pairs, piecewise-linear,
  1:1 outside the anchors). Frame stepping uses the video's real fps (`detectFps` on load), not the
  analysis fps — stepping by 1/60 on a 24 fps video made some clicks do nothing.

- **Mobile (2026-12-03):** one responsive app, not a separate build. `TOUCH` in main.js
  (`pointer: coarse`) picks the Fast model and shares the report via `navigator.share`;
  `.desk` / `.touch` blocks in the HTML swap "drop a file" for Choose / ● Record (capture).
  The overlay canvas sets `touch-action` per frame: `none` only while the racket line is
  draggable, otherwise `pan-y` so swiping scrolls. Phone styles: `@media (max-width: 640px)`
  at the end of style.css. PWA: `public/manifest.webmanifest` + `public/icons/` (no service
  worker yet, so no offline). Playwright gotcha: `fullPage: true` screenshots drop the phone
  emulation (shows the desktop text) — use viewport screenshots for phone checks.
  Hosted (2026-12-04): repo is public; .github/workflows/pages.yml publishes every push to main
  at https://h00nster15.github.io/swing-lab/ (no service worker, so phones get updates on reload).
- Camera angles: `S.pairs[angle] = { main, ref, showRef, sync, align, anchor, link }`, clips are
  cloned from `#clip-tpl` (ids `clip-<angle>-<main|ref>`). `S.clips.main/ref` are getters for the
  selected angle, so single-video code still works. `master()` is the video the play bar drives
  (the base angle in All angles); `steer()` makes the rest follow via anchors. Analyses run one at
  a time (`analysisQueue`).
- Background on phones: a web page can't analyse while hidden (iOS freezes it, Android throttles).
  `analyzeVideo` waits for `visibilitychange` and redoes a frame whose seek happened while hidden;
  a GPU loss restarts the model. Screen Wake Lock while the queue is busy. Real background work
  needs a native app (Reps).
- Saved sessions: `src/sessions.js` (IndexedDB 'swinglab': sessions / data / files, files keyed by
  name|size|lastModified) + pure `src/lib/session.js`. Reopening restores the analysis
  (`restoreAnalysis`) — tracks/feats/movement are recomputed from times + frames.
- **Choosing the key moments (2026-12-04, owner):** the app still finds prep / contact / follow-through,
  but each can be set by hand — "Set to this frame" per moment, or keys P / C / F. Pure logic in
  `src/lib/swing.js` (`setPhase`, `resetPhases`, `addSwing`): order is enforced (prep < contact < follow,
  and within the neighbouring swings); moving the contact re-finds only the moments the user didn't set.
  `swing.picked` marks hand-set moments, `swing.auto` keeps the app's version for "Back to automatic".
  Both are plain fields of the swing, so saved sessions keep them. "＋ New swing here" / "✕ Delete swing"
  for missed or false swings. Tests: `tests/unit/phases.test.mjs`.
  Same picker for the reference video, under it (`phasePicker(c, sw, { ref: true })` in `renderRefPick`;
  keys Shift + P / C / F). Buttons carry `data-clip`; messages are per clip (`c.phaseMsg`). The
  line-up modes (At contact / Whole swing) read the reference's moments, so they follow its picks.
- **Ideal swing animation (2026-12-04, owner):** `src/lib/ideal.js` = side-on model poses (forehand +
  backhand drive; ready → prep → contact → follow → ready), built to pass the swing checks (unit-tested).
  `drawIdeal` in draw.js; `drawIdealPanel` in main.js redraws it every frame from `tick`. Inside the
  selected swing it follows the video (`syncedU` maps the video's prep/contact/follow to the model's);
  outside it loops on its own. Forehand/Backhand + ⇄ Flip remembered in localStorage. Model positions
  are a coaching picture, not measured from a pro.
- **Numbers on the video (2026-12-05, owner):** `drawNumbersCard` (top-right box, rows from
  `swingNumbers`' `short` labels) + `drawDirectionArrow` (at contact) in main.js, drawn through the
  swing window. Toggle "Show these numbers on the video" (`S.onVideo`, localStorage `swinglab.onVideo`).
  Not drawn in the report thumbnails (`always: true`).
- Headless Chromium gotcha: after `detectFps` plays the clip, setting `video.currentTime` from a script
  lands on the wrong frame (pre-existing, also on main; real browsers fine). For headless UI checks,
  stub the clip video's `currentTime` getter/setter.

## Ideas queued
- Racket prep check measures the wrist, so a high racket head with a low wrist is graded "low"
  (seen on the lesson clip). Use the detected racket head at the prep frame when available.
- Racket labelling mode in the labeller (handle + head points) → train a racket model.
- Ball tracking (TrackNet-style model trained on labelled frames from Wellperion courts).
- Pinch-zoom in the ball labeller on phones (zoom is mouse-wheel only).
- Korean UI; drawing tools on the video; move into Reps.
- Compare: ghost overlay (reference skeleton drawn on top of the main video, scaled to the body).
