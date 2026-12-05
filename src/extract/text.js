

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import mammoth from 'mammoth';

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse');

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.tiff', '.tif', '.webp']);
const OCR_LANGS = process.env.OCR_LANGS || 'ita+eng';

let tesseractWorker = null;

async function getWorker() {
  if (tesseractWorker) return tesseractWorker;
  const { createWorker } = await import('tesseract.js');
  tesseractWorker = await createWorker(OCR_LANGS);
  return tesseractWorker;
}

export async function shutdownOcr() {
  if (tesseractWorker) {
    try { await tesseractWorker.terminate(); } catch {  }
    tesseractWorker = null;
  }
}

export function isGoodText(text) {
  const t = String(text || '').trim();
  if (t.length < 40) return false;
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (letters / t.length < 0.35) return false;
  const words = t.split(/\s+/).filter((w) => w.length > 1);
  return words.length >= 10;
}

async function ocrImage(filePath) {
  try {
    const worker = await getWorker();
    const { data } = await worker.recognize(filePath);
    return (data?.text || '').trim();
  } catch (err) {
    console.error('[ocr] failed on', path.basename(filePath), '-', err.message);
    return '';
  }
}

function hasPdftoppm() {
  return new Promise((resolve) => {
    const probe = spawn('pdftoppm', ['-v']);
    probe.on('error', () => resolve(false));
    probe.on('close', () => resolve(true));
  });
}

async function rasterisePdf(filePath, outDir) {
  return new Promise((resolve, reject) => {
    const child = spawn('pdftoppm', ['-r', '200', '-png', filePath, path.join(outDir, 'page')]);
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(stderr || `pdftoppm exited ${code}`));
      resolve();
    });
  });
}

async function ocrPdfPages(filePath) {
  if (!(await hasPdftoppm())) {
    console.warn('[ocr] pdftoppm not found — scanned PDFs cannot be read. Install poppler-utils.');
    return [];
  }
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'tf-pdf-'));
  try {
    await rasterisePdf(filePath, tmp);
    const pages = (await fsp.readdir(tmp)).filter((f) => f.endsWith('.png')).sort();
    const texts = [];
    for (const page of pages) texts.push(await ocrImage(path.join(tmp, page)));
    return texts;
  } catch (err) {
    console.error('[ocr] PDF rasterisation failed:', err.message);
    return [];
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export async function extractPdfPages(filePath) {
  let native = [];
  try {
    const buffer = await fsp.readFile(filePath);
    const parsed = await pdfParse(buffer, {

      pagerender: (pageData) =>
        pageData.getTextContent().then((content) =>
          content.items.map((i) => i.str).join(' ')),
    });
    native = String(parsed.text || '').split('\n\n').map((p) => p.trim());
  } catch (err) {
    console.warn('[extract] pdf text layer unreadable:', err.message);
  }

  const usable = native.filter(Boolean);
  if (usable.length && isGoodText(usable.join('\n'))) return usable;

  const ocred = await ocrPdfPages(filePath);
  const ocrUsable = ocred.filter((t) => t && t.trim());
  if (ocrUsable.length) return ocrUsable;

  return usable;
}

async function extractDocx(filePath) {
  const { value } = await mammoth.extractRawText({ path: filePath });
  return String(value || '').trim();
}

export async function extractTextUniversal(filePath) {
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.pdf') {
    const pages = (await extractPdfPages(filePath)).filter((p) => p && p.trim());
    if (pages.length) return { text: pages.join('\n\n'), pages };
    return { text: '', pages: [] };
  }

  if (ext === '.docx') {
    const text = await extractDocx(filePath);
    return { text, pages: text ? [text] : [] };
  }

  if (IMAGE_EXTENSIONS.has(ext)) {
    const text = await ocrImage(filePath);
    return { text, pages: text ? [text] : [] };
  }

  try {
    const text = (await fsp.readFile(filePath, 'utf8')).trim();
    return { text, pages: text ? [text] : [] };
  } catch {
    return { text: '', pages: [] };
  }
}

export function fileExists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}
