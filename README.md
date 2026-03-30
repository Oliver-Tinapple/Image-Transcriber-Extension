# Image Transcriber

A Chrome extension that extracts and summarizes text from images on any webpage using local OCR. No API keys, no cloud services, no data leaves your browser -- all processing happens locally via Tesseract.js with WebAssembly.

## What It Does

Image Transcriber scans any webpage for images, runs optical character recognition on each one, and presents the extracted text in a clean side panel. It handles `<img>` tags, CSS background images, `<canvas>` elements, and `<picture>` sources. Tracking pixels and tiny images are automatically filtered out.

### Features

| Feature | Description |
|---------|-------------|
| Local OCR | Tesseract.js with WASM runs entirely in the browser |
| Side panel UI | Results displayed with image thumbnails, confidence badges, and progress bar |
| Extractive summarizer | Highlights the most important text across all scanned images |
| Copy to clipboard | One-click copy for any extracted text block |
| Cross-origin support | Service worker fetches images regardless of CORS restrictions |
| Image preprocessing | Grayscale conversion, contrast enhancement, and upscaling before OCR |
| Zero configuration | No API keys, accounts, or setup required |

## How It Works

Four execution contexts communicate via Chrome messaging APIs:

```
Side Panel  -->  Background Service Worker  -->  Content Script (collects images)
                        |
                   Port (ocr-channel)
                        |
                 Offscreen Document (Tesseract.js OCR)
```

1. The **content script** finds all images on the current page
2. The **background service worker** fetches each image as base64 (bypassing CORS)
3. The **offscreen document** runs Tesseract.js with WASM to perform OCR
4. Results stream back to the **side panel** with a progress bar and confidence scores

The offscreen document is necessary because Tesseract.js requires Web Workers and WASM compilation, which the service worker context does not support. Communication uses a dedicated `chrome.runtime.connect` port to avoid message broadcast interference.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Platform | Chrome Extension, Manifest V3 |
| OCR Engine | Tesseract.js 5.1 with WASM |
| Language | Vanilla JavaScript |
| Language Data | English trained data (eng.traineddata.gz, ~10MB) |
| UI | Chrome Side Panel API, HTML/CSS |

## Installation

### Prerequisites

- Node.js (for setup script)
- Chrome or Chromium-based browser

### Setup

```bash
git clone https://github.com/Oliver-Tinapple/image-transcriber.git
cd image-transcriber

# Install Tesseract.js
npm install

# Copy WASM files from node_modules to lib/
node scripts/copy-tesseract.js

# Download English language data (~10MB)
curl -L -o lib/tesseract/eng.traineddata.gz \
  "https://github.com/naptha/tessdata/raw/gh-pages/4.0.0/eng.traineddata.gz"
```

### Load in Chrome

1. Open `chrome://extensions/`
2. Enable **Developer mode** (toggle in top-right)
3. Click **Load unpacked**
4. Select the `image-transcriber/` directory

Click the extension icon on any page to open the side panel, then click "Scan" to extract text from all images.

## Project Structure

```
transcriber-extension/
  background/
    background.js        # Service worker -- orchestrates scanning, fetches images
  content/
    content.js           # Collects image URLs from the page DOM
  offscreen/
    offscreen.html       # Hosts Tesseract.js worker
    offscreen.js         # Runs OCR with preprocessing
  sidepanel/
    sidepanel.html       # Side panel UI
    sidepanel.js         # Renders results, progress, and summaries
    sidepanel.css        # Styles
  scripts/
    copy-tesseract.js    # Copies WASM files from node_modules
  lib/
    tesseract/           # Local Tesseract.js bundle (WASM, worker, language data)
  icons/                 # Extension icons
  manifest.json          # Chrome extension manifest
```

## Privacy

All OCR processing happens locally in the browser. No images or text are sent to any server. The extension requires `<all_urls>` host permission solely to fetch cross-origin images for local processing.

## What It Could Be Used For

- Extracting text from screenshots, diagrams, and infographics
- Making image-based content searchable and copyable
- Accessibility: reading text embedded in images
- Research: quickly pulling quotes from image-heavy articles
- Digitizing notes, whiteboards, or handwritten content photographed and posted online

## License

MIT License. See [LICENSE](LICENSE) for details.
