# Frame Extractor

A small, self-contained web app that extracts frames from a video — right in your browser. No uploads, no servers, no external libraries.

## Features

- **Video preview** with play/pause, frame-by-frame stepping, speed control, mute/volume
- **Range selection** on a filmstrip timeline — drag the blue handles to choose the start/end of the range to extract
- **Hover preview** — scrub the timeline to see a frame thumbnail under the cursor
- **Frame-rate detection** (via `requestVideoFrameCallback`) with manual override
- **Extraction** as PNG, JPEG, or WebP, at any FPS, taking every Nth frame
- **Results gallery** with full-size viewer, per-frame download, and a "Download all (.zip)" button (ZIP built in-browser, no dependencies)
- **Keyboard shortcuts**: Space (play/pause), ←/→ (step frame, Shift = 10), I (set start), O (set end), L (loop), Esc (close viewer)
- **Installable PWA** — works offline after the first load, installable on mobile

## Usage

Serve the folder over HTTP (service workers require a secure context) and open `index.html`:

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000 and drop a video file onto the page (or click "Open video").

## Project structure

```
index.html              # App shell
css/style.css           # All styles
js/app.js               # All logic
sw.js                   # Service worker (offline cache)
manifest.webmanifest    # PWA manifest
assets/icons/           # App icons
```

## How it works

- Hidden `<video>` elements (appended to a 1px container) act as decoders for thumbnails, FPS detection, and extraction — the main player is never touched during extraction.
- Frames are rendered to a canvas and encoded via `canvas.toBlob()`.
- The ZIP archive is built manually (no library) with a CRC-32 table.

## AI disclosure

Built with the help of a local LLM, so it may contain mistakes. It was peer reviewed by a human to make sure it functions.

## License

MIT — see [LICENSE](LICENSE).
