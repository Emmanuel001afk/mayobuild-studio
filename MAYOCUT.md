# MayoCut — the offline video editor inside Mayobuild Studio

MayoCut is a CapCut-style video editing platform built **into** Mayobuild Studio.
Its defining rule: **the user's device is the database.** No Supabase, no backend,
no account and no internet connection are needed to edit. AI is _optional and
assistive_ — when AI is unavailable the platform is still 100% usable.

## Where it lives

| Surface                       | What you get                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Web — `/mayocut`              | Full editor in the browser (Chrome/Edge/Android Chrome). Installable PWA (Add to Home screen) with offline shell. |
| Windows — `.exe`              | Electron build (`desktop/`) of the exact same editor, wrapped by electron-builder as an NSIS installer.           |
| Android — `.apk`              | Capacitor build (`android/`) of the same static shell. Side-loadable APK.                                         |
| Downloads page — `/downloads` | Central page hosting the EXE/APK links (GitHub Releases) + PWA install help.                                      |

## Feature set (v0.8)

**Workspace organisation** (v0.8)

The layout follows CapCut desktop: library top-left, player centre, properties
right, full-width timeline along the bottom.

- **Tabbed asset library** (9 categories) — Media · Audio · Text · Stickers ·
  Effects · Transitions · Filters · Adjust · Captions, each a scrollable grid of
  _actionable_ cards. Cards show a real miniature of the effect (a live CSS
  filter over a sample scene, a moving arrow for a movement, a gradient swatch
  that slides/wipes in the right axis for a transition) rather than a uniform
  placeholder.
- **Browse always, apply on selection** — every catalogue is scrollable with
  nothing selected; only applying needs a target clip. (Hiding the grid behind
  "select a clip first" made the default state a dead end.)
- **Tabbed inspector** — Video / Audio / Speed / Anim / Adjust jump to the
  matching group instead of one long scroll; the sections themselves are shared,
  so a control can never exist in one tab and be missing from another.
- **One library on every platform** — the mobile drawer renders the same
  component, so phone users see the same 27 transitions and 54 looks.

**Timeline & clips**

- **Multi-track timeline** — main video lane + Text / Overlay / Audio lanes, per-lane
  hide, and mute/solo on the audio lane
- **Clips** — trim by dragging either edge (fixed: the right handle used to collapse a
  clip to 0.1 s), split at playhead (`S` / double-click), duplicate (`Ctrl+D`), delete,
  **drag a clip body to re-order**, replace media
- **Speed** — 0.1×–8× ladder (slow motion → hyper-lapse), a linear **speed ramp**,
  and a **drawable multi-point speed curve** (add/remove/drag points, with
  "slow in/out" and "bullet time" presets). The timeline clip draws the curve
  and the engine integrates it in closed form, so timing is exact.
- **Freeze frame** — `F` or the ❄ button holds the exact frame at the playhead
- **Reverse** — frame-stepped playback (audio muted, as CapCut does)

**Look**

- **Filters** — **54 presets** grouped into Clean / Film / Warm-cool / Neon / Mono / Trending
  (Kodachrome, Portra 400, Bleach Bypass, Cyanotype, Cyberpunk, Mono High, …)
- **Adjust** — Brightness, Contrast, Saturation, Hue, **Temperature, Tint, Fade,
  Sharpen, Vignette and Split-tone** (the last five are a real pixel pass, so they
  also work on phones without CSS `filter` support for those effects)
- **LUTs** — 5 analytic built-in looks + `.cube` import
- **Framing** — cover / contain (letterbox) / blur-fill per clip, with a project
  background colour behind letterboxing
- **Color match** — copy one clip's grade to every other clip in one tap

**Transitions** (27) — crossfade, dip to black/white, push ←→↑↓, **diagonal
push**, hard wipe ←→↑↓, **soft (feathered) wipe ←→↑↓**, zoom punch, blur
dissolve. Duration control and “apply to every cut”. The feathered wipe is a
real gradient-masked composite, verified in tests for direction, monotonic
reveal and mirror symmetry — an inversion bug that made "wipe left" wipe the
wrong way was caught this way.

**Text** — 10 cross-platform font styles **+ imported .ttf/.otf fonts** (stored
on-device), size, colour, pill background with adjustable radius, **outline,
shadow strength, letter spacing, line height, alignment, italic/underline/
uppercase, opacity**, 9-position grid + free drag on the preview, **20 animations** grouped into
In / Loop / Kinetic (fade, slide, typewriter, karaoke, bounce, Ken Burns, neon,
zoom-in, rise, wipe-in, pop, drop-in, swing, blur-in, tracking-in, flip,
skew-in, per-letter wave) and **20 one-tap text looks** (TikTok white, Yellow
bar, Pink sticker, Mint chip, Headline split, News lower third, …).

**Motion** — **37 effects** in four families (Camera / Motion / Impact / Retro):
zoom pulse, heartbeat, shake, spin, glitch, flash-in, blur-in, VHS, zoom-out,
pan, tilt up/down, Ken Burns, colour pulse, sway, roll, float, breathe, jitter,
whip pan ←→, dolly in/out, tilt-shift, earthquake, orbit — plus **keyframes on
x/y/scale/rotation/opacity for every clip**.

**Audio**

- Layered music/SFX/voiceover with volume, fade in/out, per-clip mute
- **Reverb, echo and pitch** FX; named voice presets
- **Voice shaping** — bass / mid / treble EQ per clip + a one-tap "voice enhance"
- **Auto-ducking** — mark a clip (e.g. the voiceover) and every other audio clip
  dips under it, with a project-wide strength control
- **Mute / solo** per audio track, master gain
- RNNoise denoise, mic recording, local TTS, **extract audio** from video
- Beat detection → **beat markers drawn on the ruler** → split at every beat

**Export**

- **MP4 (H.264 + AAC via WebCodecs when the device exposes AAC encoding)**, **WebM (VP9/Opus)**, **animated GIF**,
  **PNG still**, **WAV (full stereo mix)**
- 24/30/60 fps, 1080p / 4K, quality ladder; per-device caps with an explanation
- Export settings are remembered per project
- Finished exports are kept in an on-device library with **inline preview**

**Editing workspace**

- Desktop tool shelf separates Media, Audio, Text, Stickers, Effects, Filters, Transitions, Captions and AI Studio while keeping the central preview, timeline and context-sensitive inspector in place
- Main clips and image/video overlays support horizontal and vertical mirroring; crop/framing, scale, position and rotation remain available in the inspector

**Media compatibility**

- Imports common video containers (MP4, MOV, M4V, WebM, MKV, AVI, 3GP, FLV, MPEG/TS variants and others), then probes for a real decoded frame instead of trusting the filename extension
- Container support is not codec support: MP4/MOV files may contain HEVC/H.265, which some browsers/WebViews cannot decode. The importer checks for a decoded frame and best-effort identifies common codec markers (HEVC, H.264, AV1, VP9, VP8); unsupported media is clearly flagged instead of silently added as a blank clip. The portable interchange target is MP4 with H.264 video and AAC audio
- Preview loads active video sources on demand, not every source in the project at once; preview compositing is capped at 30 fps and timeline React updates at 15 fps to reduce playback overhead

**Platform**

- **8 canvas formats** — 9:16, 4:5, 1:1, 16:9, 3:4, 4:3, 2:3, 21:9
- **Projects** — auto-saved to IndexedDB, thumbnails, rename/duplicate/delete
- **Media library** — videos/photos/music stored as blobs on-device
- **Templates** — 4 built-in + "Save as template" + shareable `.json` packs
- **Storage insight** — on-device usage meter and a "protect my media" persistent-
  storage request, so the browser cannot silently evict a project
- **Undo/redo** — 80-step history (`Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y`)
- **Keyboard** — `Space` play, `J/K/L` transport, `←/→` frame step (Shift = 1 s),
  `Home/End`, `S` split, `F` freeze, `Ctrl+D` duplicate, `Ctrl+wheel` timeline zoom
- **Offline** — PWA manifest + service worker; the editor never calls a server

## Architecture

```
src/mayocut/
  types.ts            data model (Project / MainClip / OverlayClip / MediaItem),
                      transitions, aspects, text looks, freeze & speed maths
  engine.ts           playback clock, canvas compositor (fit modes, CSS + pixel
                      grading, LUTs, 12 transitions, text engine, overlays,
                      chroma/mask/blend), WebAudio graph (voice EQ, ducking,
                      mute/solo), and four exporters (MP4/WebM/GIF/WAV/PNG)
  idb.ts              IndexedDB layer (media, blobs, projects, templates,
                      exports, LUTs, imported fonts)
  templates.ts        built-in template factories
  utils.ts            import pipeline, thumbnails, formatting
  components/
    ProjectsHome.tsx  home: projects / media library / template gallery / exports
    Editor.tsx        editor shell: layout, autosave, undo, export dialog
    Timeline.tsx      ruler, lanes, drag/trim/scrub interactions
    Inspector.tsx     right-hand property panel (context per clip type)

shell/                static SPA wrapper (home ⇄ editor) — the exact bundle
                      shipped inside the .exe and the .apk
desktop/              Electron main + preload + electron-builder config
android/              Capacitor Android project (committed; build artifacts ignored)
.github/workflows/distribute.yml   builds EXE + APK → GitHub Releases
```

**Playback engine.** A single timeline clock drives everything. Media elements
(`<video>`/`<audio>`) are glued to the clock each frame (drift-corrected seeks),
while the compositor draws the active frame(s) to a 1080p canvas — including
overlapping transition frames, per-clip `ctx.filter` chains, text and overlays.
Preview and export share the identical compositor, so WYSIWYG is exact.

**Export.** Four paths, all client-side:

- **MP4** — WebCodecs `VideoEncoder` (H.264) + `AudioEncoder` (AAC) muxed by
  `mp4-muxer`, with a ScriptProcessor bridge from the WebAudio graph.
- **WebM** — `canvas.captureStream()` + `MediaStreamAudioDestinationNode`
  → `MediaRecorder` (VP9/Opus). Works everywhere MediaRecorder exists.
- **GIF** — frame-stepped render into a 256-colour cube palette via `omggif`.
- **WAV / PNG** — `OfflineAudioContext` stereo mixdown / `canvas.toBlob`.

The browser video and GIF paths share the preview compositor, but encoding and
realtime playback limitations can still cause differences. Desktop also offers
an experimental native MP4 exporter with FFmpeg and FFprobe bundled in the
Windows x64 installer; see `docs/mayocut-engine-foundation.md`.

**The device as database.** All state lives in IndexedDB (`mayocut-db`):
`media` (items) + `blobs` (files), `projects`, `templates`, `exports`.
Closing the tab loses nothing; clearing site data is the only “delete all”.

## Editing engine (v0.9 foundation)

The goal is a reliable engine, not a hand-written video codec: decoding is done
by the platform (browser / Android / desktop), and MayoCut owns everything
around it.

### One timeline model

`src/mayocut/timeline-resolver.ts` is the single source of truth for "what is
on screen and in the speakers at time t". It is **pure** — no DOM, no
AudioContext, no React — so it can be tested in node against real project
fixtures, and so preview, export and the native ports cannot drift apart.

`resolveComposition(project, t)` returns:

| field           | meaning                                                                         |
| --------------- | ------------------------------------------------------------------------------- |
| `main`          | 1 layer, or 2 while a transition runs, each with `src`, `rate`, `alpha`, `gain` |
| `transition`    | kind, 0..1 progress, and both layers                                            |
| `overlays`      | live text / sticker / video / audio overlays with their local time              |
| `audioOverlays` | the audible subset (used by the mixer)                                          |
| `empty`         | nothing visible or audible — an explicit black gap                              |

`requiredMediaAt(project, t)` lists the media that must be loaded for that
instant; the transport pre-warms it.

### A playback engine that waits for frames

The transport no longer advances its clock blindly:

- `play()` calls `awaitFrameFor()` first, so the opening frame is decoded
  before time starts moving (bounded at 700 ms so a bad source cannot hang it).
- The render loop calls `visibleLayerReady()` each frame. If a visible clip has
  no decoded frame — typically right after a cut, split or effect forced a seek
  — the clock **holds** for up to 900 ms and keeps drawing the last good frame.
  Past that it gives up and plays on.
- `readinessFor()` / `shouldAdvanceClock()` encode those rules as pure
  functions with their own tests.

### An export engine on the same model

Export uses the same resolver, and captures only frames it has confirmed:

- `frameReadyAt(t)` seeks and waits for `seeked`/`loadeddata` before drawing.
- `renderFrameAt(t)` is the primitive for frame-stepped encoding.
- The GIF path now goes through `frameReadyAt` instead of racing the clock.

**Frame-stepped MP4 is now the default path** (Stage 2). `exportMP4Stepped`
walks the timeline one output frame at a time:

```
for f in 0..totalFrames:
  t = f / fps
  await frameReadyAt(t)   # seeks + waits for the decoder
  draw()
  encode(canvas, timestamp = f * frameDurationUs)
```

Wall-clock is irrelevant, so a slow phone produces the _same file_ as a fast
laptop — just later. No dropped frames, no half-seeked blanks, no audio drift.

Audio is rendered **offline and up front** (`renderOfflineAudioTrack` →
`scheduleOfflineAudio`), using `mainClipGain` from the resolver. That is why a
muted clip, a transition crossfade or an extracted-and-muted source sounds in
the file exactly as it does in the preview. The old real-time recorder sampled a
live audio graph and had no such guarantee.

Fallbacks, in order:

1. `exportMP4Stepped` — frame-accurate H.264 + AAC (needs WebCodecs).
2. `exportMP4` — real-time WebCodecs, still muxes audio.
3. `exportMedia` — real-time `MediaRecorder` (WebM).

Only the first is frame-accurate — but see below: WebM now has its own
frame-stepped path, for the browsers that cannot encode H.264.

### Frame-stepped WebM (Stage 3b)

Safari and Firefox have no H.264 _encoder_, so they used to fall all the way to
the real-time recorder and inherit its dropped frames. `exportWebmStepped` closes
that gap with the same loop shape as the MP4 path:

```
for f in 0..totalFrames:
  await frameReadyAt(f / fps)
  encode(canvas, timestamp = f * frameDurationUs)
```

- Video: WebCodecs `VideoEncoder` with VP9, falling back to VP8, then AV1.
  `pickVpCodec()` asks the platform via `isConfigSupported` and returns both the
  WebCodecs codec string and the Matroska `CodecID` the muxer needs — they are
  not the same string.
- Audio: Opus, fed from the **same** `renderOfflineAudioTrack()` PCM the MP4 path
  uses. Muting, crossfades and extracted-and-muted sources therefore sound
  identical in both containers.
- Opus is defined at 48 kHz, so if the offline render ever returns another rate
  the samples are resampled rather than mislabelled (a mislabelled rate plays
  back at the wrong speed).
- Same proxy rule: `useOriginalSources()` before capturing,
  `usePreviewSources()` in `finally`.

This added **one** dependency, `webm-muxer` (MIT, no runtime dependencies —
only `@types/*`). It is a container writer, not a codec: encoding is still done
by the platform. The audit asserts both facts so a future bump cannot quietly
drag in a GPL encoder.

**Choice order is MP4 first, WebM second.** A browser that can do both gets
H.264, because MP4 plays everywhere; a browser that cannot gets the same
frame-exactness in WebM rather than a degraded real-time capture.

### Measuring before promising (Stage 3)

Frame-stepping is _correct_, but correct is not the same as fast, and a phone is
not a laptop. Rather than guess, the export dialog measures:

- `measureThroughput(sampleFrames = 12)` renders a handful of real frames
  through the same encode path and times them. It runs against the live
  preview and restores the playhead afterwards.
- `recordThroughput()` turns that into frames/second; `planSteppedExport()`
  scales it by output pixel area to produce a time estimate.
- With no measurement the plan is still shown, but flagged `heuristic: true`
  and worded "roughly" — a documented 12 fps at 1080p guess, never presented
  as a measurement.
- `chooseStrategy()` keeps the accurate path until an export would take more
  than **6× real time**; only then does it prefer the real-time recorder. Below
  that, a slow-but-correct export beats a fast-but-wrong one.

The point is that "fast enough" is a claim about a specific device, so the app
makes the measurement instead of the README making the claim.

### Proxy media (Stage 3)

A 4K phone clip costs a full decode per seek. Proxies fix the scrubbing without
touching the output:

- `proxy.ts` (pure policy) decides _whether_ a proxy is worth building: source
  taller than 720p, or — when the height is unknown — a file over 80 MB.
  `proxySize()` computes an even-dimension 720p-class size for the same aspect.
- `proxy-build.ts` builds it using only the platform: a detached `<video>`
  decodes, a canvas downscales, `MediaRecorder` re-encodes to VP9/VP8 WebM.
  No library, no bundled codec. Any failure returns `null` and the original is
  used unchanged.
- Proxies are stored beside the original (`proxy_<mediaId>` in the existing
  `blobs` store — no schema migration) and built **after** import finishes, so
  they never delay the moment footage appears.
- **The one rule:** `sourceFor("export", …)` always returns the original.
  `exportMP4Stepped`, `exportMP4` and `exportMedia` each call
  `useOriginalSources()` before capturing and `usePreviewSources()` in their
  `finally`, so a low-resolution proxy cannot reach a delivered file. A proxy
  that fails to decode on preview falls back to the original rather than
  declaring the media unplayable.

### Platform split

The resolver and the Project JSON are the contract between platforms:

- **web** — TypeScript, `Engine` renders to canvas, WebAudio for sound.
- **Android / desktop (Electron)** — can run the same JSON through a native
  renderer; they are _not_ limited to what the browser exposes.

A native engine is a separate stage. Anything bundled for it needs its licences
reviewed (decoders are usually LGPL/GPL or patent-encumbered, unlike the
current stack, which uses only the platform's own decoders).

### What is NOT done yet

- A measurement on a real low-end phone. `measureThroughput` exists and the UI
  uses it, but no hardware run has been recorded — so no "fast enough" claim is
  made anywhere in this document.
- Safari/Firefox frame-stepped WebM is written but **untested on real Safari**;
  the audit checks the code path, not a device. Treat it as unproven until a
  Mac/iPad run confirms it.
- Proxy generation is best-effort and single-file; it does not yet run in a
  worker, so a large import queue can still warm the device.
- Real frames have never been decoded here. `fixtures/video/` (Stage 3f) gives
  the import and proxy POLICY real encoded files to chew on, but there is no
  headless browser in this environment: no frame decode, no MediaRecorder proxy,
  no encoded export has actually run. That is the next honest gap, and it needs
  a browser, not more node scripts.
- No native shell exists yet.
- The ducking curve is sampled at 60 Hz like the rest of the mix, which is
  finer than any audible fade but is not sample-accurate. A 250 ms ramp is
  smooth; a 5 ms one would not be.
- The per-pixel colour grade is still CPU JavaScript. It is 3–12× faster than it
  was (Stage 3g), but a stack of HSL + vignette + sharpen still costs ~37 ms for
  a 720p frame on this machine, which is over a 30 fps budget before drawing. A
  WebGL shader is the real answer and is not written.
- Interaction latency has not been measured on real hardware. The numbers in
  Stage 3g come from Node and happy-dom, which have no rasterisation and no real
  layout, so they are useful for finding and proving hot paths, not for
  predicting a device.
- The stock set is twelve generated assets, not a provider catalogue. It is
  deliberately small because it must work with no network; a real stock
  provider would be a licence and a download, not a code change.

### The notebook list (Stage 3c)

Six requests, six features, no new dependency. All of them are built from what
the platform already ships.

**1 + 2 — Audio effects, with proxies when absent.** `src/mayocut/audio-fx.ts`
holds sixteen one-tap effects (echo, reverb, room, stadium, cave, chipmunk,
deep, telephone, radio, lo-fi, robot, underwater, megaphone, whisper, vinyl) as
_pure recipes_ — a rate, a gain, a list of biquads, an optional delay, an
optional convolver length, an optional ring-mod frequency. A recipe can be
asserted on in node, which a hand-wired node graph cannot: "telephone" really is
band-limited, and "none" really is dry.

- `buildAudioFx(ctx, id)` wires a recipe into any `BaseAudioContext`, including
  an `OfflineAudioContext`. That is the whole point: **preview and export call
  the same function**, so an effect cannot sound different in the file.
- Reverb impulses are generated, not bundled: seeded deterministic noise, so an
  export matches the preview _and_ two exports of the same project match each
  other. (The old `makeImpulse` used `Math.random()`; it now delegates to this
  one.)
- Preview swaps effects only when the id actually changes — rebuilding every
  frame would click.
- Pitch effects change clip length, so `audioFxDurationScale()` exposes the
  factor and the offline scheduler uses the same rate for the source.

**3 — A library of stock pictures _and_ video.** `src/mayocut/stock.ts`
generates eleven assets on the device: green screen, blue screen, white and
black blanks, soft-blur and studio backdrops, paper texture, plus _video_
assets (light leak, bokeh drift, dust, countdown leader). Every one is a `draw`
function — pure maths over a canvas — so there is nothing to download and
nothing to license. A generated asset is stored in IndexedDB and enters the
timeline through the same pipeline as an imported file.

**4 — Stickers, including video stickers.** The emoji set now has tags, so
"fire" finds 🔥 and "money" finds 💰. Searching also reaches the stock assets,
so a _video_ sticker (a light leak, a dust drift) is one search away instead of a
hidden capability. A generated clip is placed full-frame with a Screen blend,
because a light leak sized like a photo is useless.

That was only half the job, and Stage 3e finishes it: see _Emoji are not
stickers_ below.

**5 — Adjustment graphs and curves.** `src/mayocut/curves.ts` implements RGB and
per-channel tone curves with **monotone** cubic interpolation
(Fritsch–Carlson), baked into a 256-entry LUT. The interpolation is not a
detail: a plain Catmull-Rom overshoots between close control points, and that
overshoot is the bright halo people use a curve to remove. The audit pins this
down with a control-point shape (`0, 0, 0, 0.1, 0.9`) where an unclamped spline
dips below black and the monotone one does not. `CurveEditor.tsx` is a real
draggable graph whose drawn line _is_ the LUT that gets applied.

**6 — Landscape ↔ portrait.** `rotateOrientation(dir)` turns the canvas _and_
carries the framing with it: every positioned overlay is rotated across the
diagonal (`x' = -s·y`, `y' = s·x`) rather than dumped at the centre. Rotating
only the canvas would silently re-frame everything the user had placed.

### HSL, and one audio mixer (Stage 3d)

**Per-range HSL.** `src/mayocut/hsl.ts` implements CapCut's HSL panel: eight
colour bands (red, orange, yellow, green, cyan, blue, purple, magenta), each
with a hue, saturation and luminance offset. Bands use **triangular falloff to
the neighbouring midpoints**, so a pixel halfway between red and orange gets
half of each. A hard cut at the band edge would put a visible seam through any
gradient — the audit pins this with a pixel 7° off green's centre and asserts it
is _partly_, not fully, desaturated.

Two deliberate limits: a band can rotate hue by at most **30°**, so red can
never be turned into blue; and fully desaturated pixels are skipped, because a
grey pixel has no meaningful hue to rotate. Hue runs before saturation and
luminance, so the result does not depend on how saturated the input already was.

**The audio mixer was duplicated, and it drifted.** `exportAudioWav` carried its
own copy of the mix logic — its own fades, its own solo rules, its own muted-clip
handling — while `scheduleOfflineAudio` served the MP4 and WebM exporters. Any
fix had to be made twice, and the second time was forgotten. Concretely: audio
effects, tone curves and **ducking** existed in the video exports and not in the
WAV.

Rather than patch the copy, the WAV export now renders through
`scheduleOfflineAudio`. There is one description of what the project sounds
like, and a change to the mix cannot land in one format only. Two things fell
out of that:

- Ducking is now applied offline (`this.duckFactor(...)` inside the shared
  scheduler), so music dips under a voiceover in the file exactly as it does on
  screen.
- `duckFactor` became public, because the offline scheduler is the second
  legitimate caller. It was already pure with respect to project state, so this
  exposes nothing that was not already deterministic.

A bug found by the new tests: `clampHsl` used `Math.min(100, NaN)`, which is
`NaN`, not `100`. A non-numeric slider read would have written `NaN` into the
project and then into every rendered frame. It now falls back to neutral.

### Emoji are not stickers (Stage 3e)

The sticker panel used to insert everything as a text overlay: emoji, shapes and
word stickers alike, all arriving with the same 150 px size and the same
`bounce` entrance. That looked fine in a screenshot and was wrong in three ways
at once. An emoji is a **Unicode character** — text, not art; it renders from the
device's emoji font, so it is razor-sharp at any size and carries no animation or
transparency of its own. A **sticker** is a drawn asset with its own entrance and
alpha. An **animated sticker** (CapCut's animated stickers, Telegram's WEBM
stickers) is a real clip with a duration and a loop. CapCut keeps all three apart
and so does `src/mayocut/sticker-kinds.ts`.

| kind      | what it is            | default entrance                                    | default size |
| --------- | --------------------- | --------------------------------------------------- | ------------ |
| `emoji`   | one Unicode character | `none` — characters do not wobble                   | 170          |
| `graphic` | drawn symbol / shape  | `pop` — a sticker with no entrance looks like a bug | 200          |
| `video`   | generated clip        | `none` — its movement _is_ the footage              | 260          |

The panel now shows the five category chips CapCut exposes (Emoji, Graphics,
Shapes, Text, Animated) with a one-line explanation of each, and every category
has assets — a chip that opens an empty grid is a lie.

The subtle part is naming. `isEmojiOverlay` decides "is this an emoji?" with
`\p{Extended_Pictographic}`, but it first strips the _decorators_ — ZWJ, the
variation selectors, skin-tone modifiers, regional indicators, enclosing keycap
— because `👍🏽` and `👨‍👩‍👧` are clusters, not single pictographs, and a bare
regex would reject them. Flags are checked before stripping, since the two
regional indicators that make `🇳🇬` are exactly what stripping removes.

Then comes the honest admission: **`⬅`, `✔`, `✳` and `〰` are
Extended_Pictographic.** A shape glyph and an emoji of the same code point are
indistinguishable from the character alone, so the inspector cannot guess what
the user meant. It does not guess: `OverlayClip.sticker` records the kind at the
moment of insertion, and `overlayLabel` reads it. A picked shape is named
"Sticker", a picked emoji "Emoji", and only text with no recorded kind falls back
to the glyph heuristic. The audit pins both sides of that — `patchFor` must stamp
the kind, and a `⬅` shape must label as "Sticker" even though the regex calls it
a pictograph.

### Real footage, at last (Stage 3f)

Everything above was verified against synthetic canvases and hand-built boxes.
That is fine for maths and useless for imports: it cannot tell you whether an
HEVC phone clip is recognised, whether a 4K file actually crosses the proxy
threshold, or whether a silent clip is mistaken for a broken one. So
`fixtures/video/` now holds seven genuine encoded files (2.8 MB total),
generated by `scripts/make-fixtures.sh` from an ffmpeg synthetic pattern — drawn,
never downloaded, so there is nothing to license and no network involved.

| fixture                  | what it exists to test                                    |
| ------------------------ | --------------------------------------------------------- |
| `h264-720p-2s.mp4`       | the baseline, with audio: must NOT want a proxy           |
| `hevc-1080p-2s.mp4`      | an iPhone-style `hvc1` clip: recognised, and proxied      |
| `h264-4k-1s.mp4`         | 3840×2160 → proxy at exactly 1280×720                     |
| `h264-vertical-2s.mp4`   | portrait: proxy sized by height (406×720), stays portrait |
| `silent-1080p-2s.mp4`    | a video track with no audio track must not read as broken |
| `vp9-720p-2s.webm`       | a non-MP4 container: sniffed correctly, never misparsed   |
| `fragmented-720p-2s.mp4` | timing lives in `moof`: must report "unreadable", not 0×0 |

`scripts/lib/mp4.mjs` walks the real box tree (`ftyp`/`moov`/`trak`/`stsd`,
32- and 64-bit sizes, largesize, `mvhd`/`tkhd`/`mdhd`) in plain node, so the
bench needs no browser. It then runs the **app's own** `detectVideoCodecHint`
and `shouldProxyVideo`/`proxySize`/`sourceFor` over those real bytes:
**27 assertions, all passing.**

Two things this found that synthetic tests never would:

- The "odd dimensions" fixture I first wrote was **not odd**. H.264 silently
  rounded 641×361 to 640×360, so the test guarding even-dimension proxy scaling
  was checking nothing. It has been replaced by the WebM and fragmented fixtures,
  which test real failure modes instead.
- The proxy threshold has no test at its boundary: mutating `h <= minSource` to
  `h < minSource` used to change nothing anywhere. The boundary is now pinned at
  720/721/722 px, and the rule is stated where it lives: a source must be more
  than one line taller than the proxy to be worth re-encoding at all.

What this still does **not** prove, and nothing here pretends otherwise: there is
no headless browser in this environment, so no real frame has been decoded, no
MediaRecorder proxy has been built, and no export has been encoded. The bench
checks container parsing and policy against real files; decoding remains the
browser's job and remains unverified here.

### Fonts, and making the preview actually play (Stage 3g)

**The font list was a dropdown of ten names you could not see.** A `<select>` can
list a font but cannot _show_ it, which is the only thing that matters when
choosing a face — "Condensed" means nothing until you see the letters. The
picker now renders every row in its own family, so the list is the preview.

The catalogue in `src/mayocut/fonts.ts` is 21 stacks, each ending in a generic
family so text is never rendered as a surprise serif. They are deliberately not
web fonts: downloading a face on first use would fail offline, flash the
fallback, and make an export differ from the preview. Every entry names a real
font on at least one platform and degrades to something legible on the rest.

**A bug fell out of this.** `fontCss()` only searched the ten built-in stacks, so
choosing an _imported_ font silently rendered the default family on the canvas
while the label said otherwise. The canvas now resolves through the project's
imported fonts, and the audit pins it: resolving an imported family must return
that family, not the default stack.

**And then the measurement changed the priority.** `scripts/perf-bench.mjs` times
the work a single edit event does — `JSON.stringify` for undo, the patch,
`commitState`, an autosave schedule — over projects of 3, 12 and 40 clips. It
came out at 0.1–0.6 ms, i.e. **not the problem**, which killed the optimisation I
had assumed was needed. What the bench found instead was the per-frame grade:

| pass, 1280×720 | before | after |
| -------------- | ------ | ----- |
| HSL, 1 band    | 279 ms | 20 ms |
| HSL, 4 bands   | 459 ms | 49 ms |
| vignette       | 70 ms  | 8 ms  |
| sharpen        | 20 ms  | 15 ms |
| full stack     | 115 ms | 37 ms |

At 279 ms per frame the HSL panel — which I shipped in the previous stage — was
a preview that could not play. The fixes are all "stop recomputing what is
constant": band deltas hoisted out of the pixel loop, the per-pixel object
allocation removed, the vignette's `Math.hypot` replaced by a separable distance
and a lookup table, the sharpen's buffer reused across frames, and the second
weight loop folded into the first.

**Guards, because a fast wrong answer is worse than a slow right one:**

- The audit compares `applyHsl` against a plain reference implementation written
  straight from the maths and requires **≤1/255** difference on one-, four- and
  eight-band sets. The optimised code reproduces the old output exactly.
- The vignette and full grade were diffed against the previous build the same
  way: max 1/255.
- A timing assertion fails if HSL regresses past 120 ms for a 720p frame. Putting
  the old implementation back turns it red at 410 ms, so this guard is real.

Honest limits: these are Node on this machine, not a phone, and there is no
rasterisation. The remaining "everything at once" cost of ~37 ms is per-pixel JS
arithmetic — the real fix is a WebGL shader, which is not written yet and is
therefore not claimed. On a low tier device the preview buffer is 960px rather
than 1280px, which cuts all of these by roughly 44%.

### Stalls, and work that survives a close (Stage 3h)

Two reports, and neither was what it looked like.

**"Video hangs and glitches when there is an effect or an overlay on top."** The
play loop asked, every frame, whether any active video was "not ready", and
stopped the clock while it waited. It counted two normal states as not-ready:
re-buffering mid-clip (`readyState < 2`, which a healthy clip does constantly)
and a seek in flight. The loop also _issues_ seeks, to correct drift — so under
load it would ask for a seek, see the seek, and pause everything, which on some
browsers cancels the pending seek. The condition then never cleared: a freeze at
the start, a resumed second, another freeze, and the clip dying near the end.

The rule now tells three genuinely different situations apart, in `playback.ts`:

| what is happening                    | before              | now                                                     |
| ------------------------------------ | ------------------- | ------------------------------------------------------- |
| the clip has never produced a frame  | hold                | hold — nothing can be shown                             |
| a seek we asked for is in flight     | hold                | hold, bounded by a 600 ms timer                         |
| a warm clip dips to `readyState < 2` | hold **everything** | keep playing: a stale frame for a few ms beats a freeze |
| the only clip cannot decode at all   | hold                | never hold; its audio still plays                       |

The transport only hard-stops when _every_ element on screen is cold, and the
playing drift tolerance went from 0.2 s to 0.3 s so ordinary jitter stops
triggering a corrective seek on every frame. Broken and cold are both tested.

**"Everything I imported disappears when I close the platform."** Not one bug —
three, all producing an empty library:

1. _Writes were never checked._ `await db.putMedia(...)` rejecting meant the item
   was not stored, but the failure was logged and a success toast shown anyway.
   An import now waits for each write, counts what actually landed, and names the
   files that did not.
2. _The last edits were never written._ Autosave debounced 1200 ms from the last
   edit, and the only flush was a React effect cleanup — which does not run when
   a phone kills a backgrounded tab. There is now a 6 s ceiling (so a long drag
   still reaches the disk), and `pagehide` / `visibilitychange` flush for the case
   React never gets to run. A failed save raises a banner with a retry and an
   export button, instead of vanishing into a console.
3. _Nothing told the user the store was at risk._ A refused `persist()` grant and
   a quota exhausted mid-import both looked like success. Large imports are now
   checked against free space _before_ the copy starts, and the reason a write
   failed is translated into something actionable (`persistence.ts`).

Worth stating plainly: **these fixes make loss unlikely and visible, not
impossible.** Browser storage is still best-effort and Safari in particular can
evict it. The honest answer for important work remains "export the pack".

**The player itself.** Sampling the timeline costs 0.014 ms, so the player was
not short of speed — it was short of control. It gained a frame grid (24/25/30/
50/60) with one-frame step buttons and arrow-key stepping on that grid, a
transport rate (0.25×/0.5×/1×/2×, also on J/K/L) because 0.25× is how you hear
whether a cut lands on the beat, and an in/out loop region (I/O) so a single
second can be watched until it is right.

**How this was verified, and one near miss.** Six mutations were introduced into
the new rules and the audit caught all six. The close-path test needed three
attempts: the first waited seven seconds and read the store (that tests the
debounce, not closing), the second clicked a control that did not exist and was
rescued by a mount-time autosave. Both **passed with the fix deleted**. The
version that shipped asserts the control exists, asserts that _no timer had
saved yet_ when the page closed, and reads back before the debounce could fire —
it fails when the `pagehide` listener is removed, which is the only property
worth having in such a test.

### Bigger libraries, and previews that tell the truth (Stage 3i)

The brief was "increase the stickers, make the filters a visible preview, more
emoji, and the same for effects and transitions — look up what people actually
use, not something plain".

**The filters were blank.** Not plain — blank. `FilterPreview` applied the CSS
filter to an empty absolutely-positioned div layered _over_ the artwork, so every
tile in the grid rendered as an unmodified grey square. The one thing the request
asked for was the one thing that was broken. The filter now wraps the picture,
and the picture shows skin tones and foliage, because those are what a colour
look actually changes.

**Filters: 42 → 54 looks, organised by what people search for.** The catalogue
moved to `looks.ts` and grew the looks that dominate the picks: Matcha, Dune
Light, the 2016 throwback, Dreamy Glow, Velocity, Green × Noise, Neon Photo,
Clean Girl, K-Drama, and film stocks by name — Portra 400, Fuji 400H, Cinestill
800T, Kodachrome, Bleach Bypass, Teal & Orange, Super 8, VHS 1998. There is a
search box that matches tags as well as names ("teal", "kdrama", "vhs").

Crucially a look is now more than a CSS filter. The ones that read as _finished_
carry a finish layer: a blend-mode tint a filter stack cannot reach, monochrome
grain (generated once, tiled, deterministic so preview and export agree), a
vignette, and for the tape/instant looks a burnt-in caption. The preview tile
renders that same data, and a test asserts tile and canvas agree — so the card
cannot show something the clip will not get.

**Renaming ids would have deleted people's grades.** Some ids changed
(`mono-high` → `monohigh`, `neon-night` → `neonphoto`, `golden` → `goldenhour`).
A saved project keeps its `filter` string; if no look answers to it, the clip
silently renders as Original. That is data loss dressed as a cosmetic rename, so
`LEGACY_LOOK_IDS` + `resolveLookId` map every old id onto the look that replaced
it, and both `presetCss` and `finishFor` resolve through it.

**Stickers: 93 → 267, and there was a whole second catalogue.** The editor's own
sticker panel already read `stickers.ts`; the Library panel rendered a local
40-emoji array with no graphics and no words. Two lists, one a third the size,
disagreeing about what a sticker is. Both read one catalogue now.

|               | before | after   |
| ------------- | ------ | ------- |
| emoji         | 43     | 147     |
| graphics      | 24     | 68      |
| word stickers | 14     | 40      |
| shapes        | 12     | 12      |
| **total**     | **93** | **267** |

All drawn from Unicode and primitives — no bundled art, no licence, no CDN, and
razor-sharp at any size because they are text layers.

**Transitions: 19 → 27, with a trending family that has its own renderers.** The
research says the most-copied transitions are flash cuts, glitch, spin, light
leaks, smooth/luma reveals and whip pans. Eight were added, and each is a
dedicated branch in `composeTransition` rather than falling through to the wipe —
because a card that promises a glitch and exports a rectangle reveal is worse
than not offering it. Each also got its own preview animation instead of the
shared fade.

**Effects: 27 → 36.** Added the ones creators ask for by name: Motion blur (a
smear along travel, not a soft-focus blur), Glow, Chromatic, Light rays, Speed
push, Beat zoom, Focus in, Drift up/down.

**What this cost.** Entry bundle 6,357,679 → 6,378,879 bytes (+0.3%) for 12 new
looks, 8 transitions, 9 effects and 174 stickers. Full-grade render time is
unchanged within noise (26.7 ms), because the finish layer only runs for looks
that declare one and the grain pattern is cached per context.

**Verification, and the two tests that were lying.** Audit 328 assertions, 0
failures; smoke-editor 71 checks; fixture-bench 27/0. Twelve mutations were
introduced and caught — but only after two gaps were closed:

- Deleting the `paintFinish` call from `drawMainItem` left every test green. The
  unit test proved `paintFinish` draws; nothing proved anyone _called_ it. There
  is now a wiring assertion. "The feature exists" and "the feature is on" are
  different claims.
- The smoke test found filter cards by exact title, so when the card title became
  "Apply the <name> look" it silently matched nothing and I nearly "fixed" it by
  loosening a threshold. It also drove the first `input[aria-label="Search
filters"]` it found, which was in a detached, never-rendered panel — a test of
  nothing. Both now target the connected element.

Honest limits: there is no browser in this environment, so nothing was verified
by looking at it. The tiles are asserted structurally (the artwork is inside the
filtered element, the data URI parses, the preview animations differ per card),
not pixel by pixel. Thresholds that were exact counts are now floors, so the
catalogue can keep growing without the suite crying wolf.

### Parity: the five gaps CapCut and Kdenlive had (Stage 4)

The brief was to close the feature gaps against CapCut and Kdenlive, so the list
was built from what those editors actually ship rather than from guesswork.

**Crop, zoom and rotate are geometry, not a filter.** `geometry.ts` holds a
`FrameGeometry` — an anchor (`ax`, `ay`), an optional crop, a zoom and a
rotation — and `coverSourceRect` turns it into the source rectangle to draw.
The order matters and is the whole maths: cover the frame first, shrink _one_
axis to the crop, divide by the zoom, then offset by the anchor and clamp. A
uniform zoom cannot change an aspect ratio, which is why crop is a separate
field and `fillZoomForCrop` supplies the extra zoom to fill the frame again.
The crop is applied at _every_ `paintFit` call site — three of them — because
before that it survived until the moment a clip was graded and then vanished.
`anchorFromDrag` inverts the drag so the picture follows the mouse rather than
running away from it, and a test walks the whole anchor/zoom space to prove the
source rectangle never escapes the image.

**Ripple edit, because deleting should not leave a hole.** `ripple.ts` is pure
and generic over the track type. Removing a clip closes the gap on the main
track and moves every later overlay back by the removed span — music that
started at 0:15 and covered the clip comes back to 0:10. Shift+Delete lifts
instead: the hole stays, and clips that straddle the cut are split, with
`sourceOffset` moved so the surviving piece keeps playing the same frames. A
clip trimmed under 50 ms (`MIN_KEEP`) is dropped rather than left as a sliver
nobody can grab.

**Scopes, so exposure is a measurement and not a guess.** `scopes.ts` builds a
histogram, an RGB waveform and a vectorscope from one readback, and
`readExposure` turns them into a sentence — clipped, crushed, flat or balanced.
The luma weights are Rec.601 (77/150/29) and the histogram records per-channel
counts, so a pure red that clips only on R is caught; a luma-only histogram
would call it fine.

**Adjustment layers grade what is underneath them.** A band is an
`OverlayClip` of kind `"adjustment"` on its own "Adjustment" track, carrying a
grade (the same `FilterAdjust` every clip uses) and optionally a look. The
important part is _where_ it is drawn: after the main track, before the overlay
loop, and skipped by that loop. A band has no picture of its own, so drawing it
as an overlay would put the grade on top of the text it is supposed to be
grading. It ramps in and out over 250 ms so it can be eased across a scene
change, and it is not capped at 1280 px during an export — capping there would
ship a soft band in a 1080p render.

**Normalisation measures, then tells you the number.** `loudness.ts` estimates
LUFS with a K-weighting approximation, 400 ms blocks at 75 % overlap and the
two-stage −70 dB / relative gate, so a quiet passage cannot drag the measurement
down. It offers TikTok/YouTube (−14), podcast (−16) and EBU R128 broadcast
(−23), clamps the gain to ±24 dB, and warns when the corrected peak would land
above −0.1 dBFS. The gain is a linear multiplier that is deliberately allowed to
exceed 1: clamping it at 1 turned every "turn this up" into a silent no-op that
still reported +11.7 dB. That bug was found by a test asserting the audio
actually got louder, not by the code looking wrong.

Honest limits: there is no browser and no canvas backend in this environment, so
the band's _pixels_ are not verified. What is verified is the arithmetic
(geometry, ripple spans, LUFS, scope counts), the wiring (the band is drawn
outside the overlay loop, the crop reaches all three call sites), and that a
crop and a band survive a project round trip. The per-frame cost of a heavy
grade is unchanged at ~39 ms for a 1280×720 buffer — that is pre-existing
`gradePixels` cost, measured, not something these features introduced, and it
remains the thing to fix before calling grading smooth on a phone.

### Making the grade pass faster without changing a pixel (Stage 5)

Stage 4 shipped with one measured number left on the table: a heavy grade cost
~39 ms per 1280×720 frame, which is more than a 30 fps budget. This is what
carried that cost, and what happened when it was attacked.

Measuring first paid off twice. The vignette ramp was rebuilt inside
`gradePixels` on every frame — 1025 entries of a `**` power. Caching it looked
like the obvious win and bought **nothing**, because 1025 iterations is noise
against 921,600 pixels. The real cost was the `Math.sqrt` per pixel, which the
cache did not touch. The lesson is the usual one: the loop you can see is
rarely the loop that costs.

Three changes survived:

1. **The vignette no longer takes a square root per pixel.** `dx²` is constant
   per column and `dy²` constant per row, so `r²` is an addition, and the only
   sqrt left is the ramp lookup. The clear centre is `r < 0.55`, i.e.
   `r² < 0.3025`, which covers a rectangle — so whole rows and columns are
   dismissed with a comparison instead of a root. **36 % faster.**
2. **temp/tint has its own loop.** Split-tone was `if (split > 0)` _inside_ the
   per-pixel loop, so every frame paid that branch 921,600 times for a setting
   that never changes mid-frame. Hoisting it out: **36 % faster** for
   temperature and tint, **12 %** for split-tone.
3. **One branch instead of two `Math.max`** in the split-tone weight, since at
   most one of the two can be non-zero.

Everything else was measured and left alone. Sharpen (~11 ms) is untouched:
the unsharp mask needs the four neighbours of every pixel, so the same
technique does not apply, and it was already optimised in an earlier stage.
The whole pass went **34 ms → 29 ms** for the every-effect-at-once case.

**The constraint was bit-identical output, not "close enough".** A colour
regression that nobody can see in a diff is exactly the kind that ships, so the
optimised code was diffed against the original across eleven grade
combinations, and the audit now pins **golden pixel values captured from the
pre-optimisation implementation**. One real bug came out of that: caching `dx²`
in a `Float32Array` rounded the values enough to shift the ramp index and move
six pixels by one level. It is `Float64Array` now, and a test fails if it
changes back.

Honest limit: the case with _every_ effect on is still ~29 ms, which is under
30 fps but not comfortably. Sharpen is the remaining cost and it needs a
different approach (a separable two-pass blur); it has not been done.

### Keyframe easing, and a graph to draw it on (Stage 6)

Surveying what was actually missing rather than what was mis-documented turned
up one clear gap: **every keyframe interpolated linearly**. CapCut ships a
Bezier graph editor and Kdenlive has per-keyframe interpolation modes, so this
was the one place the editor was strictly less expressive than both.

**The curve belongs to the outgoing keyframe.** That is how both of those
editors model it, and it is not the obvious choice: the tempting alternative is
to store the ease on the _pair_, which then has two owners and no way to say
"ease into the third keyframe but leave the second alone". A keyframe now
carries the ease that governs the segment after it.

**Absent means linear, which is what makes this safe.** Every project saved
before easing existed has no `ease` field, so it interpolates exactly as it did
— that case is a test, not a hope.

The curves are CSS-style cubic Beziers solved the way the browser solves
`cubic-bezier()`, by Newton-Raphson with a **bisection fallback**. The fallback
is not decoration: a control point at `x1 = x2 = 0` gives a zero derivative at
`t = 0`, which is precisely the shape a "snap" preset has, and a naive Newton
loop divides by ~0 there and returns nonsense. One real assertion caught me
getting this backwards — I asserted the flat-start curve _lags_ linear when in
fact it _leads_ it (with both x-handles at 0, the time axis is `x = t³`). The
test was wrong; the maths was right.

`hold` is deliberately not a Bezier. It is the discrete/stepped mode, where the
value stays put and then jumps. A step function is not expressible as a smooth
cubic, and drawing a steep curve while behaving like a step would make the graph
lie about what plays.

**The editor is a graph, not a dropdown.** Handles drag on the curve, and the
plot is drawn from the same `sampleEase` the renderer calls, so the shape on
screen is the shape that plays. Because a pointer drag is not usable by
everyone, the four control-point numbers are editable inputs and every preset is
a button — the drag is a convenience, not the only way in.

**The bug this was built to avoid, and then hit anyway.** Duplicating a clip and
splitting one both rebuilt keyframes by hand as `{ at, v }`, which silently
drops any field added later. Easing is exactly that kind of field. Both paths
now go through one `cloneKeyframe`, and — this is the part that mattered — the
first test for it was a regex over the source, and it **survived a mutation that
deleted the ease copy entirely**. A regex cannot catch a clone that drops a
field. Replaced with a behavioural test that duplicates a real clip through the
engine and asserts the ease, the control points, and that the copy does not
share the original's Bezier object; all three mutations are now caught.

Honest limits: this is the motion track only. Easing applies to the keyframed
transform/opacity values, not to speed curves, audio levels or grade sliders —
those have their own controls and were not touched. The graph draws one segment
at a time, so a long animation is eased keyframe by keyed keyframe rather than
in a single multi-point curve editor.

### "Invalid timeline time", and why it killed the app (Stage 7)

Reported from a phone: opening a project showed **"⚠ Mayobuild Studio failed to
start — RangeError: Invalid timeline time"** and nothing else. Importing _before_
opening a project worked; importing _inside_ one did not.

**Both symptoms had one cause.** `projectDuration()` maxes over every overlay
and audio clip as well as the main track. `mainClipDuration` had been hardened
against NaN in an earlier stage, but the overlay path was raw: one clip with a
non-finite `start` or `duration` made the whole project duration `NaN`. Then

```
this.t = Math.max(0, Math.min(this.duration(), t));   // Math.min(NaN, t) = NaN
```

and the clamp helpers do **not** reject a non-finite bound — `Math.max(0, NaN)`
is `NaN`, not `0`. So the playhead became `NaN` permanently, `sampleTimeline`
threw `RangeError("Invalid timeline time")` on every frame, and the throw
propagated out of the draw loop into the error boundary, which replaced the
editor with a full-screen failure. The corruption was **persisted**, so it
happened again on every launch.

That also explains the import asymmetry exactly: importing inside a project
calls `engine.setMedia(...)` and then `draw()`, which goes through the poisoned
clock. Importing before a project exists never touches the engine.

**Four changes, because one was not enough:**

1. `projectDuration()` treats a non-finite clip field as a clip of no length
   instead of letting it poison the sum.
2. `Engine.seek()` clamps against a guaranteed-finite limit, and treats a
   non-finite _request_ as 0. `Math.max`/`Math.min` cannot be trusted to
   sanitise anything.
3. `repairProject()` repairs a project **when it is loaded**, and the editor
   saves the repair back. Runtime clamping alone rescues nobody whose project is
   already broken on disk. The policy is conservative: a broken number is
   repaired to a harmless default, and **nothing is deleted** — a clip with a
   bad start becomes a clip at 0, which the user can see and fix, rather than
   silently vanishing. It returns the list of repairs, so the user is told
   rather than quietly having their work rewritten.
4. The shell's startup overlay no longer hijacks a running app. It used to
   append a full-screen `inset:0; z-index:99999` panel on **any** window error
   for the whole lifetime of the process — so a recoverable error long after
   startup buried the editor behind "failed to start" with no way out. It now
   only takes the screen when the app has not rendered yet; otherwise it shows a
   dismissible bar and the user keeps their app.

The bug was reproduced headlessly before and after: on the old code,
`seek(2)` with a NaN duration throws exactly `RangeError: Invalid timeline time`
from `seek` → `syncElements` → `sampleTimeline`; on the new code it lands on 0
and the frame draws.

**A testing lesson worth recording.** The first version of these tests asserted
only that the duration was _finite_. Two mutations survived — including the
original bug — because `0` is finite, and the guards had collapsed the project
to nothing rather than crashing. Asserting the **exact** duration (4 s, from a
4 s main clip) turned them into real tests. A test that accepts "did not crash"
will happily accept "threw the whole edit away".

One line remains **untested and deliberately kept**: the final
`Number.isFinite(end) ? end : 0` in `projectDuration` is unreachable through the
per-clip guards, and no mutation of the suite can reach it. It stays as defence
in depth, with a comment saying so, because the cost of being wrong here is the
whole app failing to start.

### The multi-point property graph, and per-property curves (Stage 8)

The previous stage shipped keyframe easing and named its own limits: easing
covered keyframed transform/opacity only, not speed curves, audio levels or
grade sliders, and the graph drew one segment at a time. This closes those.

**The blocker was the data model, not the editor.** A `Keyframe` stores a full
`AnimValues` snapshot — x, y, scale, rotation and opacity at one instant. One
graph over that can only ever describe one mixed value; the five properties move
together or not at all. No amount of editor work fixes that. So the keyframe
model stayed (it is the right shape for "the whole clip does this here") and a
second container was added: `propCurves`, one curve per property, any number of
points, in clip-local time.

It is deliberately **not** called `curves` — that name is already the RGB
tone-curve set on `MainClip`, and the first attempt to reuse it collided
immediately. `PropCurves` is a record of property id → points.

**Nine properties, each independent**: opacity, scale, rotation, position x and
y, volume, brightness, contrast, saturation. That covers the three areas the
previous stage listed as missing — audio levels and grade sliders now animate,
and speed curves already had their own editor.

Two design rules worth stating:

- **The plot is the renderer.** The graph draws from `propValueAt`, the exact
  function the engine calls, and an assertion checks that the engine has not
  grown a second interpolation. A graph that draws something the clip does not
  do is worse than no graph.
- **No curve means the clip's own value.** Adding the editor changes no existing
  project, which is asserted rather than assumed.

Interpolation reuses `curves.ts` (the monotone cubic already used for tone
curves) rather than a second spline implementation: a property curve is a tone
curve whose x axis is time.

**A real bug found by the tests, not by reading.** `duplicateMainClip` spreads
the clip (`{ ...src }`), which copies the _reference_ to the curve object — so a
duplicated clip shared its curves with the original and dragging a point on the
copy silently moved the original. This is the third time a clone path has
dropped or shared a nested field, so all three clone sites (duplicate, and both
halves of a split) now go through one `clonePropCurves`. The test asserts the
copy is deep, not just present.

Also fixed while reading the audio path, and unrelated to the graph:
**`mainClipGain` clamped volume to 1**, so a loudness-normalised clip (gain > 1)
played at unity in the editor while the export mixer applied the real gain — the
same clip was audibly louder in the exported file than in the preview. Volume is
a linear multiplier that may exceed 1; only 0 is a floor.

Honest limits: speed curves are not unified into this graph — they already have
a dedicated editor with presets, and moving them would be churn for no gain.
Curves are per clip, not per track. There is still no headless rasteriser here,
so what is verified is the values, the wiring and the persistence, not pixels.

### Making the curves actually reach the screen (Stage 9)

The previous stage shipped the per-property graph and said what it had not
verified. Reviewing that claim honestly turned up **three wiring gaps** — each
one a feature that looked finished:

1. **The pixel-grade path ignored grade curves.** `drawMainItem` built a
   `filterSource` with the curved brightness/contrast/saturation and gave it to
   the CSS filter, but handed `drawMainGrade` the _raw_ clip — and
   `gradePixels` reads `c.adjust` directly. So on any clip that also had a
   temperature, sharpen or vignette grade, an animated brightness was applied at
   the start of the clip and then froze. The CSS path animated, the pixel path
   did not, and which one you got depended on an unrelated setting.
2. **Overlays ignored curves entirely.** The curve handling was only in the
   main-track draw. A curve drawn on a text or sticker clip was stored, plotted
   by the graph, and never applied — the worst failure mode, because the editor
   showed a curve that did nothing.
3. **Overlay scale would have snapped stickers to one size.** An overlay's
   `scale` is a _fraction of the frame_ (a sticker is 0.5, not 1), so assigning
   a curve's absolute value would have resized every sticker the moment a curve
   was added. It is a multiplier on the clip's own scale, and that is now
   asserted with values where multiply and replace give different answers —
   the first version of the test used `own == anim.scale`, where both are
   identical, and a mutation survived it.

The overlay logic moved out of the renderer into `applyOverlayCurves`, because
the assertions that matter are about numbers, not about which function calls
what. A source regex can confirm a call exists; it cannot show the value is
right.

Honest limits, unchanged: there is still no rasteriser in this environment, so
what is verified is the arithmetic and the wiring — the plot is drawn from the
same `propValueAt` the renderer calls, and both now reach every draw path, but
no pixel has been looked at. Speed curves remain in their own editor rather than
this graph, and curves are per clip rather than per track.

### A real rasteriser, and a claim of mine it disproved (Stage 10)

Every stage until now ended with the same caveat: _no rasteriser in this
environment, so the wiring is asserted but no pixel has been looked at._ That
caveat was hiding something.

`@napi-rs/canvas` is a Skia-backed canvas that runs in plain node, so the engine
can be driven exactly as the browser drives it and the output inspected.
`scripts/pixel-render.mjs` renders solid-colour sources through the real
`Engine.draw()` and asserts the numbers that come out: a grey frame is grey, an
opacity curve darkens it, a brightness curve moves it to the value the curve's
own arithmetic predicts, a scale curve resizes the picture, and an overlay fades
on its own track without touching the main one.

**The first thing it did was disprove a bug I had "fixed" a stage earlier.** I
had claimed that `drawMainGrade` being handed the raw clip meant an animated
brightness froze whenever a pixel grade was present, and changed the call to
pass a curved clip. The rasteriser showed `gradePixels` only ever reads
temperature, tint, split-tone, sharpen and vignette — it has never read
brightness, contrast or saturation. Those go through `ctx.filter`, which is
assigned _before_ the graded/ungraded branch, so both paths already had them.
The change was a no-op and the regression it described did not exist.

That is now corrected in the code, in the audit (which asserts the true reason
instead), and here. A wrong explanation in a comment is worse than no comment:
it sends the next reader to fix something that is not broken.

**Why the pixel tests needed their own mutation run.** The first version of the
brightness check only asked _"is the end brighter than the start"_ — and a
mutation that dropped the curve from the pixel path still passed, because the
CSS filter path applies brightness too, so the picture moved either way. The
check now asserts the **absolute** value the curve's arithmetic predicts, and a
deliberate double-application (255-clipped) fails it.

This runs in CI after the audit, installing the native module with
`--no-save` so a checkout without it still runs everything else.

Caveat this does _not_ remove: there is still no **browser**. Transitions,
text layout, video decode and the export pipeline remain unverified at the pixel
level, because they need a real media stack rather than a canvas.

### Why video would not play on a phone (Stage 11)

The report: _"it prepares videos almost every change … mainly in filters … and
still prepares the same video even if it just finished playing it … video doesn't
play or the phone form can't carry it."_ Three causes, all measured rather than
guessed.

**1. A pixel grade costs more than the whole frame budget.** The preview has two
kinds of grade. Brightness, contrast and saturation go through `ctx.filter`, which
is done by the compositor and is effectively free. Temperature, tint, split-tone,
vignette and sharpen are done _in JavaScript_: the frame is read back with
`getImageData`, walked per pixel, and written back. Measured on 1280×720:

| path                             | ms/frame |
| -------------------------------- | -------- |
| no grade                         | 0.1      |
| CSS-only grade                   | 0.1      |
| temperature (one per-pixel loop) | **10.6** |
| temperature + vignette + sharpen | **27.5** |

At 30 fps a frame has 33 ms _in total_ for decode, draw, overlays and the grade.
A pixel grade ate most or all of it on this fast laptop, so on a phone it overran
every frame — which is exactly what "video doesn't play, mainly in filters"
describes. **This is why the symptom was concentrated in filters.**

**2. The grade buffer ignored the device.** The buffer was hard-coded to 1280 px
no matter what the device could show. A low-tier phone (`previewMaxSide` 960)
therefore graded 78% more pixels than it ever displayed, and paid for the readback
on all of them. The buffer now goes through `gradeScale()`, which follows the same
cap the rest of the preview uses and cuts a further 40% for the expensive
(vignette/sharpen) half of the pass. Export is untouched: `previewMaxSide` is 0
while exporting, and `gradeScale` always returns 1 there.

Measured after the change, same laptop and same project: temperature on a capped
device **30.7 → 7.4 ms**, heavy grade **24.0 → 6.2 ms**. Back inside a 30 fps
budget with room to spare, on hardware several times faster than a phone — which
is why the reduction had to be this large.

**3. Looping re-decoded the clip it had just played.** `loop` is on by default, so
reaching the end seeked every element back to zero. That is unavoidable — but it
was issued as a generic drift correction, indistinguishable from a stall, so the
transport treated the wrap as dropped frames. It now goes through an explicit
`rewindElements()` that reuses `seekEl`, so the wrap sets the same in-flight latch
as every other seek. The full decode after a loop is inherent to `<video>`; what
was wrong was that it looked like a failure, and that it was not the only cost.

**What this does not claim.** The laptop layout (only the picture area surviving)
was **not reproduced**: there is no browser in this environment, and layout needs
one. What the code shows is that the mobile breakpoint is
`(max-width: 767px), (max-height: 500px)` — it is triggered by a _short window_ as
well as a narrow one, so a small laptop window gets the phone layout, which drops
the media and inspector panels and keeps only preview, transport, timeline and the
bottom bar. That is a plausible route to "only the aspect area is left", but it is
a hypothesis, not a measurement, and it is not logged as fixed.

### Reverse and mirror: what exists, and what does not (Stage 12)

Asked directly: _"it doesnt have reverse, mirror or does it"_. It has both, but
neither had a pixel-level test, so this stage added them — and the exercise was
worth it, because the first version of the mirror test was worthless.

**Where they are.** Select a clip, then the inspector:

| feature        | control                                 | section                                                     |
| -------------- | --------------------------------------- | ----------------------------------------------------------- |
| play backwards | "Play backwards" checkbox               | Speed & direction                                           |
| mirror         | "↔ Flip horizontal" / "↕ Flip vertical" | Motion & keyframes (main) / Transform & keyframes (overlay) |

On a phone the same panel is behind **Tune** in the bottom bar, then the **Anim**
tab. It is easy to miss: `reverse` sits under _Speed_, not _Motion_, and the
flips sit at the very bottom of the keyframe section.

**Both were verified against real pixels**, not just against their own code, by
rendering an asymmetric source (red left half, blue right half, green top strip)
through `Engine.draw()`:

- `flipX` swaps the halves; `flipY` moves the strip to the bottom.
- An overlay flips **in place** — about its own centre, not the frame's. That is
  the correct behaviour, but it means an overlay that happens to be a solid
  colour looks untouched when mirrored.
- `reverse` maps clip time to source time as `out - x`, so a reversed clip starts
  at its out-point, ends at its in-point, and its middle is the middle frame.
  **It is frame-stepped, not streamed**: the element is held paused and re-seeked
  every frame, which is why its audio is muted. That is a real limitation — a
  long reversed clip will be more expensive to scrub than a forward one.

**The honest gaps.**

- **A reversed clip has no working audio.** Muting is not a bug being hidden;
  browsers cannot play a media element backwards, so the video is re-seeked and
  the sound is dropped rather than left running forwards against a backwards
  picture.
- **Only main-track clips can be reversed.** `OverlayClip` has no `reverse` field
  at all, so the inspector offers it for the main track and not for overlays.
  Mirroring, by contrast, works on both.

**The test that passed for the wrong reason.** The first overlay-mirror test used
the harness's default solid-red overlay. Mirroring a solid colour changes
nothing, so the test could not fail — and when the mutation run said so, the
first suspicion was the engine. It was not: the _harness_ imports the pre-built
`.diag/b-*.mjs` bundles, so mutating `src/` and re-running proves nothing unless
`scripts/audit-build.mjs --no-run` regenerates them first. Both mistakes are now
written down here; the overlay test now uses an asymmetric source and asserts the
halves actually swap.

### Reversed clips that keep their sound, on the phone too (Stage 13)

The previous stage ended by admitting two limits: a reversed clip is silent, and
overlays cannot be reversed at all. The answer was "browsers can't play a video
backwards", which is true — but this ships as an **APK and an EXE**, so a browser
limitation is only the end of the conversation if no other route exists. There
was one, and it needed no native code.

**The trick.** A reversed clip needs the source read backwards. An `AudioBuffer`
is just samples in memory, so reverse the SAMPLES once and play the result
forwards. Same engine, same sample rate, no seeking, and it behaves identically
in Android WebView, iOS Safari, Electron and a desktop browser. `reverse-audio.ts`
holds the part that can be wrong without a speaker: which slice of the source to
flip, and how to flip it. The engine's offline mixer schedules the result, so the
MP4, the WebM and the WAV export all get it from one place.

**Measured, not asserted.** The desktop exporter's new test encodes a clip that is
red for its first second and blue for its second, with a tone rising 300→900 Hz,
then exports it twice:

|          | picture starts | picture ends | pitch starts | pitch ends  |
| -------- | -------------- | ------------ | ------------ | ----------- |
| forward  | red            | blue         | ~175 Hz      | ~509 Hz     |
| reversed | **blue**       | **red**      | **~591 Hz**  | **~259 Hz** |

Both the picture and the sound run backwards. Dropping `reverse` from the video
chain, or `areverse` from the audio chain, each makes the test fail.

**The desktop exporter no longer refuses.** `validateProject` used to throw on
`c.reverse`, so a desktop user with one reversed clip was pushed to the slower web
exporter. FFmpeg genuinely can play a file backwards, so the Electron path now
uses `reverse` (video) and `areverse` (audio) and renders it natively.

**Overlays can be reversed too.** `OverlayClip` gained a `reverse` field, the
inspector offers it for video overlays, the resolver mirrors the source position
(`overlaySourceTime`), the renderer frame-steps the picture like the main track,
and the mixer reads mirrored samples for its sound.

**What is still not possible.** A reversed clip is silent **on a speed ramp or a
speed curve**. Constant speed is fine — the reversed buffer is simply played at
that rate — but a _changing_ rate would need the samples resampled along the
curve, and getting that wrong drifts the sound away from the picture. Silence is
the honest failure. The inspector label says so; it used to claim the audio was
always muted, which is no longer true.

**And a CI gap this exposed.** `tests/native-export.test.cjs` had never run in
CI. The one exporter that can render backwards audio was untested in the pipeline,
so its absence would only ever have been found by a user. It now runs on every
push that touches it, against a pinned real ffmpeg.

### Cuts that blink, and the overlay that made the preview stutter (Stage 14)

Three complaints, and only two of them were the same bug.

**1. "It shows a mini black screen instead of seamlessly."** This one is real and
the cause is small. `draw()` clears the canvas to the project background at the
top of every frame. `drawMainItem` returns without painting anything when the
incoming clip's decoder has not produced its first frame yet — which is exactly
the state at every cut. So the gap between "clip A finished" and "clip B has a
frame" showed whatever was painted underneath: the background. On a phone that
gap is several frames.

The fix is what every editor already does: **hold the last frame that contained
main-track picture** while the next one catches up. It is bounded to 250 ms, so a
real stall still looks like a stall instead of a frozen picture. The pixel test
paints the project background bright green: if the background can be seen at the
cut, no picture was drawn, and the test fails.

**2. "Why does preparing video show almost every time I add an overlay?"** This
is not the cost of decoding two streams. The engine keeps **one** media element
per source (`els` is keyed by `mediaId`), and both the main-track branch and the
overlay branch seek that element to their own idea of the current frame. Two
owners, two competing seeks per frame, neither completing — so the browser
reports a never-ready element and the transport buffers.

Using the _same_ video as an overlay was therefore guaranteed to stutter, no
matter how fast the device. The main track now owns the element and the overlay
does not seek it. A genuinely different source is a separate decoder and is
unaffected.

**3. "Preparing video" when only the speed changes.** I could not reproduce this
one, and I am not going to claim a fix I cannot demonstrate. What I did find by
reading the paths: the transport waits on `videosAwaitingFrame()`, which returns
every on-screen video that is seeking _or_ not ready, and `requestVideoLoad` puts
a 45-second watchdog on any load. Both are correct for a clip on screen. Neither
distinguishes a decoder that is loading for a clip nobody is looking at. My first
attempt at a fix for this was a **no-op dressed up as a change** (it passed
`onScreen: true` unconditionally), so I reverted it rather than ship a fake. The
real fix needs a per-clip rather than per-media notion of ownership, which is a
larger change than this one.

**On after effects:** the catalogue already had 36 effects with real
implementations — 28 as transforms, and 8 (`glitch`, `flash-in`, `blur-in`,
`vhs`, `pulse-color`, `motion-blur`, `glow`, `light-rays`) through the colour and
blur paths. I checked this by cross-referencing every id against the code that
renders it, because a catalogue entry with no renderer would be worse than not
having it. Nothing was added this stage: guessing at what "after effects" means
would produce exactly the kind of names-without-implementations the audit exists
to prevent.

### A UI pass that fixed only what was broken (Stage 15)

The request was explicit: fix the places that are wrong, not everything. So this
stage is an investigation with five findings, not a restyle. The full table with
evidence is in `docs-mayocut-ui-findings.md`; the short version:

| #   | Problem                                                   | Why it was wrong                                                                                                                                                       |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Text **align** did nothing                                | The buttons stored `align`; `engine.ts` never read it. Every line was drawn centred.                                                                                   |
| 2   | Phone bottom bar had **two buttons doing the same thing** | "Media" and "Add" both opened the Library drawer. A comment in the code admitted it.                                                                                   |
| 3   | Phone Library had **two nested scroll containers**        | The drawer wrapped Library in `overflow-y-auto overscroll-contain`, and Library has its own scroller. Nested scrollers swallow the touch at the end of the inner list. |
| 4   | **Dead inspector tabs**                                   | An audio clip was still offered Video / Speed / Anim / Adjust, none of which exist for it — each tap produced a "No X settings" toast.                                 |
| 5   | Rail "Adjust" **duplicated the inspector's sliders**      | Ten grade sliders in two places with their own defaults, one of them behind a rail entry.                                                                              |

**The align bug was the worst kind of incomplete.** The control stored a value,
the preview ignored it, and the button still showed itself as active — so the
editor silently disagreed with the user. Two things made it hard to see: the
canvas runs in `textAlign = "center"` mode, so drawing a line at `0` centres it
either way (moving the start point alone changes nothing), and the underline was
drawn from `-w / 2` regardless. Both are fixed, and the pixel test measures the
short line's right edge under all three settings — `1040 / 1040 / 1040` with the
bug, and three distinct values now.

**What was deliberately NOT changed.** Three surfaces were inspected and left
alone because they were already correct: the Effects panel (one dropdown plus the
Library tab, which is the right split), the Scopes panel (its own rail entry is
justified — nothing else shows them), and the inspector's section anchors (every
tab resolves for every clip type it is offered on). Speed curves still are not in
the property graph, and "preparing video on speed change" is still unreproduced;
both are real gaps but neither is a layout problem, and pretending otherwise
would be the padding this stage exists to avoid.

**A test that had been passing for the wrong reason.** `smoke-editor.mjs` looked
for a rail entry titled "Adjust" to reach the scopes. Renaming the entry to
"Scopes" made the check fail — and it turned out the selector had been finding
the _old_ entry only by name, so it silently verified nothing once the name was
right. It now asserts the entry exists and then the scope buttons, separately.

### A note on the error messages

Several messages used to tell the user to switch to Chrome/Edge or to convert
their file with another app. That is not a fix, so they were rewritten to state
what is _not possible on this device_ and what still is — for example an
undecodable HEVC clip now says its audio and captions still work and the export
can still carry the sound, instead of recommending a converter. The audit fails
if "Chrome/Edge" or "convert it to" reappears in user-facing strings.

## AI policy

By design the editor has **no dependency on AI or on the network**:
no feature is gated behind a model, a cloud call or an account. The
“AI Studio” (Stage 5 — automatic captions, background removal, smart edits)
will be an _assistive_ module that is off by default and can be turned off
without losing any capability. The Mayobuild platform's own database (if any
is attached to the wider platform) is never used for editing state.

## Testing & verification

Green builds are not proof the app works, so the editor is verified three ways
(all wired into `.github/workflows/audit.yml`):

```bash
npx tsc --noEmit -p tsconfig.json     # types
npx eslint src/mayocut                # lint (0 errors)
node .diag/audit.mjs                  # 283 pure-logic assertions

npm run build:shell
node scripts/smoke-shell.mjs /        # bundle boots + renders the landing page
node scripts/smoke-shell.mjs /mayocut # …and the MayoCut home
node scripts/smoke-editor.mjs         # the EDITOR mounts with a seeded project
node scripts/fixture-bench.mjs        # real encoded clips: container + proxy policy
node scripts/perf-bench.mjs           # interaction + per-frame grade cost
node scripts/perf-editor.mjs          # interaction latency in the real bundle
```

`audit.mjs` covers the maths that is easy to get quietly wrong — and, since
Stage 3e, the naming that is easy to get quietly wrong too: emoji clusters
(ZWJ, skin tone, flags, keycaps) must be recognised as emoji while words are
not, a picked shape must be stamped with its kind so the inspector can call it a
Sticker, and every sticker category must contain at least one asset. Each of
those cases was mutation-tested by breaking the code and watching it fail: an
emoji made to animate, a removed flag branch, a dropped `sticker` field and a
relabelled shape category each turn at least one case red.

Beyond the maths: speed-ramp and
speed-curve integration (closed form vs brute-force numeric integration), its
inverse, freeze-frame semantics, split/keyframe rebasing, transition windows,
keyframe interpolation, colour-grade CSS composition, aspect ratios, template
packs, caption word re-timing, device gating and the GIF encoder round-trip.

`smoke-editor.mjs` seeds a project containing a video clip, a freeze frame, a
wipe transition, styled text, a keyed sticker and a ducked music bed, then loads
the **production** bundle in a real DOM and asserts every surface mounted — zero
console errors allowed.

## Building the binaries

One codebase, three outputs:

```bash
npm install
npm run build:shell        # static editor bundle → app-shell-dist/

npm run dist:win           # → desktop/release/mayocut-setup-0.1.0.exe
npm run dist:android       # → android/app/build/outputs/apk/debug/app-debug.apk
```

`dist:android` needs JDK 17 + Android SDK. `dist:win` works on any OS
(electron-builder cross-builds NSIS).

**GitHub Actions** — the `distribute` workflow (Actions tab → _distribute_ →
Run workflow, enter a release tag) builds both binaries and attaches them to
the matching GitHub Release, which the `/downloads` page links to:

- `mayocut-setup-<version>.exe`
- `mayocut-android-<version>.apk`

Bump the `version` in `package.json` (and `desktop/package.json`) before a new
release; the `/downloads` page links follow that version.

### An effect catalogue that had one effect in it (Stage 16)

The complaint was "the effects look similar". That is not something a name or a
source regex can confirm, so it was measured: `scripts/effect-diversity.mjs`
renders every effect over a high-detail frame at five points in the clip and
compares the SHAPE of each effect's deviation from `none`, normalised for
amplitude. Shape rather than distance, because a 2-pixel shake and a 2-pixel
drift are both "close to doing nothing" — the real question is whether two
effects move the picture the _same way_ with different numbers.

They did. **14 pairs** were the same motion. `roll` was `spin` at a different
rate. `tilt-down` was `drift-down`. `dolly-out` was `zoom-out`. Twelve effects
were removed and replaced one-for-one, so the catalogue is no smaller:

| Removed (same motion as)           | Replaced by            |
| ---------------------------------- | ---------------------- |
| tilt-down (drift-down)             | Heat haze              |
| drift-down (tilt-down)             | Displace               |
| dolly-out (zoom-out)               | Shockwave              |
| roll (spin)                        | Dither                 |
| breathe (float)                    | Ripple                 |
| speed-push, beat-zoom (zoom-pulse) | **Hype ramp**          |
| tilt-shift (drift-up)              | Glass shards           |
| focus-in (blur-in)                 | Glow-up                |
| sway / dolly-in (duplicates)       | Halftone, Mirror world |

Then the same metric was run again: **14 pairs → 2**, and the 2 remaining are
pairs of genuinely different looks that happen to share a luminance profile
(`halftone`/`xray`, `neon-edge`/`xray`).

**The three that are ours.** Everything else in the catalogue, including the
twelve replacements, is built from a well-known idea. These three are our own,
and each needed a mechanism the app did not have:

- **Hype ramp** — a real time warp (`HYPE_RAMP_CURVE` in `types.ts`): 1x → 0.55x
  wind-up → 3.4x hit → hard landing at 1x. It is a speed curve, not a zoom, so
  the sound, the seeking and the export all follow the same warp. Verified:
  at 1.0 s the source is at 0.73 s (lagging); at 2.5 s it is at 3.11 s (surging).
- **Aura pulse** — a bloom built from the frame itself, blurred and screened back
  over a radial wash that swells on a fixed tempo. Measured on flat grey: 64 →
  101 → 70 → 99 across one cycle.
- **Glow-up** — the frame _resolves_: soft, flat and desaturated into sharp and
  saturated over 0.9 s, with a light streak crossing the transition.

**Two bugs this stage made and caught.** The first per-pixel pass synthesised
its "edge" from sine waves, so Neon edge painted the same noise field over any
footage; it rendered, it animated, and it ignored the picture. And a 240-pixel
dither upscaled with smoothing turned into a flat grey wash. Both now have
tests: one asserts that two _different_ sources produce different frames, the
other that a 1-bit effect stays 1-bit. The first threshold was `> 4` and a
mutant landed on `4.038` — passing a broken effect by a rounding error — so it
was raised to 15, clear of both the real effects (30-110) and the fake (4).

### Cuts that do not stop to prepare (Stage 17)

"Preparing video…" appeared at every cut, stalled the edit and dropped the
sound. Two of those were bugs, and one of them was fighting the other.

**The load was being paused while it loaded.** Three seconds before a cut the
engine started the incoming clip loading — and then the per-frame cleanup, which
pauses everything not currently on screen, paused that same clip **30 times a
second** for the whole warm window. Roughly 90 `pause()` calls on the element
being prepared. It fought the decoder, and on a phone it could stop the clip
arriving at all, so the cut had to wait for it _anyway_. The warm set and the
pause decision are now the same set: `mayPauseElement()` answers "no" for any
clip that is being prepared, and the engine's cleanup loop asks it instead of
testing `activeIds` alone.

**A stall was allowed to silence the edit.** The hard stop paused _every_
element — including the one whose soundtrack the user was listening to — then
held a still frame while it waited. Now the stop is the last resort and needs
both conditions: no picture to hold **and** nothing audible to keep
(`allActiveVideosCold() && !anyElementAudible()`).

**Pre-decoding instead of mere loading.** `requestVideoLoad` only started the
fetch, so the browser buffered from the start of the file and the first seek at
the cut was cold. Warm targets are now parked a frame inside the clip they are
about to play, via `prerollVideoLoad` — cheap `fastSeek` where available, never
applied to a playing element, never re-applied to one that already has
`HAVE_ENOUGH_DATA`.

**Three clips ahead, not one.** One clip was not enough for a montage; a cut
two clips away still arrived cold. Capped at three, and separately capped by how
many decoders may be held at once, because each pre-decoded source costs memory
on a phone.

**Seeking stops overreacting.** A small forward hop is nearly free — the element
already holds that data — so `seekCost()` classifies seeks and lets `seekEl` take
the cheap keyframe path forwards instead of the full re-decode. Backwards and
long seeks are still exact and still expensive; that is physics, not a bug.

**The badge.** It appeared on the very first pending frame, which means on every
cut, and pulled the eye away from the edit. It now waits `PREPARING_BADGE_DELAY_MS`
(220 ms) and is quieter and smaller — so it only shows for a wait a person would
actually notice. A clip that cannot be decoded already has its own warning, so
the two never stack.

What this does **not** fix: a backward seek, or a seek into a region the browser
has not buffered, still needs a decode and cannot be instant. The difference is
that it is now fast, silent, and honest instead of a stall with the sound cut.

### "It shows preparing at random" — making it answerable (Stage 18)

The report from a real preview session was that the badge appears at _random_
moments mid-clip, not rhythmically at cuts. That is a different problem from
Stage 17, and it is unanswerable from a description alone: three completely
different things produce exactly the same badge.

| Cause    | What it means                                         | What actually fixes it              |
| -------- | ----------------------------------------------------- | ----------------------------------- |
| `cold`   | a source has never produced a frame at this position  | pre-decode / smaller source / codec |
| `seek`   | a seek was issued and the browser has not honoured it | fewer seeks, cheaper seeks          |
| `refill` | the clip HAS played; this is ordinary re-buffering    | less decode load, proxy quality     |

So the badge now names the cause — `Preparing video… — re-buffering mid-clip` —
and the Export panel carries a **Copy report** button with a bounded log of what
happened on that device: how many stalls, how long they totalled, which causes,
and the device tier plus preview cap. That turns "it is random" into a sentence
that can be acted on, from the phone that is actually failing, without guessing
from a desk.

The ranking inside `stallCause()` is deliberate and tested: **seek outranks
everything** (while a seek is in flight, `readyState` lies), and **cold outranks
refill** (a never-loaded clip is the worse problem). An undecodable clip is never
blamed for a stall, because it cannot cause one.

Two suspects this diagnostic will confirm or kill, both present in the code
today and neither fixed yet:

- **The 600 ms seek cap may be carrying the badge.** If a drifting clip is
  seeked and the browser never fires `seeked`, the safety timer is the only thing
  that clears `rec.seeking`, and `blocksPlayback()` holds the whole transport for
  that entire 600 ms. A 1% rate error between the element and the clock triggers
  a correction every ~30 s, so roughly one second in three would be spent
  "preparing". If the report says `seek`, this is it.
- **The grade/filter path is per-frame work proportional to pixels.** It follows
  the device preview cap (1920 / 1280 / 960 by tier), so a low-tier phone in the
  APK gets a different experience for the same clip. If the report says `refill`
  and the tier is `low`, that is the direction to look.

### A drift correction must never stop the show (Stage 19)

The report that settled it: a **2 min 55 s** video where the badge showed
throughout and the video itself barely played. Not a flicker — near-continuous.
And the length of the clip was the clue, not the device.

**The cause.** The play loop corrects drift by seeking an element back onto the
playhead whenever it is more than 0.3 s off. That is ordinary and necessary. What
was wrong was the consequence: *any* seek in flight made `blocksPlayback()`
return true, so the transport froze for the whole seek. On a short clip a phone's
decoder keeps up and this almost never fires. On a long clip it cannot hold real
time, drift grows every frame, and the loop starts issuing corrections
constantly — each one freezing the entire transport. The app was doing it to
itself, on a schedule set by how far behind the decoder was.

This is why the earlier symptom looked random *and* why it worsened with clip
length: nothing about it is periodic, it is a feedback loop between decode
throughput and a rule that treats maintenance as a stop.

**The measurement.** `.diag/sim-freeze-loop.mjs` replays the real control flow
(frame loop, threshold, 600 ms watchdog, element advancing on the wall clock)
against a 171 s clip. The ideal decoder is fine; the interesting cases are not:

| Decoder rate | Freezes | Time spent "preparing" | Plays at |
| ------------ | ------- | ---------------------- | -------- |
| 1.00×        | 0       | 0%                     | 1.00×    |
| 0.95×        | 28      | 2.1%                   | 0.98×    |
| 0.90×        | 56      | 4.2%                   | 0.96×    |
| 0.85×        | 84      | 6.1%                   | 0.94×    |

Then the decisive comparison — same 0.85× decoder, same 0.3 s threshold, only
the blocking rule changed:

| Seek cost | Drift seeks freeze the transport | Drift seeks do not |
| --------- | -------------------------------- | ------------------ |
| 400 ms    | 84 freezes, 15.8% frozen, 0.84×  | 0 freezes, 0% frozen, **1.00×** |
| 900 ms    | 84 freezes, 24.1% frozen, 0.76×  | 0 freezes, 0% frozen, **1.00×** |

The non-blocking column issues *more* seeks (407 vs 84) and is still better,
because they happen underneath a running picture. That is the whole point: the
cost of a seek is only worth paying when there is somewhere new to go.

**The rule now.** A seek carries a kind.

- `sync` — a cut, Play from zero, a loop wrap, a hard scrub, or a slip so large
  the wrong part of the clip is on screen. The transport waits; there is nowhere
  to advance to.
- `drift` — a mid-clip nudge. The element is already showing the right
  neighbourhood, so the picture keeps playing and the correction lands
  underneath.

`driftCorrection()` returns the kind with the decision, so a caller cannot
accidentally freeze the show for a cheap correction. Two bounds keep the nudging
from becoming its own problem: no correction while another seek is landing, and
a **900 ms cooldown** so the decoder is never asked to act faster than it can. A
slip beyond `DRIFT_RESYNC_SECONDS` (1.5 s) is reclassified as `sync` — at that
point it is not maintenance, it is showing the wrong scene.

`blocksPlayback()` defaults `blocksWhileSeeking` to **true**. An unknown seek
should stop the transport rather than race it; only the caller that knows it
issued a nudge may opt out. `stallCause()` likewise refuses to blame a
non-blocking seek, so the diagnostic cannot mislabel the next stall.

Twelve mutants were run against this — including restoring the original
`if (s.seeking) return true`, flipping the default, reporting `drift` as `sync`,
removing the cooldown, and never recording the kind on the record. All twelve are
caught. The last one mattered: `seekEl` passing a kind is useless if the record
never stores it, because every state reader derives its answer from
`rec.seekKind`, and no runtime policy test can see the omission.

### An effect must not cost a frame (Stage 20)

The report: *"I added effect now and its causing the preparing video issue … I
want a seamless work."* Exactly right, and the cause was ours, not the decoder's.

`draw()` runs a per-pixel pass over a reduced grid. The pass recomputed luminance
on **every neighbour read** — `edge()` asked for it six times — and the accessor
allocated a fresh `[r,g,b]` array on every call. On the 1920-wide preview grid
that is hundreds of thousands of small allocations per frame. Measured through
the shipped `Engine.draw()` at each tier's preview cap:

| effect    | before (high) | after (high) | before (low) | after (low) |
| --------- | ------------- | ------------ | ------------ | ----------- |
| none      | 5.2 ms        | 4.8 ms       | 0.6 ms       | 0.6 ms      |
| neon-edge | **78.0 ms**   | **29.9 ms**  | **68.3 ms**  | **24.9 ms** |
| xray      | **58.3 ms**   | **23.2 ms**  | **53.2 ms**  | **17.3 ms** |
| heat-haze | 24.9 ms       | 24.5 ms      | 20.7 ms      | 19.6 ms     |

The 33 ms budget for 30 fps is the number that matters. `neon-edge` and `xray`
were spending two and a half frames' worth of time *before* any decoding, so the
clock outran the decoder and the Stage 18 badge came straight back. That is the
whole symptom: adding an effect did not break the video, it broke the frame rate.

**The fix is a luma plane.** Luminance is computed once per pixel into a
`Float64Array` with a one-pixel replicated border, so a neighbour read is an
array index and the pass allocates nothing. `Float64`, not `Float32`: the old
maths was done in doubles and a narrower type changes the last bits of the
gradient, which the pixel tests see as a one-level shift.

**It also fixed a real bug, which is why two effects now look different.**
`edge()` read pixel values out of the buffer the loop was *writing into*, so by
the time it ran, the neighbours to the left and above had already been replaced
with output. `neon-edge` and `xray` were rendering gradients from a
half-processed frame. They are the only two effects that call `edge()`, and
`.diag/fx-hash.mjs` confirms it frame by frame: **45 of 47 frames are
byte-identical to the old build, and the 2 that differ are exactly those two.**

That mattered for the tests, not just the picture:

- `pixel-render`'s content-sensitivity check passed `neon-edge` at **56** on the
  old code. That score was corruption, not content — the "edges" moved with the
  scan. On honest output a Sobel-lit near-black frame separates two flat-quadrant
  sources by only ~7, because a quiet image has few edges. The check now measures
  the right thing for an outline effect — **how much of the frame it lights up**:
  0.00% on a flat frame, 1.46% on quadrants, 9.08% on a busy source, asserted to
  increase. A mutant that replaces `edge()` with a sine wave is caught by it.
- `effect-diversity` scored `vhs ~ neon-edge` at **0.0053**, i.e. "the same
  look". It was comparing deviation vectors one-way, so neon edge sweeping colour
  onto every pixel made its low-amplitude VHS sample look identical. Similarity
  is now **two-way** (both directions must agree) and amplitude outliers are
  skipped: 3 pairs, up from 2 at the old baseline, with the false "same look"
  claims gone.

### Everything is timed in nanoseconds (Stage 21)

The request: *"the speed in all should be in nano seconds to anything lower if
possible."* So the engine measures nanoseconds throughout, and converts only where
a number is shown to a person.

`src/mayocut/clock.ts` is the single source of time. Every timing constant in
`playback.ts` is now stated twice — the millisecond value as the human-readable
definition, and a derived nanosecond constant that the engine actually compares
against, so the two cannot drift apart:

| constant                     | ns value      | was                |
| ---------------------------- | ------------- | ------------------ |
| `PAINT_INTERVAL_NS` (30 Hz)  | 33 333 333 ns | `1000 / 30`        |
| `UI_INTERVAL_NS` (15 Hz)     | 66 666 667 ns | `1000 / 15`        |
| `SEEK_BUDGET_NS`             | 600 000 000   | `setTimeout(…, 600)` |
| `DRIFT_SEEK_COOLDOWN_NS`     | 900 000 000   | `…CooldownMs`      |
| `PREPARING_BADGE_DELAY_NS`   | 220 000 000   | `…BadgeDelayMs`    |
| poll intervals               | 1 ms floor    | 200 ms / 16 ms / 90 ms |

`33 333 333 ns` rather than `33 ms` matters: at 30 Hz the interval is not a whole
number of milliseconds, and rounding it every comparison quietly runs the preview
at 30.3 fps or 24 fps depending on which way it rounded.

**What nanoseconds can and cannot buy — stated because a claim of "nanosecond
precision" would otherwise be false.**

- **Clock resolution.** `performance.now()` is already double-precision
  milliseconds. Measured here, its smallest distinguishable step is **50 ns**, so a
  nanosecond clock carries real sub-microsecond detail. In a browser it is
  deliberately coarsened (1 ms, or 100 µs / 5 µs with cross-origin isolation) as a
  Spectre mitigation; a bundled shell reports microseconds or better. Converting
  to ns does not *find* precision the clock lacks — it stops us discarding the
  precision it has, and makes the units of every constant explicit.
- **Epoch nanoseconds are not representable.** A full epoch timestamp in ns
  (~1.8e18) exceeds `Number.MAX_SAFE_INTEGER`, and at that magnitude the smallest
  step a double can express is **256 ns** — `v + 1 === v`. So `nowNs()` is
  measured from `timeOrigin` only, which stays exact to 1 ns for ~104 days of
  uptime. This is asserted, not assumed.
- **Timers cannot be made faster.** `setTimeout` clamps to an integer millisecond
  and nested timers to 4 ms. So deadlines are **checked** at nanosecond resolution
  and **fired** by the shortest timer the platform allows: `timerDelayMs()` rounds
  *up* (waking early costs a whole extra timer turn), and the seek watchdog
  re-checks `reached(nowNs, deadlineNs)` when it fires instead of trusting the
  timer to have landed on time.

Durations are now formatted in the unit the number deserves: a 300 µs wait reads
`300 µs` rather than `0 ms`, which looked like a bug. The stall report totals in
nanoseconds and prints seconds to three decimals, so a run of sub-millisecond waits
adds up instead of rounding away.

Verified: **451 audit assertions** (was 447), 12 mutants caught. One of those is
worth recording — a mutant making `nowNs()` return *milliseconds* survived the
whole suite at first, because every test compared two readings from the same clock
and a units error cancels out. It is now caught by measuring an elapsed wall-clock
interval against an independent reading of the same instant: the two must agree to
within 50%, and a millisecond clock is off by a factor of a million.

### No effect may cost a frame (Stage 22)

Asked whether everything was fast and seamless, the honest answer was **no**:
several effects were still over the 33.3 ms frame budget, and the worst was 67 ms.
They are now all under 30 ms, measured through the shipped `Engine.draw()` at the
1920 preview tier.

| effect | before | after | what was wrong |
| ------ | ------ | ----- | -------------- |
| `glow-up` | **67.0 ms** | **28.9 ms** | two full-frame CSS filters, one of them permanent |
| `glass` | **37.4 ms** | **26.6 ms** | a `Math.sin` evaluated per pixel for a 20-cell grid |
| `neon-edge` | 34.7 ms | **16.8 ms** | the same Sobel computed twice per pixel |
| `xray` | 40.7 ms | **19.2 ms** | (as neon-edge, plus the Stage 20 luma plane) |
| every other | 8-32 ms | 5-28 ms | the per-pixel view object |

Four distinct causes, all of them ours:

1. **`glow-up` applied `saturate()` to the whole frame for the entire clip.**
   A `ctx.filter` costs 24-29 ms at 1920 whatever it does — measured in isolation
   in `.diag/blur-cost.mjs` — so a colour adjustment was taxing every frame. The
   saturation is now applied inside the pixel pass the effect already runs, and
   the soft-focus reveal samples a 192-px downscale and scales it back up, which
   is the difference between a 24 ms filter and ~3 ms. Total: 67 → 29 ms.
2. **`glass` computed a `Math.sin` per pixel** for a value that depends only on
   which of 20 cells the pixel is in. Hoisting it into a lookup table: 37 → 27 ms.
3. **`neon-edge` and `xray` called `p.edge()` twice** — `Math.max(p.edge(),
   p.edge())`, which always returns the same value. A Sobel is six neighbour
   reads; this did twelve.
4. **`pixelPass` allocated a ten-property object with four closures per pixel** —
   ~130 000 objects and ~650 000 functions per frame. One view object is now
   mutated per pixel and `edge()` reads mutable `vx`/`vy`, because a closure
   created once cannot capture a changing loop variable. This is what took `xray`
   from 40 to 19 ms.

**Correctness was checked, not assumed.** `.diag/fx-hash.mjs` fingerprints every
effect at three times; after these changes **only `glow-up` differs**, and that
difference is verified to be the same look: its post-reveal mean frame saturation
measures 0.975, matching the old build. Two things the fingerprint caught that
eyeballing would not have:

- `x * (1 / (pw - 1))` is **not** bit-identical to `x / (pw - 1)`, and the sampling
  effects truncate that value when they pick a pixel — so a "harmless" reciprocal
  moved real output in `heat-haze`, `shockwave` and `displace`.
- the old code applied saturation **twice** (a CSS filter and the pass), so the
  visible result was the *product*. My first version added them, which changed the
  look. The product also had to be clamped at 1.4: a `saturate()` filter cannot
  boost past full chroma, so an unclamped 2.66 made the reveal more saturated than
  the original.

**A guard so this cannot creep back:** `scripts/effect-budget.mjs` drives the real
`draw()` at 1920 and fails if any effect exceeds **30 ms** — deliberately under
the 33.3 ms frame time, because `draw()` is not the only thing in a frame, and a
budget set exactly at the limit lets a doubling regression pass. It runs in CI
beside the pixel tests. Its own mutants (reinstating the per-pixel `sin`, the
double `edge()`, the full-frame saturate, the full-res blur) are all caught.

### The .exe, the .apk and the website are not three apps (Stage 23)

The question was whether what ships in the `.exe` is what ships in the `.apk` and
on the website — and whether the same device gets the same efficiency out of all
three. It was answered by building all of them and comparing, not by reading the
config.

**The .exe and the .apk are the same bundle, byte for byte.** Both are produced
from one command, `npm run build:shell`, into one folder, `app-shell-dist`:

- `dist:win` → `build:shell` → electron-builder `extraResources` → `resources/app-shell-dist`
- `dist:android` → `build:shell` → `cap sync` (`webDir: "app-shell-dist"`) →
  `android/app/src/main/assets/public`

Running `cap sync android` and diffing the result against `app-shell-dist` reports
**no differing files** — 31 identical files, plus Capacitor's own
`cordova.js`/`cordova_plugins.js`. There is no second copy of the app to drift.

**The website is a genuinely different pipeline**, and that is the real risk:
`npm run build` uses the root `vite.config.ts` (TanStack Start + nitro), not
`shell/vite.config.mts` (plain Vite). So the question is whether the editor
*source* actually lands in both bundles. Measured with a module collector
attached to each pipeline (`scripts/parity-check.mjs`), **all 46 `src/mayocut`
modules are compiled by both**. The editor is the same code in all three builds.

The divergences that remain are deliberate, and each is now pinned by the parity
check so it cannot grow silently:

| divergence | why it is intentional |
| --- | --- |
| `nativeExport` (ffmpeg MP4) exists **only in the .exe** | it needs the Electron preload bridge and a bundled ffmpeg binary; the APK and the website fall back to the in-browser WebCodecs encoder |
| `*.server.*` and TanStack Start virtual modules **throw** in the shells | there is no server in an offline app; those throw a clear error instead of pretending to work |
| web-only routes (`/admin`, `/auth`, `/console`, …) | account and admin surfaces have no meaning inside the installed app |
| shell-only `src/routes/api/*` | the shell keeps local endpoints where the website's routes are served by nitro |

**The efficiency half was not equal, and it was fixed.** `scoreDevice` was
awarding two bonuses that had nothing to do with the machine:

- **+0.5 for `platform === windows|macos|linux`** — a brand bonus.
- **+0.5 for `crossOriginIsolated`** — and only the website can have it, because
  `vercel.json` sends `COOP: same-origin` / `COEP: require-corp` while
  `desktop/main.cjs` sends neither.

Together that meant the *same* 4-core / 8 GB machine scored 5.5 as "medium" in
the `.exe` and the website but 5.0 in the `.apk`, and could cross the 6.0 line into
"high" (1920 preview, 60 fps export, 4K) purely by being opened on a desktop. The
same phone and the same laptop were not the same app. Both bonuses are gone;
isolation is still *recorded* on the profile, just not scored, because it is not
something all three builds can obtain. Two audit cases now lock this in: one
asserts equal hardware scores identically as `.exe`, `.apk` and website; the other
sweeps all six platform labels × isolation and requires an identical tier.

`scripts/parity-check.mjs` runs in CI beside the effect budget. Its mutant test
(a probe module only the shell's entry reaches) fails the check with the exact
file name — a silent divergence is now a red build.

**One honest gap remains.** The website is cross-origin isolated and the shells
are not. Nothing in the editor currently uses `SharedArrayBuffer` or multi-threaded
wasm (`background.ts` sets `numThreads = 1` explicitly), so no feature is faster
on one build today — but if that changes, the website would pull ahead unless
COOP/COEP is served by the desktop server too.

### The play loop was comparing milliseconds to nanoseconds (Stage 24)

Asked to look for efficiency problems, the honest answer is that there was one
enormous one sitting in the play loop, and everything built on top of it was
dormant.

`requestAnimationFrame` hands its callback **milliseconds**. Every cadence in
`Engine` is expressed in **nanoseconds** — `PAINT_INTERVAL_NS = 1_000_000_000/30`
and `UI_INTERVAL_NS = 1_000_000_000/15`, both added when the engine moved to ns
timing. The loop compared the two directly:

```ts
const step = (now: number) => {              // now is MILLISECONDS
  ...
  if (now - this.lastPaintAt >= Engine.PAINT_INTERVAL_NS) { ... this.draw(); }
  if (now - this.lastUiTimeAt  >= Engine.UI_INTERVAL_NS)  { ... this.onTime?.(this.t); }
```

`33_333_333` compared against a millisecond delta requires **9.26 hours** of
continuous playback to become true (`66_666_667` needs 18.5). The guard was
therefore false on every frame:

| | intended | actual |
| --- | --- | --- |
| `draw()` from the play loop | 30 / s | **0 / s** |
| `onTime()` from the play loop | 15 / s | **0 / s** |

Emulating the loop at 60 Hz for ten hours gives **one** draw and **zero** UI
updates. The preview picture only advanced on incidental DOM events (`seeked`,
`loadeddata`), and the time readout in the transport only moved on a seek. Every
seamless-playback mechanism beneath that line — the last-good-frame hold, the
paint gate, the warm/pre-roll sets, drift correction — was reachable only through
paths that did not depend on the gate.

**Why the existing test did not catch it.** There is an audit case named "the
ENGINE measures in nanoseconds" that asserts the source *contains*
`PAINT_INTERVAL_NS = Math.round(1_000_000_000 / 30)` and *uses* `>= Engine.PAINT_INTERVAL_NS`.
Both were true. Text cannot tell a millisecond from a nanosecond, so the test was
green while the app drew nothing. That is a false-green test, and it is worth
naming as such.

**The fix** converts once, at the top of the frame, and keeps the loop in ns:

```ts
const step = (rafMs: number) => {
  const now = rafMs * NS_PER_MS;
```

Two consequences had to follow or the fix introduces a worse bug:

- `dt` was `(now - lastNow) / 1000`, correct for ms. With `now` in ns that is
  1000× too slow, so it is now `(now - lastNow) / NS_PER_SECOND`.
- `lastNow` was seeded with `performance.now()` in `play()`; it is now seeded in
  ns to match.

**The replacement test checks arithmetic, not text.** It reproduces the cadence
maths at 60 Hz and asserts real counts (≈30 paints and 12-16 UI updates per
second), then runs the *old* arithmetic and asserts it produces exactly zero.
Reverting the conversion makes the audit fail. Measured in the shipped bundle
after the fix: `let r = n * vk` — the multiply is present.

**Still open, and now genuinely live.** The re-render reduction this loop was
supposed to buy has never actually been exercised, because the gate never fired.
With the gate working, a playhead update is now real work again: `onTime` calls
`setT`, `t` is React state, and no component in `src/mayocut/components` is
wrapped in `React.memo` (0 occurrences repo-wide). So `Timeline` re-renders at the
UI cadence *and* `Inspector`, `Library` and `Assist` re-render with it even though
`Library` and `Assist` do not receive `t` at all. Wrapping the three that do not
depend on the playhead is the next step; it is deliberately not bundled into this
fix, because changing what re-renders at the same time as changing how often it
re-renders makes a regression impossible to attribute.

### A stall used to re-render the editor 1,000 times a second (Stage 25)

With the play loop finally firing (Stage 24), the next question was what the
playhead actually costs. Instrumenting the shipped bundle and counting component
renders instead of guessing gave a surprise: the playhead was not the problem at
all.

**The badge timer was.** "Preparing video" is shown once a wait passes 220 ms, and
`showPreparingBadge` only flips at that threshold. It was being driven by

```ts
window.setInterval(() => setBadgeClock(systemClock.nowNs()), MIN_TIMER_MS); // 1 ms
```

Every tick is a `setState` on the Editor, and the Editor is 4,373 lines. So a
stall — precisely the moment the main thread is already the bottleneck — was
re-rendering the whole editor up to **1,000 times a second**, to re-evaluate a
flag that could not possibly have changed. Measured in the shell bundle: **2,573
Editor renders in 3 seconds**. After replacing it with one timeout armed for the
time actually remaining: **3**.

| | before | after |
| --- | --- | --- |
| Editor renders in 3 s of a stall | 2,573 | 3 |

**The playhead was doing the second thing.** `onTime` sets `t` on the Editor, and
`Timeline` re-rendered with it — rebuilding every clip, thumbnail and handle — to
move one absolutely-positioned div and change one time label. Measured on a 3-lane
/ 60-clip timeline, rebuilding the list is **12.9 ms**; moving the playhead div is
**0.002 ms**.

The canvas is now split into a memoised `TimelineCanvas` (ruler, beat markers,
every clip) plus a memoised `Playhead` that takes only `t` and `pps`. The parent
builds `canvasProps` with `useMemo`, and three things had to change for that memo
to hold at all — each of them a silent way to defeat it:

1. **`ticks` was rebuilt on every render** — a fresh array is a new identity, so
   the canvas re-rendered anyway. Now `useMemo`'d by value.
2. **`spans` was rebuilt on every render of the Editor** (`mainSpans(project)`
   inline). Computing it costs ~1 µs, so the cost was never the issue; the array
   *identity* was. Now `useMemo`'d on `project`. This is the one that matters:
   passing a fresh array from the parent defeats `memo` no matter how carefully
   the child is written.
3. **`snapPointsFor` closed over `t`** — its identity changed every tick and
   dragged the whole list with it. It now reads the live playhead from a ref,
   which is exactly as correct because snapping only happens during a pointer
   drag.

Callbacks that outlive the render are wrapped once in a `stable` object that reads
the newest props from a ref, so the memo deps can stay small without any handler
going stale.

Verified by counting renders in the built bundle: **10 scrub steps → `Playhead`
3 renders, `TimelineCanvas` 0.** Before the change the same steps re-rendered the
whole canvas each time.

Two audit cases pin this: one forbids `t` in `CanvasProps` and requires the
memoised arrays, the ref-based snap and the memoised `spans`; the other forbids a
polling interval for the badge and checks the timer arithmetic. Both mutants —
putting `t` back in the props, restoring `setInterval` — fail the audit.

**Not changed, and why.** `Library` and `Assist` also re-render per tick, but
memoising them would be a placebo: `Library` lives inside a closed `vaul` drawer
whose portal does not render until opened, and `Assist` is conditionally mounted.
Neither is in the tree during normal playback, so `memo` would have improved
nothing while looking like a fix.

### Two clocks, one negative playhead (Stage 26)

Reported from a phone, with a screenshot:

> ⚠ Something went wrong: RangeError: Invalid timeline time
> (-0.05480000009595464). The playhead must be a finite, non-negative number
> of seconds.

The editor was still on screen behind that bar, but playback was dead and Play
would not restart it.

**The number was the diagnosis.** `-0.0548` is not a wild value — it is about
55 ms, which is one slow frame on a phone. It could only have come from a
subtraction between two different readings of the clock.

That is exactly what the play loop did. `play()` seeded the previous-frame time
from `performance.now()`, while the loop body took its time from the
**requestAnimationFrame timestamp**. Those are not interchangeable: the rAF
timestamp is the instant the frame *started*, which on a busy device can be tens
of milliseconds *before* a `performance.now()` sampled inside that same frame.
The very first dt was therefore negative:

```
dt = (45.2 ms - 100.0 ms) / 1000 = -0.0548 s
t  = 0 + dt            = -0.0548 s
```

`sampleTimeline` refuses a negative instant (correctly — a renderer must not be
given an instant that does not exist), so it threw. `seek()` clamps `t`, but the
play loop never goes through `seek()`: it does `this.t += dt * rate` with no lower
bound at all. That is the whole bug.

Two things then made it worse than a one-frame error:

1. **The loop was unsupervised.** The body re-armed `requestAnimationFrame` on
   its last line, so any throw skipped the re-arm: the loop died. But `playing`
   stayed `true`, and `play()` early-returns when it already thinks it is
   playing — a **zombie transport**. That is why the app looked alive but would
   not play.
2. The error reached the global handler and drew the red bar, once, while the
   picture stayed frozen.

**The fix is three lines of arithmetic and one structural guard:**

- `lastNow` starts `null` instead of being seeded from a second clock. The loop
  adopts the first rAF timestamp as its origin, so every dt is measured on ONE
  clock and the first frame advances by exactly zero.
- dt is clamped at both ends: `Math.min(0.25, Math.max(0, ...))`. A backwards
  clock step now means "no time passed", never "the playhead moved backwards".
- The frame body is wrapped in `loopSupervised` → `loopStep`. A throw now stops
  the transport cleanly (clears `playing`, pauses audio, tells the UI) and
  re-throws out of a microtask so the reporter still names the real cause. It is
  not swallowed — it just no longer leaves the editor stuck.

**Three audit cases, all mutant-checked.** One replays the exact reported
arithmetic and asserts the old seed produces `-0.0548` and that `sampleTimeline`
throws on it, then asserts the new path advances 1.000 s over a second of 60 Hz
frames. One forbids seeding from `performance.now()` and requires the clamp. One
requires the supervision wrapper and that recovery clears `playing`. Removing the
clamp, restoring the old seed, or dropping the try/catch each fail the audit.

Confirmed in the shipped bundle: `lastNow=null`, `Math.min(.25,Math.max(0,(n-r)…`.

## Roadmap (stages)

1. ✅ Core editor — import, tracks, trim/split, audio, text, transitions, export
2. ✅ Creative — 12 transitions, 15 motion effects, keyframes, speed ramp,
   freeze frame, 10 text looks, GIF export, sticker packs
3. ✅ Template ecosystem — packs as a single `.json` file, media re-matched by file
   name, "enhance" packs that restyle an existing project
4. ✅ Advanced — chroma key, masks, blend modes, audio ducking, per-track mute/solo,
   voice shaping, beat markers, colour match, letterbox framing, storage insight,
   word-level caption re-timing, drawable speed curves
5. 🔜 Local AI — on-device captions & background removal (optional, assistive,
   never blocking). Captions/TTS/denoise already ship; background removal is next.
6. 🔶 MP4 export — WebCodecs H.264 ships today (Chrome/Edge/desktop/Android
   WebView). ffmpeg.wasm fallback for older browsers is the remaining piece.
7. ✅ Speed curves — drawable multi-point curve with closed-form timing
8. 🔜 Motion tracking / auto-reframe — needs an on-device model; large

## Stage 27 — the phone build parses 8 MB before the first frame

Reported as "phone app feels sluggish". It was not a rendering problem — the
preview was already capped per device tier and every effect was already inside
the 30 ms budget. It was startup: the shipped shell bundle (the same one wrapped
by Capacitor for the APK and Electron for the EXE) was **8.0 MB of JavaScript in
one chunk**, all of it parsed and compiled before the first frame.

Measured breakdown of the 6.2 MB main chunk, by module:

| Size | Module | Needed at launch? |
|---|---|---|
| 4722 KB | `@shiguredo/rnnoise-wasm` | **no** — batch denoise only |
| 818 KB | `webm-muxer` | **no** — export only |
| 525 KB | `react-dom` | yes |
| 354 KB | `jszip` | **no** — zip attachment only |
| 314 KB | `@supabase/auth-js` | yes |
| 235 KB | `zod` | yes |
| 60 KB | `mp4-muxer` | **no** — export only |

The single worst item is not a library you would suspect. `@shiguredo/rnnoise-wasm`
ships its wasm as a **4.8 MB base64 string inlined in the JS module** — the file
is 4.83 MB total, of which 4.80 MB is one base64 run. A static
`import { Rnnoise }` therefore put that blob in the startup path of the editor
route: 58% of the entire bundle, parsed on every launch, for a feature most
sessions never touch. The wasm was *already* loaded lazily by `loadRnnoise()`;
only the import was eager.

Fixes — all three are the same change (static import → on-demand import), and
none of them alter what any feature does:

1. `denoise.ts` — `import type { Rnnoise }` for the type, `await
   import("@shiguredo/rnnoise-wasm")` inside `loadRnnoise()`.
2. `engine.ts` — the mp4/webm muxers move behind `loadMuxers()`, awaited at the
   three sites that construct one. All three sites are inside export methods.
3. `console.tsx` — jszip is imported at the point a `.zip` is attached.

Both loaders clear their memo on rejection, so one failed chunk load cannot make
the feature permanently dead for the session.

Result: **6.2 MB → 1.5 MB main chunk**, gzip 3.68 MB → 457 KB. The deferred
pieces become their own chunks (`rnnoise` 4.6 MB, `webm-muxer` 29 KB,
`mp4-muxer` 31 KB) and are fetched from the bundle itself — so the APK and EXE
are still fully offline.

Why only the phone felt it: the website was never affected. TanStack Start's
route-level code splitting already put the editor in `editor-*.js` and the
website's entry chunk measured 542 KB. The shell build
(`shell/vite.config.mts`) is plain Vite with every route statically imported, so
the editor's dependencies landed in the entry chunk. That is the parity gap this
closes — the same source, but one bundler was splitting and the other was not.
Note also `chunkSizeWarningLimit: 4000`, which had been raised to 4 MB to
silence the warning rather than to fix the chunk.

Guarded by four new audit assertions (462 total) that fail if any of the three
imports becomes static again, verified by mutation: restoring the static rnnoise
import fails `rnnoise is loaded on demand`, and restoring a static muxer import
fails `the muxers are loaded on demand`.

Verified: `tsc` 0 · audit 462/0 · smoke-editor PASS (10 tabs) · pixel-render
19/19 · node tests 8/0 · eslint 0 errors · `build:shell` 0 · `build` 0 ·
parity-check 46/46 · `cap sync` ships the split chunks.

Still open (next, in order of measured cost): 314 KB `@supabase/auth-js` +
299 KB of other supabase packages are in the phone startup path for an app that
is offline-first; `webm-muxer` at 818 KB is the largest remaining deferrable
module and is already lazy; and route-level `lazyRouteComponent` for the shell
build would cut the entry chunk far further than these three fixes did.

## Stage 28 — smooth while choosing an effect

Reported: *"when you use effects filters and such, especially when constantly
changing it to pick one, the playback doesn't play it smoothly again — either it
should be playing them in between, or there's a millisecond blackout or hang
depending on where it's done."*

The instinct is to blame the effect maths. Measurement said otherwise, so this
stage records what was measured, what was tried and rejected, and the two things
that were actually wrong.

### What the numbers actually are

All at a 1280x720 preview, after 60 warm-up frames, median of 40:

| State | Per frame |
|---|---|
| No effect, neutral grade | **1.4 ms** |
| Any pixel effect (glass, ripple, neon-edge, …) | 4.9-8.8 ms |
| A filter preset applied | **7.6-11.0 ms** |
| A grade slider changed every frame | **14.9 ms** |

Two conclusions. First, an effect is not the problem: at 8 ms it leaves most of a
33 ms frame. Second — and this is the one that matters — **applying a filter
costs 7-11 ms against a 1.4 ms baseline**, i.e. the filter pipeline itself is
roughly six times the cost of drawing the frame.

A CSS filter on a full-size canvas is not free the way it looks. Isolated:

| Operation at 1280x720 | Cost |
|---|---|
| `drawImage` (queued, no readback) | 0.01 ms |
| `drawImage` + `getImageData` to force the raster | 2.5 ms |
| + a colour filter | **12.6 ms** |
| + `blur(24px)` | **14.2 ms** |

The filter cost only exists once something forces the raster — which in the real
engine happens constantly, because grading, LUTs, scopes and the last-frame hold
all read the canvas back. That is why the effect pass and the filter pipeline
both land on the same frames.

### What was tried and REJECTED

Capping the effect grid to the preview's on-screen size, plus an adaptive
downscaler driven by measured cost. It sounded right and measured as a **no-op**:
interleaved A/B with warm-up gave 8.2 ms → 8.1 ms on glass, and several effects
got *worse*. The earlier impression that it helped came from contaminated
measurement — the "before" numbers (24.7 ms) were first-frame JIT warm-up, not
steady state. It was reverted rather than shipped, because a change that does not
move the number is not a fix and would make the next investigation trust a false
result.

This is worth keeping: **the effect pass was never the bottleneck**, and any
future "make effects faster" work here would have been wasted.

### What was actually fixed

1. **Every edit blocked a whole frame.** `commitChange()` ended in a synchronous
   `this.draw()`. So each `mutateVoid(...)` — every filter tap, every slider
   tick — ran a full graded frame inside the input handler. On a phone that is
   double-digit milliseconds of blocked main thread per interaction, and picking
   a look involves several changes in quick succession. That is the "hang
   depending on where it's done".

   Edits now go through `requestDraw()`, which schedules one animation frame and
   drops later requests in the same frame. N edits cost one paint instead of N;
   the picture still updates before the next paint, so nothing is shown later
   than it used to be. Verified by instrumentation: 5 commits → 1 draw, a second
   frame draws again, a destroyed engine draws nothing.

2. **Filter tiles re-rasterised a dozen inline SVG noise filters.** Each grained
   tile carried its own `data:image/svg+xml` document with its own
   `feTurbulence`. Switching a filter repaints the panel, so the browser re-parsed
   and re-rasterised every grained tile — 15 looks carry grain. The turbulence
   output is identical for all of them; only opacity differs. The texture is now
   built once per distinct opacity, cached, with a fixed filter id, and
   `FilterPreview` is memoised so choosing a look no longer repaints the other
   tiles.

Both are guarded by new audit assertions (464 total), each mutation-tested:
restoring the synchronous `draw()` fails `an edit repaints once per frame`, and
dropping `memo()` fails `filter tiles share one grain texture`.

### Still open

The filter pipeline at 12.6 ms per frame is a real cost that no scheduling change
removes — it is what the browser charges to apply a look, and it is paid again on
every frame the picture changes. The obvious next step is to fold the colour
maths of a look into the pixel pass that already runs (the effect pass is cheaper
per frame than the filter is), but that changes rendered output and needs its own
pixel-comparison pass, so it is not part of this fix.
