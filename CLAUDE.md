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

## Ideas queued
- Ball tracking (TrackNet-style model trained on labelled frames from Wellperion courts).
- Korean UI; drawing tools on the video; save analyses (IndexedDB); move into Reps.
