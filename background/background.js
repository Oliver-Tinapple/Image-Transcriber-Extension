// Background service worker — orchestrates image OCR pipeline

// Open side panel when extension icon is clicked
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// === Port-based communication with offscreen document ===
let ocrPort = null;
let ocrPortReady = false;
let pendingOcrResolve = null;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'ocr-channel') {
    console.log('[BG] OCR port connected');
    ocrPort = port;
    ocrPortReady = true;

    port.onMessage.addListener((message) => {
      if (message.type === 'OCR_RESULT' && pendingOcrResolve) {
        pendingOcrResolve(message.result);
        pendingOcrResolve = null;
      }
      if (message.type === 'PONG') {
        console.log('[BG] Received PONG from offscreen');
      }
    });

    port.onDisconnect.addListener(() => {
      console.log('[BG] OCR port disconnected');
      ocrPort = null;
      ocrPortReady = false;
      if (pendingOcrResolve) {
        pendingOcrResolve({ text: '', confidence: 0, hasOcrText: false, error: 'Port disconnected' });
        pendingOcrResolve = null;
      }
    });
  }
});

// === Offscreen Document Management ===
async function ensureOffscreenDocument() {
  if (ocrPort && ocrPortReady) {
    console.log('[BG] OCR port already connected');
    return;
  }

  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL('offscreen/offscreen.html')]
  });

  if (contexts.length > 0 && !ocrPort) {
    // Stale offscreen document exists but port is dead (e.g. after extension reload).
    // Close it so we can create a fresh one.
    console.log('[BG] Closing stale offscreen document...');
    await chrome.offscreen.closeDocument();
  }

  if (contexts.length === 0 || !ocrPort) {
    console.log('[BG] Creating offscreen document...');
    await chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Running Tesseract.js OCR engine for image text extraction'
    });
  }

  console.log('[BG] Waiting for OCR port connection...');
  for (let attempt = 0; attempt < 50; attempt++) {
    if (ocrPort && ocrPortReady) {
      console.log('[BG] OCR port is ready');
      return;
    }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('Offscreen document failed to connect via port');
}

// === Send a single image to offscreen for OCR via the port ===
function ocrSingleImage(imageData) {
  return new Promise((resolve) => {
    if (!ocrPort) {
      console.error('[BG] OCR port not connected');
      resolve({
        index: imageData.index, text: '', confidence: 0,
        alt: imageData.alt, hasAlt: imageData.hasAlt,
        hasOcrText: false, error: 'OCR port not connected'
      });
      return;
    }

    pendingOcrResolve = resolve;

    const timeout = setTimeout(() => {
      if (pendingOcrResolve === resolve) {
        console.warn('[BG] OCR timeout for image', imageData.index);
        pendingOcrResolve = null;
        resolve({
          index: imageData.index, text: '', confidence: 0,
          alt: imageData.alt, hasAlt: imageData.hasAlt,
          hasOcrText: false, error: 'OCR timeout'
        });
      }
    }, 60000);

    try {
      ocrPort.postMessage({ type: 'OCR_IMAGE', image: imageData });
    } catch (err) {
      console.error('[BG] Failed to send image via port:', err);
      clearTimeout(timeout);
      pendingOcrResolve = null;
      resolve({
        index: imageData.index, text: '', confidence: 0,
        alt: imageData.alt, hasAlt: imageData.hasAlt,
        hasOcrText: false, error: err.message
      });
      return;
    }

    const origResolve = resolve;
    pendingOcrResolve = (result) => {
      clearTimeout(timeout);
      origResolve(result);
    };
  });
}

// === Image Fetching (CORS-free in service worker) ===
async function fetchImageAsBase64(imageUrl) {
  try {
    const response = await fetch(imageUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const blob = await response.blob();
    // Accept any content type — some servers return images without proper MIME types
    // (e.g. extensionless URLs, CDN proxies). Let Tesseract handle validation.
    const mimeType = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png';

    const arrayBuffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    let binary = '';
    const chunkSize = 8192;
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
      const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
      binary += String.fromCharCode.apply(null, chunk);
    }
    const base64 = btoa(binary);
    return `data:${mimeType};base64,${base64}`;
  } catch (error) {
    console.warn('[BG] Failed to fetch image:', imageUrl, error.message);
    return null;
  }
}

// Fallback: ask the content script to convert an image to data URL via canvas
async function fetchImageViaContentScript(tabId, imageUrl) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (url) => {
        return new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || img.width;
            canvas.height = img.naturalHeight || img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            try {
              resolve(canvas.toDataURL('image/png'));
            } catch (e) {
              resolve(null);
            }
          };
          img.onerror = () => resolve(null);
          img.src = url;
        });
      },
      args: [imageUrl]
    });
    return result.result;
  } catch (err) {
    console.warn('[BG] Content script image fallback failed:', err.message);
    return null;
  }
}

// === Main Image Scan Pipeline ===
async function handleImageScan(tabId) {
  console.log('[BG] Starting image scan for tab:', tabId);

  // Step 1: Collect images from the page
  let contentData;
  try {
    contentData = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_IMAGES' });
  } catch (error) {
    console.log('[BG] Content script not injected, trying programmatic injection');
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content/content.js']
      });
      await new Promise(r => setTimeout(r, 300));
      contentData = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_IMAGES' });
    } catch (injectError) {
      console.error('[BG] Cannot inject content script:', injectError);
      broadcastToSidePanel({
        type: 'SCAN_ERROR',
        error: 'Cannot access this page. The extension cannot run on browser internal pages (chrome://, about:, etc.).'
      });
      return;
    }
  }

  const { images, pageTitle, pageUrl } = contentData;
  console.log('[BG] Found', images.length, 'images');

  broadcastToSidePanel({
    type: 'PROGRESS_UPDATE',
    phase: 'finding_images',
    current: 0,
    total: images.length,
    message: `Found ${images.length} image${images.length !== 1 ? 's' : ''} on page.`
  });

  // Step 2: Filter images worth OCR-ing
  const ocrCandidates = images.filter(img => {
    if (img.width && img.height && (img.width < 50 || img.height < 50)) return false;
    if (img.url && img.url.startsWith('data:image/svg')) return false;
    return true;
  });
  console.log('[BG] OCR candidates after filtering:', ocrCandidates.length);

  if (ocrCandidates.length === 0) {
    broadcastToSidePanel({
      type: 'SCAN_COMPLETE',
      pageTitle, pageUrl, ocrResults: [], imageUrls: []
    });
    return;
  }

  // Step 3: Fetch all images as base64 data URLs
  const imageDataUrls = [];
  for (let i = 0; i < ocrCandidates.length; i++) {
    const img = ocrCandidates[i];
    let dataUrl;

    if (img.dataUrl) {
      dataUrl = img.dataUrl;
    } else if (img.url && img.url.startsWith('data:')) {
      dataUrl = img.url;
    } else if (img.url) {
      dataUrl = await fetchImageAsBase64(img.url);
      // Fallback: if service worker fetch failed (e.g. file:// URLs, CORS),
      // try converting via content script canvas
      if (!dataUrl) {
        console.log('[BG] Primary fetch failed, trying content script fallback for:', img.url.substring(0, 80));
        dataUrl = await fetchImageViaContentScript(tabId, img.url);
      }
    }

    if (dataUrl) {
      imageDataUrls.push({ ...img, dataUrl, originalIndex: i });
    } else {
      console.warn('[BG] Skipping image (all fetch methods failed):', img.url?.substring(0, 80));
    }

    broadcastToSidePanel({
      type: 'PROGRESS_UPDATE',
      phase: 'fetching_images',
      current: i + 1,
      total: ocrCandidates.length,
      message: `Fetching image ${i + 1} of ${ocrCandidates.length}...`
    });
  }

  console.log('[BG] Successfully fetched', imageDataUrls.length, 'images');

  // Step 4: OCR each image via offscreen document
  if (imageDataUrls.length > 0) {
    try {
      await ensureOffscreenDocument();
    } catch (err) {
      console.error('[BG] Failed to set up offscreen document:', err);
      broadcastToSidePanel({
        type: 'SCAN_ERROR',
        error: 'Failed to initialize OCR engine. Please try again.'
      });
      return;
    }

    const ocrResults = [];
    for (let i = 0; i < imageDataUrls.length; i++) {
      const img = imageDataUrls[i];

      broadcastToSidePanel({
        type: 'PROGRESS_UPDATE',
        phase: 'ocr_processing',
        current: i + 1,
        total: imageDataUrls.length,
        message: `OCR processing image ${i + 1} of ${imageDataUrls.length}...`
      });

      console.log('[BG] Sending image', i + 1, '/', imageDataUrls.length, 'to OCR');
      const result = await ocrSingleImage({
        dataUrl: img.dataUrl,
        index: img.originalIndex,
        alt: img.alt,
        hasAlt: img.hasAlt
      });

      // Attach the image URL for thumbnail display
      result.imageUrl = img.url || img.dataUrl;
      ocrResults.push(result);
      console.log('[BG] Image', i + 1, 'done:', result.hasOcrText ? result.text.substring(0, 60) : '(no text)');
    }

    broadcastToSidePanel({
      type: 'SCAN_COMPLETE',
      pageTitle, pageUrl, ocrResults
    });
  } else {
    broadcastToSidePanel({
      type: 'SCAN_COMPLETE',
      pageTitle, pageUrl, ocrResults: []
    });
  }
}

// === Message Router ===
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'START_SCAN') {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      if (tab) {
        handleImageScan(tab.id);
      }
    });
  }
});

function broadcastToSidePanel(message) {
  chrome.runtime.sendMessage({ ...message, target: 'sidepanel' }).catch(() => {});
}
