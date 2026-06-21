# AR Draw — World-Locked Sketching (Phase 1 prototype)

A phone-based AR app: draw with your finger, and the stroke stays exactly
where you placed it in the real world. Walk closer, walk away, turn around —
the drawing doesn't move, resize, or warp. Only normal perspective changes
how it looks, same as a real object would.

## How the locking actually works

- Every point of a stroke is computed in **world space** at the instant
  it's drawn (using the phone's AR tracking + your touch position), then
  stored as plain vertex data in a mesh that's parented to the scene root —
  never to the camera.
- The very first touch of a stroke does a one-time hit-test: if it lands on
  a detected real surface (wall, table, floor), the whole stroke locks to
  that surface's distance. If there's nothing in front of you, it falls
  back to a fixed distance so you can still sketch in mid-air.
- Because the camera moves independently of that stored geometry, nothing
  drifts or rescales as you move — that's the whole trick.

## Requirements to test it

- An Android phone that supports **ARCore** (most phones from the last
  several years do).
- **Chrome for Android**, fairly recent version.
- A **secure context** (HTTPS, or `localhost`) — WebXR refuses to run
  over plain HTTP.

## Getting it onto your phone

You need *some* HTTPS URL pointing at this folder. Three easy options,
roughly in order of effort:

### Option A — Netlify Drop (fastest, zero setup)
1. Go to https://app.netlify.com/drop in a desktop browser.
2. Drag the `ar-draw` folder onto the page.
3. It gives you a live HTTPS URL in seconds. Open that URL on your phone.

### Option B — GitHub Pages (free, permanent)
1. Push this folder to a GitHub repo.
2. Repo Settings → Pages → set source to your branch/root.
3. GitHub gives you a `https://<you>.github.io/<repo>/` URL.

### Option C — Local tunnel (good for fast iteration while editing)
1. Run any static server in this folder, e.g. `npx serve .`
2. In another terminal, tunnel it: `npx localtunnel --port 3000`
   (or `ngrok http 3000` if you have ngrok installed)
3. Open the HTTPS tunnel URL on your phone.

### Option D — Vercel (what you're planning to use)
1. `npm i -g vercel` (one-time), then from inside the `ar-draw` folder: `vercel`
2. Follow the prompts (no build step needed — it's static files). It gives
   you a permanent HTTPS URL like `https://ar-draw-yourname.vercel.app`.
3. Open that URL on your Android phone in Chrome.

## Installing it as an app on your phone (PWA)

Once it's hosted (Vercel or any HTTPS URL), Chrome can install it like a
real app — no native build, no Play Store needed:

1. Open the hosted URL on your phone in Chrome.
2. Tap the **⋮** menu → **Add to Home screen** (or Chrome may prompt you
   automatically).
3. It installs with its own icon and opens full-screen, no address bar —
   indistinguishable from a native app to the user. It's still real Chrome
   under the hood, so WebXR/AR keeps working.

**Important:** if you later want a real distributable `.apk` (e.g. for the
Play Store), use Google's **Trusted Web Activity (TWA)** via the
`bubblewrap` CLI — *not* a plain `WebView`-based wrapper app. Android's
`WebView` component does not implement the WebXR Device API at all, so a
generic "wrap my site in a WebView" app would break AR completely. TWA
launches through real installed Chrome internally, so it keeps full
WebXR support.

## Using it

1. Open the URL on your phone in Chrome.
2. Tap **Enter AR** and grant camera permission.
3. Move the phone slowly for a second or two — ARCore needs a moment to
   start understanding the room.
4. Drag your finger anywhere on screen to draw.
5. Walk around, get closer, get farther — confirm the stroke holds its
   position, size, and shape.
6. Use the bottom toolbar to change color/brush size, undo, or clear.

## Known limitations (honest, by design — this is a Phase 1 prototype)

- **No persistence yet.** Closing the page erases everything. Saving/
  reloading strokes (localStorage, or a backend) is a natural next step.
- **Drift over long sessions.** Strokes are baked into world-space
  coordinates at draw-time, not living `XRAnchor` objects. For a normal
  test session this is rock solid, but if ARCore does a major
  re-localization after a long walk, very old strokes could shift slightly.
  Upgrading to real anchors (already scaffolded as an easy add — see
  `requestHitTestSourceForTransientInput` usage in `app.js`) fixes this.
- **Single touch at a time.** Multi-touch (two simultaneous strokes) isn't
  handled yet.

## Phase 2 — porting to Flutter

The locking *logic* (one-time depth lock + per-frame ray placement,
parented to a world-space anchor, never the camera) ports directly to
`ar_flutter_plugin` (ARCore on Android, ARKit on iOS) — it's the same
math, just swapping WebXR's `targetRaySpace`/hit-test calls for the
plugin's equivalent ARCore raycast/anchor APIs. Once this prototype feels
right, that's the next build.
