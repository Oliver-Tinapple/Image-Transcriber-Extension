// Side panel UI — handles image scanning and displays OCR results

const scanBtn = document.getElementById('scan-btn');
const progressContainer = document.getElementById('progress-container');
const progressMessage = document.getElementById('progress-message');
const progressBarInner = document.getElementById('progress-bar-inner');
const resultsContainer = document.getElementById('results-container');
const errorContainer = document.getElementById('error-container');
const errorMessage = document.getElementById('error-message');
const retryBtn = document.getElementById('retry-btn');

let lastScanData = null;

scanBtn.addEventListener('click', startScan);
retryBtn.addEventListener('click', startScan);

function startScan() {
  resultsContainer.classList.add('hidden');
  errorContainer.classList.add('hidden');
  progressContainer.classList.remove('hidden');
  scanBtn.disabled = true;
  progressMessage.textContent = 'Finding images on page...';
  progressBarInner.style.width = '5%';

  chrome.runtime.sendMessage({ type: 'START_SCAN' });
}

// Listen for messages from background
chrome.runtime.onMessage.addListener((message) => {
  if (message.target !== 'sidepanel') return;

  switch (message.type) {
    case 'PROGRESS_UPDATE':
      handleProgress(message);
      break;
    case 'SCAN_COMPLETE':
      handleComplete(message);
      break;
    case 'SCAN_ERROR':
      handleError(message);
      break;
  }
});

function handleProgress(data) {
  progressMessage.textContent = data.message;
  if (data.current && data.total && data.total > 0) {
    let pct;
    if (data.phase === 'finding_images') {
      pct = 5;
    } else if (data.phase === 'fetching_images') {
      pct = 5 + Math.round((data.current / data.total) * 35);
    } else if (data.phase === 'ocr_processing') {
      pct = 40 + Math.round((data.current / data.total) * 55);
    } else {
      pct = Math.round((data.current / data.total) * 100);
    }
    progressBarInner.style.width = `${Math.min(pct, 95)}%`;
  }
}

function handleComplete(data) {
  progressBarInner.style.width = '100%';

  setTimeout(() => {
    progressContainer.classList.add('hidden');
    resultsContainer.classList.remove('hidden');
    scanBtn.disabled = false;

    lastScanData = data;

    // Page metadata
    document.getElementById('page-title').textContent = data.pageTitle || 'Untitled Page';
    document.getElementById('page-url').textContent = data.pageUrl || '';

    // Stats
    const ocrResults = data.ocrResults || [];
    const withText = ocrResults.filter(r => r.hasOcrText && r.confidence > 30);
    document.getElementById('results-stats').textContent =
      `${ocrResults.length} image${ocrResults.length !== 1 ? 's' : ''} scanned, ${withText.length} with text detected`;

    // Render image cards
    renderImageResults(ocrResults);

    // Render summary
    renderSummary(ocrResults);

    // Setup copy buttons
    setupCopyButtons(data);
  }, 300);
}

function handleError(data) {
  progressContainer.classList.add('hidden');
  errorContainer.classList.remove('hidden');
  scanBtn.disabled = false;
  errorMessage.textContent = data.error || 'An unknown error occurred.';
}

function renderImageResults(ocrResults) {
  const container = document.getElementById('image-results-content');
  container.innerHTML = '';

  const withText = ocrResults.filter(r => r.hasOcrText && r.confidence > 30);
  document.getElementById('image-count').textContent = withText.length;

  if (withText.length === 0) {
    if (ocrResults.length === 0) {
      container.innerHTML = '<p class="no-results">No images found on page.</p>';
    } else {
      container.innerHTML = '<p class="no-results">No text detected in images.</p>';
    }
    return;
  }

  withText.forEach(result => {
    const card = document.createElement('div');
    card.className = 'image-card';

    // Header with confidence badge
    const header = document.createElement('div');
    header.className = 'image-card-header';

    const label = document.createElement('span');
    label.textContent = `Image ${result.index + 1}`;

    const badge = document.createElement('span');
    badge.className = 'confidence-badge';
    const conf = Math.round(result.confidence);
    badge.textContent = `${conf}%`;
    if (conf >= 70) badge.classList.add('confidence-high');
    else if (conf >= 45) badge.classList.add('confidence-medium');
    else badge.classList.add('confidence-low');

    header.appendChild(label);
    header.appendChild(badge);
    card.appendChild(header);

    // Thumbnail
    if (result.imageUrl) {
      const thumbContainer = document.createElement('div');
      thumbContainer.className = 'image-card-thumbnail';
      const img = document.createElement('img');
      img.src = result.imageUrl;
      img.alt = result.alt || `Image ${result.index + 1}`;
      img.loading = 'lazy';
      thumbContainer.appendChild(img);
      card.appendChild(thumbContainer);
    }

    // Alt text — shown as primary description when available
    // Split on mid-line bullet characters so lists render with line breaks
    if (result.hasAlt && result.alt) {
      const altDiv = document.createElement('div');
      altDiv.className = 'image-card-alt';
      const altLabel = document.createElement('span');
      altLabel.className = 'alt-label';
      altLabel.textContent = 'Description';
      altDiv.appendChild(altLabel);

      // Split mid-line bullets onto their own lines
      const altFinal = splitBullets(result.alt);
      const altLines = altFinal.split('\n').filter(l => l.trim());
      const BULLET_LINE_RE = /^[\u2022\u2023\u25E6\u2043\u2219\u25CF\u25CB\u25AA\u25B8•\-\*\>]\s/;

      altLines.forEach(line => {
        const p = document.createElement('p');
        p.className = 'alt-text';
        const trimmed = line.trim();
        if (BULLET_LINE_RE.test(trimmed) || /^\d+[.)]\s/.test(trimmed)) {
          p.className += ' ocr-bullet';
        }
        p.textContent = trimmed;
        altDiv.appendChild(p);
      });
      card.appendChild(altDiv);
    }

    // OCR text — render with paragraph breaks, bullet, and numbered list structure
    const body = document.createElement('div');
    body.className = 'image-card-text';

    if (result.hasAlt && result.alt) {
      const ocrLabel = document.createElement('span');
      ocrLabel.className = 'ocr-label';
      ocrLabel.textContent = 'OCR Text';
      body.appendChild(ocrLabel);
    }

    // Split into paragraphs first (double newline), then lines within each
    const paragraphs = result.text.split(/\n\n+/);
    paragraphs.forEach(para => {
      if (!para.trim()) return;

      const paraDiv = document.createElement('div');
      paraDiv.className = 'ocr-paragraph';

      const lines = para.split('\n').filter(l => l.trim());
      lines.forEach(line => {
        const p = document.createElement('p');
        p.className = 'ocr-line';
        const trimmed = line.trim();
        // Detect bullet lines (symbols including ● ○)
        if (/^[\u2022\u2023\u25E6\u2043\u2219\u25CF\u25CB\u25AA\u25B8•\-\*\>]\s/.test(trimmed)) {
          p.className += ' ocr-bullet';
        // Detect numbered lists (1. or 2) etc.)
        } else if (/^\d+[.)]\s/.test(trimmed)) {
          p.className += ' ocr-numbered';
        }
        p.textContent = trimmed;
        paraDiv.appendChild(p);
      });

      body.appendChild(paraDiv);
    });
    card.appendChild(body);

    container.appendChild(card);
  });
}

// Shared helper: split mid-line bullet/numbered characters onto their own lines
function splitBullets(text) {
  const BULLET_CHARS = '\u2022\u2023\u25E6\u2043\u2219\u25CF\u25CB\u25AA\u25B8\u2013\u2014\u2015•';
  const re = new RegExp(`(?<=\\S)\\s+([${BULLET_CHARS}\\-\\*>])\\s`, 'g');
  let result = text.replace(re, '\n$1 ');
  result = result.replace(/(?<=\S)\s+(\d+[.)]\s)/g, '\n$1');
  return result;
}

function setupCopyButtons(data) {
  document.getElementById('copy-all-btn').onclick = () => {
    copyToClipboard(buildFullTranscript(data), 'copy-all-btn');
  };
  document.getElementById('copy-summary-btn').onclick = () => {
    const summaryText = document.getElementById('summary-content').textContent;
    copyToClipboard(summaryText, 'copy-summary-btn');
  };
}

function buildFullTranscript(data) {
  let output = `# ${data.pageTitle}\n${data.pageUrl}\n\n`;

  const ocrWithText = (data.ocrResults || []).filter(r => r.hasOcrText && r.confidence > 30);

  if (ocrWithText.length > 0) {
    output += '## Text from Images\n\n';
    ocrWithText.forEach(r => {
      output += `### Image ${r.index + 1} (${Math.round(r.confidence)}% confidence)\n`;
      if (r.hasAlt && r.alt) {
        output += splitBullets(r.alt) + '\n\n';
      } else {
        output += `${r.text}\n\n`;
      }
    });
  }

  const summaryText = document.getElementById('summary-content').textContent;
  if (summaryText && !summaryText.startsWith('Not enough')) {
    output += `## Summary\n\n${summaryText}\n`;
  }

  return output;
}

// ==========================================================
// Extractive Summarizer — adapted for image OCR text
// ==========================================================

const STOP_WORDS = new Set([
  'a','an','the','and','or','but','in','on','at','to','for','of','with','by',
  'from','is','are','was','were','be','been','being','have','has','had','do',
  'does','did','will','would','could','should','may','might','shall','can',
  'this','that','these','those','it','its','i','me','my','we','our','you',
  'your','he','him','his','she','her','they','them','their','what','which',
  'who','whom','how','when','where','why','if','then','than','so','no','not',
  'only','very','just','about','above','after','before','between','into',
  'through','during','each','few','more','most','other','some','such','all',
  'also','as','up','out','over','under','again','further','once','here',
  'there','both','same','own','too','s','t','don','re','ve','ll','d','m',
]);

function splitIntoSegments(text) {
  // Split on newlines first to preserve list/bullet structure,
  // then split longer lines into sentences
  const lines = text.split(/\n+/).map(l => l.trim()).filter(Boolean);
  const segments = [];

  for (const line of lines) {
    // Strip bullet prefixes for scoring but keep them for display
    const cleaned = line.replace(/^[\u2022\u2023\u25E6\u2043\u2219\u25CF\u25CB\u25AA\u25B8•\-\*\>]+\s*/, '').trim();
    if (!cleaned || cleaned.length < 10) continue;

    // Try splitting into sentences if line is long
    const sentences = cleaned.split(/(?<=[.!?])\s+(?=[A-Z"])/);
    for (const s of sentences) {
      const trimmed = s.trim();
      const wordCount = trimmed.split(/\s+/).length;
      if (wordCount >= 3 && trimmed.length >= 10) {
        segments.push(trimmed);
      }
    }
  }

  return segments;
}

function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, '')
    .split(/\s+/)
    .filter(w => w.length > 1 && !STOP_WORDS.has(w));
}

function buildWordFrequency(sentences) {
  const freq = {};
  for (const sentence of sentences) {
    for (const word of tokenize(sentence)) {
      freq[word] = (freq[word] || 0) + 1;
    }
  }
  const maxFreq = Math.max(...Object.values(freq), 1);
  for (const word in freq) {
    freq[word] /= maxFreq;
  }
  return freq;
}

function scoreSentences(sentences, wordFreq) {
  return sentences.map((sentence, idx) => {
    const words = tokenize(sentence);
    if (words.length === 0) return { sentence, score: 0, idx };

    // Word frequency score
    const freqScore = words.reduce((sum, w) => sum + (wordFreq[w] || 0), 0) / words.length;

    // Position score
    const posRatio = idx / Math.max(sentences.length, 1);
    let posScore = 0;
    if (posRatio < 0.15) posScore = 1.0 - (posRatio / 0.15) * 0.5;
    else if (posRatio > 0.95) posScore = 0.4;
    else posScore = 0.2;

    // Length score — medium-length sentences preferred
    const wordCount = words.length;
    let lenScore;
    if (wordCount >= 8 && wordCount <= 30) lenScore = 1.0;
    else if (wordCount > 30) lenScore = 0.6;
    else lenScore = 0.4;

    // Entity score (capital letters indicate proper nouns)
    const capitalWords = sentence.match(/\b[A-Z][a-z]+/g) || [];
    const entityScore = Math.min(capitalWords.length / Math.max(words.length, 1), 0.3);

    const totalScore = (freqScore * 0.45)
                     + (posScore  * 0.25)
                     + (lenScore  * 0.10)
                     + (entityScore * 0.20);

    return { sentence, score: totalScore, idx };
  });
}

function summarize(ocrResults) {
  // Prefer alt text when available (usually cleaner than OCR), fall back to OCR
  const texts = ocrResults
    .filter(r => r.hasOcrText && r.confidence > 30)
    .map(r => (r.hasAlt && r.alt) ? splitBullets(r.alt) : r.text);

  const fullText = texts.join('\n\n');

  if (fullText.trim().length < 30) {
    return 'Not enough text detected in images to generate a summary.';
  }

  const segments = splitIntoSegments(fullText);
  if (segments.length === 0) {
    return 'Not enough text detected in images to generate a summary.';
  }

  // For short texts (slides, cards), pick the 2 most important sentences
  // rather than returning everything verbatim (which duplicates the transcription)
  if (segments.length <= 5) {
    if (segments.length <= 2) {
      // Only 1-2 sentences — return as-is, can't condense further
      return segments.map(s => {
        let text = s.trim();
        if (!/[.!?]$/.test(text)) text += '.';
        return text;
      }).join(' ');
    }
    const wordFreq = buildWordFrequency(segments);
    const scored = scoreSentences(segments, wordFreq);
    const top = scored
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .sort((a, b) => a.idx - b.idx);
    return top.map(s => {
      let text = s.sentence.trim();
      if (!/[.!?]$/.test(text)) text += '.';
      return text;
    }).join(' ');
  }

  const wordFreq = buildWordFrequency(segments);
  const scored = scoreSentences(segments, wordFreq);

  // Pick ~40% of segments, min 3, max 10
  const count = Math.max(3, Math.min(10, Math.round(segments.length * 0.40)));
  const topSegments = scored
    .slice()
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .sort((a, b) => a.idx - b.idx);

  return topSegments
    .map(s => {
      let text = s.sentence.trim();
      if (!/[.!?]$/.test(text)) text += '.';
      return text;
    })
    .join(' ');
}

function renderSummary(ocrResults) {
  const container = document.getElementById('summary-content');
  const summaryText = summarize(ocrResults);
  container.textContent = summaryText;
}

async function copyToClipboard(text, btnId) {
  try {
    await navigator.clipboard.writeText(text);
    const btn = document.getElementById(btnId);
    const originalText = btn.textContent;
    btn.textContent = 'Copied!';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.textContent = originalText;
      btn.classList.remove('copied');
    }, 1500);
  } catch (err) {
    console.error('Copy failed:', err);
  }
}
