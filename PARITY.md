# Platform parity — website · APK · EXE

Function by function, each platform judged **against its own OS and browser engine**, not
against a shared lowest common denominator. Every row is one user-visible function.

Legend for the third column:

- **shared** — one implementation, no platform branch. Same code runs everywhere.
- **guarded** — one implementation, feature-detected, with a real fallback path.
- **native** — deliberately different per platform, because the OS provides a different
  primitive. This is accommodation, not divergence.
- **gap** — behaviour differs and the difference is not intended. Listed in "Known gaps".

---

## 1. Editor, timeline, playback, effects

| Function | Website | APK | EXE | Status |
|---|---|---|---|---|
| Timeline model, clip ops, snapping, undo | same | same | same | **shared** |
| Preview render, effects, transitions, keyframes | same (WebGL2; Canvas2D fallback) | same | same | **shared** |
| Playback clock, av-sync, seek | same | same | same | **shared** |
| Autosave / project persistence | IndexedDB | IndexedDB | IndexedDB | **shared** |
| Layout & responsive breakpoints | viewport width | viewport width | viewport width | **shared** |

The editor is the same module graph on all three. `.diag/audit.mjs` asserts the source is
identical across shells, so a change cannot land in one and silently miss another.

**Layout is width-driven, not OS-driven.** `useIsMobile()` reads
`matchMedia("(max-width: …)")`. A 360 px browser window on Windows gets the phone layout;
a tablet in landscape gets the desktop layout. This is what you want: the layout follows
the space you actually have, which is the honest reading of "parity relative to its OS".

**No behavioural `userAgent` branching exists in the editor.** `device.ts` computes a
`platform` string, but it feeds the diagnostics/stall report only — never a branch that
changes what the editor does. Tier detection (`scoreDevice`) scales *quality* knobs
(preview resolution, effect budget), not *capability*.

---

## 2. Export

| Function | Website | APK | EXE | Status |
|---|---|---|---|---|
| Stepped MP4 (H.264 + AAC) | WebCodecs where the browser has it | WebCodecs (Chromium WebView) | WebCodecs (Chromium) | **guarded** |
| MP4 when the engine lacks H.264 | falls back to WebM | n/a (Chromium always has it) | n/a | **guarded** |
| WebM (VP9 / VP8 / AV1) | yes | yes | yes | **shared** |
| Real-time recorder fallback | MediaRecorder | MediaRecorder | MediaRecorder | **guarded** |
| Native ffmpeg export | not present | not present | **yes** — bundled ffmpeg/ffprobe | **native** |
| GIF / PNG / WAV | yes | yes | yes | **shared** |

Export picks a codec by asking the engine, not by guessing: `isConfigSupported` over
`AVC_CANDIDATES`, then VP9/VP8/AV1. There is no UA sniffing. The stepped path degrades to
the real-time recorder only when `measureThroughput()` says the device cannot sustain it,
and that is a speed decision, not a correctness one — the same frames come out.

**Native ffmpeg on EXE is a real addition, not a patch over a hole.** It is offered only
when the desktop preload bridge (`window.mayocut`) is present *and* the project validates
against the native renderer. Where it is absent the UI offers the standard exporter. So
EXE has one more export *engine*; the output formats are the same set.

---

## 3. Saving a finished file

| Function | Website | APK | EXE | Status |
|---|---|---|---|---|
| Hand file to the OS | browser download | **no working path** | Electron save dialog | **gap** |
| Keep a copy in the app's export library | yes | yes | yes | **shared** |
| Re-download from the export library | yes | **no working path** | yes | **gap** |

See "Known gaps" below. This is the one function where the three are genuinely not equal.

---

## 4. On-device AI and audio

| Function | Website | APK | EXE | Status |
|---|---|---|---|---|
| Whisper captions (onnxruntime-web) | yes | yes | yes | **shared** |
| Background removal / segmentation | yes | yes | yes | **shared** |
| Local TTS (sherpa-onnx VITS, Web Worker) | yes | yes | yes | **shared** |
| Local LLM (wllama) | yes | yes | yes | **shared** |
| Noise suppression (rnnoise) | yes | yes | yes | **shared** |
| Voiceover / mic capture | `getUserMedia` | `getUserMedia` + `RECORD_AUDIO` | `getUserMedia` | **guarded** |
| Audio unlock | `AudioContext` → `webkitAudioContext`, `suspended` → `resume()` | same | same | **shared** |

All wasm and worker assets resolve through one `assetBase()` helper that rewrites the base
for `file:` (Electron) and `capacitor:` / `http-capacitor:` (Android) so the same relative
paths work from a served origin and from a packaged `index.html`. Both
`build:shell` (→ `app-shell-dist/`) and `build` (→ `.output/public/`) emit
`onnx/`, `tts/`, `wllama/`, `packs/` — verified by listing both trees, 4 / 4 / 1 files each.

Model weights are fetched once and cached in IndexedDB, so after first use all three run
offline. Mic permission is an OS concern: Android declares `RECORD_AUDIO`; the browser
prompts; Electron inherits the Chromium prompt.

---

## 5. Storage and lifecycle

| Function | Website | APK | EXE | Status |
|---|---|---|---|---|
| Request persistent storage | `navigator.storage.persist()` | same, may be denied | same, granted readily | **guarded** |
| Quota readout | `navigator.storage.estimate()` | same | same | **guarded** |
| Offline app shell (service worker) | `/sw.js`, production only | n/a — assets are bundled in the APK | n/a — assets are in the asar | **native** |
| Crash-safe render loop | same | same | same | **shared** |

`persist()` is best-effort everywhere; every call site tolerates `false` and surfaces it.
The service worker is registered only where there is a served origin — inside the APK and
the EXE the files are already local, so a service worker would be redundant. Both packaged
paths skip it by checking the protocol, not by sniffing the OS.

---

## 6. Where the code is actually shared

`src/mayocut/` — 46 modules — is the editor for all three targets. `build:shell` and the
website `build` compile the same source; the only difference is the output directory and
the base path. `.diag/audit.mjs` includes an explicit parity check that fails if the shell
bundle and the website bundle drift apart.

Deliberate platform code is confined to:

- `desktop/` — Electron main, preload, native export, media-tool staging.
- `android/` — Capacitor host app.
- `shell/` — the static-shell entry and its Vite config.
- `assetBase()`-style helpers — protocol checks, not OS checks.

---

## Known gaps

### G1 — The APK cannot get an exported file out of the app *(functional, unfixed)*

`Editor.save()` builds a Blob, sets `a.download`, and calls `a.click()`. That single line
means three different things:

- **Website** — the browser's download manager writes the file. Correct.
- **EXE** — Electron's default `will-download` handler writes to the Downloads folder.
  Correct.
- **APK** — Capacitor's Android bridge installs **no `DownloadListener`** and does not
  intercept `blob:` navigation. There is no download manager in the WebView. The click is
  a no-op.

The same applies to `ProjectsHome.downloadExport()`, so the export library — which does
successfully store the file in IndexedDB — also has no working exit. On Android the file is
created, stored, and then unreachable.

Also affected: the five other `a.download` call sites (`assist.ts`, `projects.$id.tsx`,
`projects.build.tsx`, `setup.tsx`) — project ZIP and asset exports have the same hole.

Nothing catches this today. `verify-android` launches the APK and asserts the screenshot is
non-blank; it never exports a file. `verify-windows` does exercise real logic (bundled
ffmpeg, native-export tests, CDP render check).

### G2 — The website bundle is never built or rendered in CI

`verify.yml` builds the *shell* bundle (`build:shell`) and then verifies Windows and
Android. Nothing builds `npm run build` (the actual website) or checks that it renders.
The website is covered only by the Vercel deploy status and the source-level parity check.
That is a deploy check, not a build check — a website-only regression in routing, SSR, or
the TanStack Start output would first be seen in production.

Not a gap: the *editor* code is identical and is covered by the shell build plus the
audit parity assertion. The gap is the website's own bundling and server rendering.

---

## Verification status per platform

| Platform | Built in CI | Launched in CI | Renders checked | Real feature exercised |
|---|---|---|---|---|
| Website | no | no (Vercel deploy only) | no | source parity only |
| APK | yes | yes, API-35 emulator | yes (non-blank screenshot) | no |
| EXE | yes | yes, packaged | yes (CDP) | **yes** — ffmpeg/ffprobe, native-export tests |

EXE is the best-verified, then APK, then the website. The asymmetry is in *verification
depth*, not in shipped behaviour — with the single exception of G1, which is real.
