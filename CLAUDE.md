# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Image Transcriber is a Chrome extension (Manifest V3) that finds images on web pages and performs OCR using Tesseract.js to extract and summarize their text content. No API keys required — everything runs locally in the browser.

## Setup

```bash
npm install
node scripts/copy-tesseract.js
curl -L -o lib/tesseract/eng.traineddata.gz "https://github.com/naptha/tessdata/raw/gh-pages/4.0.0/eng.traineddata.gz"
node scripts/generate-icons.js
```

Then load as unpacked extension in `chrome://extensions` (Developer mode).

## Architecture

Four execution contexts communicate via Chrome messaging APIs:

```
sidepanel.js ──sendMessage──> background.js ──tabs.sendMessage──> content.js
                                   │
                              port (ocr-channel)
                                   │
                              offscreen.js (Tesseract.js OCR)
```

- **Content script** (`content/content.js`): Collects image URLs/data from `<img>`, CSS backgrounds, `<canvas>`, and `<picture>` elements. Filters out tracking pixels and tiny images.
- **Background service worker** (`background/background.js`): Orchestrator. Fetches cross-origin images as base64 (CORS-free in SW context), manages offscreen document lifecycle, sends images to OCR one-at-a-time via a dedicated port.
- **Offscreen document** (`offscreen/offscreen.js`): Runs Tesseract.js with WASM. Pre-initializes the worker on load. Preprocesses images (grayscale, contrast, upscale) before recognition. Communicates exclusively via `chrome.runtime.connect` port (`ocr-channel`).
- **Side panel** (`sidepanel/`): UI with progress bar, image cards with thumbnails and confidence badges, extractive summarizer, and copy-to-clipboard buttons. Receives progress/results via `chrome.runtime.onMessage` filtered by `target: 'sidepanel'`.

### Message flow

1. Side panel sends `START_SCAN` to background
2. Background sends `EXTRACT_IMAGES` to content script
3. Content script returns `{ images, pageTitle, pageUrl }`
4. Background fetches images as base64, sends to offscreen via port (`OCR_IMAGE` / `OCR_RESULT`)
5. Background broadcasts `PROGRESS_UPDATE` and `SCAN_COMPLETE` / `SCAN_ERROR` to side panel

### Why ports instead of sendMessage for OCR

`chrome.runtime.sendMessage` broadcasts to ALL extension listeners. The sidepanel's `onMessage` handler would intercept messages meant for the offscreen document and interfere with callbacks. The `chrome.runtime.connect` port creates a dedicated point-to-point channel between background and offscreen.

### Key constraints

- Service workers have no DOM, no `FileReader`, no `canvas` — base64 encoding uses `Uint8Array` + `btoa()` in chunks.
- Offscreen documents are needed for Tesseract.js because it requires Web Workers + WASM compilation, which the service worker context doesn't support.
- `workerBlobURL: false` is mandatory for Tesseract.js in MV3 (CSP blocks blob URLs).
- CSP must include `'wasm-unsafe-eval'` for WASM compilation in extension pages.
- `lib/tesseract/*` must be declared in `web_accessible_resources`.

## Tesseract.js Bundling

All Tesseract files must be local (MV3 blocks CDN loads from extension pages):
- `lib/tesseract/tesseract.min.js` — main library (loaded via `<script>` in offscreen.html)
- `lib/tesseract/worker.min.js` — web worker script
- `lib/tesseract/*.wasm.js` — WASM core variants (SIMD/LSTM combinations)
- `lib/tesseract/eng.traineddata.gz` — English language data (~10MB, downloaded separately)

`scripts/copy-tesseract.js` copies the first four from `node_modules`. The language data must be downloaded from the tessdata repo.

## Debugging

- Background service worker logs: click "Service worker" link on `chrome://extensions` page. Logs prefixed with `[BG]`.
- Offscreen document logs: open `chrome://inspect/#other`, find the offscreen page. Logs prefixed with `[OCR]`.
- Sidepanel: right-click the panel → Inspect. Standard DevTools.
- Content script: page's normal DevTools console.
