// Content script — collects images from the page DOM

function collectImages() {
  const images = [];
  const seen = new Set();

  // 1. Standard <img> elements
  document.querySelectorAll('img').forEach(img => {
    const src = img.currentSrc || img.src;
    if (!src || seen.has(src)) return;
    if (isTrackingPixel(img)) return;

    // Use naturalWidth/Height if loaded, otherwise fall back to rendered size
    const rect = img.getBoundingClientRect();
    const width = img.naturalWidth || img.width || Math.round(rect.width);
    const height = img.naturalHeight || img.height || Math.round(rect.height);

    seen.add(src);
    images.push({
      type: 'img',
      url: src,
      alt: img.alt || null,
      width,
      height,
      hasAlt: !!(img.alt && img.alt.trim().length > 0)
    });
  });

  // 2. CSS background images
  document.querySelectorAll('*').forEach(el => {
    const bg = window.getComputedStyle(el).backgroundImage;
    if (!bg || bg === 'none') return;

    const urlMatch = bg.match(/url\(["']?(.*?)["']?\)/);
    if (!urlMatch || !urlMatch[1] || seen.has(urlMatch[1])) return;
    if (urlMatch[1].startsWith('data:image/svg')) return;

    const rect = el.getBoundingClientRect();
    if (rect.width < 50 || rect.height < 50) return;

    seen.add(urlMatch[1]);
    images.push({
      type: 'background',
      url: urlMatch[1],
      alt: null,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      hasAlt: false
    });
  });

  // 3. <canvas> elements — snapshot to data URL
  document.querySelectorAll('canvas').forEach(canvas => {
    if (canvas.width < 50 || canvas.height < 50) return;
    try {
      const dataUrl = canvas.toDataURL('image/png');
      if (dataUrl === 'data:,') return;
      images.push({
        type: 'canvas',
        dataUrl: dataUrl,
        url: null,
        alt: null,
        width: canvas.width,
        height: canvas.height,
        hasAlt: false
      });
    } catch (e) {
      // SecurityError from tainted canvas — skip
    }
  });

  // 4. <picture> elements
  document.querySelectorAll('picture').forEach(picture => {
    const img = picture.querySelector('img');
    if (!img) return;
    const src = img.currentSrc || img.src;
    if (!src || seen.has(src)) return;

    const rect = img.getBoundingClientRect();
    const width = img.naturalWidth || img.width || Math.round(rect.width);
    const height = img.naturalHeight || img.height || Math.round(rect.height);

    seen.add(src);
    images.push({
      type: 'picture',
      url: src,
      alt: img.alt || null,
      width,
      height,
      hasAlt: !!(img.alt && img.alt.trim().length > 0)
    });
  });

  return images;
}

function isTrackingPixel(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  // If dimensions are unknown (0x0), e.g. lazy-loaded image not yet rendered,
  // fall back to the rendered bounding box size
  if (w === 0 && h === 0) {
    const rect = img.getBoundingClientRect();
    // If rendered size is also 0 (completely hidden), still include it —
    // it might just be off-screen or lazy. Only skip if we KNOW it's tiny.
    if (rect.width === 0 && rect.height === 0) return false; // unknown, include it
    return rect.width < 50 && rect.height < 50;
  }

  return (w <= 2 && h <= 2) || (w < 50 && h < 50);
}

// Listen for messages from background
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'EXTRACT_IMAGES') {
    const images = collectImages();
    sendResponse({
      images,
      pageTitle: document.title,
      pageUrl: window.location.href
    });
  }
});
