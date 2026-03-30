// Offscreen document — runs Tesseract.js OCR engine
// Uses a dedicated port for background ↔ offscreen communication

let tesseractWorker = null;
let port = null;

// Pre-check that Tesseract loaded
if (typeof Tesseract === 'undefined') {
  console.error('[OCR] FATAL: Tesseract global not found. Script failed to load.');
} else {
  console.log('[OCR] Tesseract.js loaded, version:', Tesseract.version || 'unknown');
}

async function getWorker() {
  if (tesseractWorker) return tesseractWorker;

  const extensionUrl = chrome.runtime.getURL('lib/tesseract/');
  console.log('[OCR] Initializing Tesseract worker...');
  console.log('[OCR]   workerPath:', extensionUrl + 'worker.min.js');
  console.log('[OCR]   corePath:', extensionUrl);
  console.log('[OCR]   langPath:', extensionUrl);

  try {
    tesseractWorker = await Tesseract.createWorker('eng', 1, {
      workerPath: extensionUrl + 'worker.min.js',
      corePath: extensionUrl,
      langPath: extensionUrl,
      workerBlobURL: false,
      gzip: true,
      logger: (info) => {
        console.log('[OCR] Tesseract logger:', info.status, info.progress);
      }
    });
    console.log('[OCR] Tesseract worker initialized successfully!');
  } catch (err) {
    console.error('[OCR] Failed to create Tesseract worker:', err);
    console.error('[OCR] Error name:', err.name, 'Message:', err.message);
    throw err;
  }

  return tesseractWorker;
}

// Pre-initialize worker on load so it's ready when images arrive
(async () => {
  try {
    await getWorker();
    console.log('[OCR] Worker pre-initialized and ready');
  } catch (err) {
    console.error('[OCR] Worker pre-initialization failed:', err);
  }
})();

// Image preprocessing for better OCR accuracy
function preprocessImage(dataUrl) {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const img = new Image();

    img.onload = () => {
      canvas.width = img.width;
      canvas.height = img.height;
      ctx.drawImage(img, 0, 0);

      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = imageData.data;

      // Convert to grayscale and increase contrast
      for (let i = 0; i < data.length; i += 4) {
        const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const enhanced = gray > 128 ? Math.min(255, gray * 1.2) : Math.max(0, gray * 0.8);
        data[i] = data[i + 1] = data[i + 2] = enhanced;
      }

      ctx.putImageData(imageData, 0, 0);

      // Upscale small images for better OCR accuracy
      if (canvas.width < 300 || canvas.height < 300) {
        const scale = Math.max(300 / canvas.width, 300 / canvas.height, 2);
        const upscaled = document.createElement('canvas');
        upscaled.width = Math.round(canvas.width * scale);
        upscaled.height = Math.round(canvas.height * scale);
        const upCtx = upscaled.getContext('2d');
        upCtx.imageSmoothingEnabled = true;
        upCtx.imageSmoothingQuality = 'high';
        upCtx.drawImage(canvas, 0, 0, upscaled.width, upscaled.height);
        resolve(upscaled.toDataURL('image/png'));
      } else {
        resolve(canvas.toDataURL('image/png'));
      }
    };

    img.onerror = () => {
      console.warn('[OCR] Image preprocessing failed, using original');
      resolve(dataUrl);
    };
    img.src = dataUrl;
  });
}

// Extract only high-confidence text from Tesseract's structured recognition data.
// Uses per-line word confidence to filter out noise from graphics/photos.
// Returns an array of { text, isBlockStart, isParaStart, fillsWidth } for each accepted line.
function extractConfidentLines(data) {
  const result = [];

  for (let bi = 0; bi < (data.blocks || []).length; bi++) {
    const block = data.blocks[bi];
    let blockHasContent = false;
    const blockWidth = block.bbox ? (block.bbox.x1 - block.bbox.x0) : 0;

    for (let pi = 0; pi < (block.paragraphs || []).length; pi++) {
      const paragraph = block.paragraphs[pi];
      let paraHasContent = false;

      for (const line of (paragraph.lines || [])) {
        const words = line.words || [];
        if (words.length === 0) continue;

        // Calculate average word confidence for this line
        const avgConf = words.reduce((sum, w) => sum + w.confidence, 0) / words.length;
        if (avgConf < 50) continue;

        // Build line text from all words (line already passed avg confidence check)
        const lineText = words
          .map(w => w.text)
          .join(' ')
          .trim();

        if (!lineText) continue;
        if (!/[a-zA-Z]/.test(lineText)) continue;

        const wordTexts = lineText.split(/\s+/);

        // Skip scattered single characters
        if (wordTexts.length >= 3) {
          const singleChars = wordTexts.filter(w => w.length === 1 && /[a-zA-Z]/.test(w)).length;
          if (singleChars / wordTexts.length > 0.5) continue;
        }

        // Skip very short fragments (noise from edges of graphics)
        if (lineText.length < 8 && wordTexts.length < 3) continue;

        // Skip lines with too many brackets/special chars
        const specialChars = lineText.match(/[\[\]{}|\\<>~`@#^_]/g) || [];
        if (specialChars.length > lineText.length * 0.2) continue;

        // Check if this line fills most of the block width (suggests text wrapping)
        const lineWidth = line.bbox ? (line.bbox.x1 - line.bbox.x0) : 0;
        const fillsWidth = blockWidth > 0 && lineWidth > 0 && (lineWidth / blockWidth) > 0.85;

        result.push({
          text: lineText,
          isBlockStart: !blockHasContent,
          isParaStart: !paraHasContent,
          fillsWidth
        });
        blockHasContent = true;
        paraHasContent = true;
      }
    }
  }

  return result;
}

// Build final text from extracted lines.
// - Separate Tesseract blocks with blank lines (these are visually distinct regions)
// - Separate paragraphs within blocks with blank lines
// - Only join lines that fill the block width AND continue lowercase (true wraps)
// - Preserve intentional line breaks (short lines, lines starting with uppercase)
// - Detect bullet lists and keep them as separate lines
function buildText(lines) {
  if (lines.length === 0) return '';

  const output = [];
  let currentParagraph = [];

  // Bullet pattern: includes ● (\u25CF), ○ (\u25CB), and standard bullet chars
  const BULLET_RE = /^[\u2022\u2023\u25E6\u2043\u2219\u25CF\u25CB\u25AA\u25B8•\-\*\>]\s/;
  const NUMBERED_RE = /^\d+[.)]\s/;
  const isBulletText = text => BULLET_RE.test(text) || NUMBERED_RE.test(text);

  function flushParagraph() {
    if (currentParagraph.length === 0) return;

    const hasBullets = currentParagraph.some(l => isBulletText(l.text));

    if (hasBullets) {
      // Smart join: group consecutive non-bullet lines with spaces,
      // but keep bullet/numbered lines on their own line
      const parts = [];
      let textRun = [];

      for (const line of currentParagraph) {
        if (isBulletText(line.text)) {
          if (textRun.length > 0) {
            parts.push(textRun.map(l => l.text).join(' '));
            textRun = [];
          }
          parts.push(line.text);
        } else {
          textRun.push(line);
        }
      }
      if (textRun.length > 0) {
        parts.push(textRun.map(l => l.text).join(' '));
      }
      output.push(parts.join('\n'));
    } else {
      // Smart join using bbox width: only merge a line with the next if it
      // fills the block width AND the next line starts lowercase (continuation).
      // Otherwise preserve the line break — it's intentional.
      const parts = [];
      for (let i = 0; i < currentParagraph.length; i++) {
        const line = currentParagraph[i];
        const nextLine = currentParagraph[i + 1];
        parts.push(line.text);
        if (nextLine && line.fillsWidth && /^[a-z]/.test(nextLine.text)) {
          parts.push(' ');
        } else if (nextLine) {
          parts.push('\n');
        }
      }
      output.push(parts.join(''));
    }
    currentParagraph = [];
  }

  // Heuristic: detect if a line is a heading
  // (short, no sentence-ending punctuation, followed by longer body text)
  function looksLikeHeading(lineText, nextLineText) {
    const words = lineText.split(/\s+/);
    if (words.length > 7) return false;                // headings are short
    if (/[.!?;,]$/.test(lineText.trim())) return false; // headings don't end with punctuation
    if (!nextLineText) return false;
    const nextWords = nextLineText.split(/\s+/);
    return nextWords.length > words.length * 1.5;       // next line is substantially longer
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // New block or new paragraph = flush and start fresh
    if (line.isBlockStart && output.length > 0) {
      flushParagraph();
    } else if (line.isParaStart && currentParagraph.length > 0) {
      flushParagraph();
    }

    // Check if this line is a heading — flush it as its own paragraph
    const nextLine = i + 1 < lines.length ? lines[i + 1] : null;
    if (currentParagraph.length === 0 && nextLine && looksLikeHeading(line.text, nextLine.text)) {
      output.push(line.text);
      continue;
    }

    currentParagraph.push(line);
  }

  flushParagraph();
  let text = output.join('\n\n');

  // Post-process: split mid-line bullet characters onto their own lines.
  // Tesseract sometimes puts multiple bullet points on one line.
  const midBulletRe = /(?<=\S)\s+([\u2022\u2023\u25E6\u2043\u2219\u25CF\u25CB\u25AA\u25B8•])\s/g;
  text = text.replace(midBulletRe, '\n$1 ');

  // Also split mid-line numbered items (e.g. "text 1. next item")
  const midNumberedRe = /(?<=\S)\s+(\d+[.)]\s)/g;
  text = text.replace(midNumberedRe, '\n$1');

  return text;
}

async function processImage(imageData) {
  console.log('[OCR] Processing image index:', imageData.index);
  try {
    const worker = await getWorker();
    const processedDataUrl = await preprocessImage(imageData.dataUrl);
    console.log('[OCR] Image preprocessed, running recognize...');
    const { data } = await worker.recognize(processedDataUrl);
    // Use structured block/line/word data for confidence-based filtering
    const confidentLines = extractConfidentLines(data);
    const text = buildText(confidentLines);
    console.log('[OCR] Image', imageData.index, ':', text.length, 'chars, confidence:', Math.round(data.confidence));
    return {
      index: imageData.index,
      text,
      confidence: data.confidence,
      alt: imageData.alt,
      hasAlt: imageData.hasAlt,
      hasOcrText: text.length > 0
    };
  } catch (error) {
    console.error('[OCR] Error on image', imageData.index, ':', error);
    return {
      index: imageData.index,
      text: '',
      confidence: 0,
      alt: imageData.alt,
      hasAlt: imageData.hasAlt,
      hasOcrText: false,
      error: error.message
    };
  }
}

// Connect to background via port (dedicated channel, no broadcast interference)
function connectPort() {
  port = chrome.runtime.connect({ name: 'ocr-channel' });
  console.log('[OCR] Port connected to background');

  port.onMessage.addListener(async (message) => {
    console.log('[OCR] Port message received:', message.type);

    if (message.type === 'OCR_IMAGE') {
      const result = await processImage(message.image);
      port.postMessage({ type: 'OCR_RESULT', result });
    }

    if (message.type === 'PING') {
      port.postMessage({ type: 'PONG' });
    }
  });

  port.onDisconnect.addListener(() => {
    console.log('[OCR] Port disconnected');
    port = null;
  });
}

connectPort();
