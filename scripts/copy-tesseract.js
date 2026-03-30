const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const destDir = path.join(projectRoot, 'lib', 'tesseract');

// Ensure dest directory exists
fs.mkdirSync(destDir, { recursive: true });

// Files to copy from tesseract.js dist
const tesseractDist = path.join(projectRoot, 'node_modules', 'tesseract.js', 'dist');
const filesToCopy = [
  { src: path.join(tesseractDist, 'tesseract.min.js'), dest: 'tesseract.min.js' },
  { src: path.join(tesseractDist, 'worker.min.js'), dest: 'worker.min.js' },
];

// WASM core files from tesseract.js-core
const corePath = path.join(projectRoot, 'node_modules', 'tesseract.js-core');
const coreFiles = fs.readdirSync(corePath).filter(f => f.endsWith('.wasm.js'));
coreFiles.forEach(f => {
  filesToCopy.push({ src: path.join(corePath, f), dest: f });
});

// Copy each file
filesToCopy.forEach(({ src, dest }) => {
  const destPath = path.join(destDir, dest);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, destPath);
    console.log(`Copied: ${dest}`);
  } else {
    console.warn(`Not found: ${src}`);
  }
});

// Check for language data
const langSrc = path.join(projectRoot, 'node_modules', 'tesseract.js', 'lang-data', 'eng.traineddata.gz');
if (fs.existsSync(langSrc)) {
  fs.copyFileSync(langSrc, path.join(destDir, 'eng.traineddata.gz'));
  console.log('Copied: eng.traineddata.gz');
} else {
  console.log('\nNote: eng.traineddata.gz not found in tesseract.js package.');
  console.log('You may need to download it from:');
  console.log('https://github.com/naptha/tessdata/blob/gh-pages/4.0.0/eng.traineddata.gz');
}

console.log('\nDone! Tesseract files copied to lib/tesseract/');
