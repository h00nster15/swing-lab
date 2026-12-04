# Swing Lab

Squash video analysis in the browser — nothing is uploaded; the video never leaves the computer.

- **Swing** — tracks the body (33 points) in every frame, finds each swing and its three key
  moments (preparation, contact, follow-through), checks the basics (racket prep, getting down,
  base, staying down, balance), shows joint angles through the swing, plays a coach/pro
  reference side by side, and saves a report image to send a student.
  Also the **racket angle to the floor at contact** (found by an object detector, else estimated
  from the hand; drag the line's ends to correct it) and the **swing path**: horizontal and
  vertical travel of the racket hand relative to the body, hand drop, swing direction at contact
  (high-to-low / level / low-to-high) and how far the player moved during the swing.
- **Compare side by side** — "＋ Compare with a reference" puts a coach / pro (or an earlier) video
  next to the main one, playing in step. Line them up **at contact**, over the **whole swing**
  (prep, contact and follow-through all together; the reference is slowed down or sped up to match
  the tempo), or **by hand** (step the reference with its own ⏮ ⏭ / Shift+← → / slider until both
  show the same moment; this works even when no swing is detected). Unticking "in step" gives the
  reference its own play button.
- **Camera angles** — load the same player from the **left side**, **right side** and **behind**
  (buttons above the video); each angle has its own reference from the same angle. **All angles**
  plays every angle in a grid, in step, with each reference underneath. Angles line up to the first
  one loaded: at contact (exact for cameras filming the same swing), over the whole swing, or by
  hand. Videos are analysed one after another.
- **Saved sessions** — "📁 Saved" keeps the videos, analyses, references and line-ups in this
  browser on this device (IndexedDB; nothing is uploaded) and reopens them later without analysing
  again. A video used by several sessions is stored once; deleting a session removes videos no
  other session uses. Saved on a phone = only on that phone.
- **Movement** — after clicking 4 floor points once per camera position, maps every player onto
  a top-down court: distance, speed, time on the T, front/back and left/right split, heat maps
  and trails.
- **Rallies** — splits a match into rallies from the sound of ball hits plus how hard the players
  move; jump to any rally, play rallies only (skip the breaks), export the list as CSV.

- **Ball labelling** (`label.html`, linked from the header) — step through a match frame by frame and
  click the ball, to build training data for a ball-tracking model. Visibility codes (clear /
  blurred / hidden / no ball), events (racket hit, wall hit, floor bounce), predicted position
  (Enter), zoom + magnifier, autosave in the browser, export as TrackNet CSV or JSON.
  `node scripts/extract-frames.mjs <video> <labels.csv>` then writes the matching frames for
  training (frame numbers verified to match ffmpeg's for constant-frame-rate video).

## On a phone

The same app works on phones and tablets (no separate app to install):

- **Choose a video** from the gallery or **● Record** straight from the camera.
- One-column layout, big buttons; the playback slider gets its own row.
- If you switch apps or lock the phone during analysis, it pauses and carries on from the same
  frame when you come back (phones freeze web pages in the background); the screen is kept awake
  while analysing.
- Phones start on the **Fast** pose model (several times quicker, far less memory). Switch to
  Accurate for a short clip if you want; analysis is slower on a phone than on a computer.
- Swipe on the video to scroll the page; at contact the racket line's ends can be dragged with a finger.
- **Save report** opens the share sheet, so the report image goes straight to KakaoTalk / Messages.
- **Add to Home Screen** (Safari: Share → Add to Home Screen; Chrome: ⋮ → Add to Home screen)
  gives it an icon and opens it full screen.

It needs to be served from a web address (https) to open on a phone — see `npm run build`.

## Run it

```bash
npm install
npm run dev        # http://localhost:5181
```

`npm run build` makes a static site in `dist/` that can be hosted anywhere (GitHub Pages etc.).

## Filming

- **Swing:** side-on or front-on, whole body in frame, landscape, 60 fps / slow-mo if possible.
- **Movement & rallies:** fixed camera high behind the back wall, seeing the whole floor; keep the
  camera's own sound (no music) for rally detection.
- Browsers can't decode every phone format (e.g. HEVC/H.265 from iPhones on some PCs). If a video
  won't load, export it as H.264 MP4 ("Most Compatible" on iPhone).

## How it works

- Pose: Google MediaPipe Pose Landmarker (models in `public/models`, WebAssembly copied from
  `node_modules` by `scripts/copy-assets.mjs`), up to 2 people per frame.
- `src/lib/` holds the analysis as plain functions (unit-tested in Node):
  `tracker.js` (who is who across frames), `swing.js`, `court.js` (court geometry +
  homography), `movement.js`, `rallies.js` (audio hit detection + rally segmentation).
- `src/main.js` is the UI; `src/draw.js` all canvas drawing; `src/engine.js` runs MediaPipe and
  decodes audio.

## Tests

```bash
npm test                          # unit tests (synthetic people, paths and audio)
node scripts/make-fixtures.mjs    # builds tests/fixtures from a local video (not committed)
npm run test:e2e                  # Playwright in Edge: real pose detection on the fixtures
```
