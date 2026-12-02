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

## Ideas queued
- Racket prep check measures the wrist, so a high racket head with a low wrist is graded "low"
  (seen on the lesson clip). Use the detected racket head at the prep frame when available.
- Racket labelling mode in the labeller (handle + head points) → train a racket model.
- Ball tracking (TrackNet-style model trained on labelled frames from Wellperion courts).
- Korean UI; drawing tools on the video; save analyses (IndexedDB); move into Reps.
