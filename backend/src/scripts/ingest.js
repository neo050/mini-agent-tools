// backend/src/scripts/ingest.js
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { Document } from '@langchain/core/documents';
import { PDFLoader } from '@langchain/community/document_loaders/fs/pdf';
import { TextLoader } from 'langchain/document_loaders/fs/text';
import { DocxLoader } from '@langchain/community/document_loaders/fs/docx';
import { getVectorStore } from '../tools/rag.js';
import { pool } from '../db/index.js';

/**
 * INGEST SCRIPT WITH PER-FILE DYNAMIC CHUNKING
 * -------------------------------------------
 * What this script does:
 * 1) Scans ./data/docs for {pdf,docx,txt,md}.
 * 2) For each file:
 *    - Loads raw pages (for PDF) or a single text blob (docx/txt/md).
 *    - Computes stats: avg chars/page, number of "low-text" pages (likely images), etc.
 *    - Dynamically picks chunking params (chunkSize/overlap) + thresholds per *file*.
 *    - Skips "image-only" pages and (optionally) entire files with too many such pages.
 *    - Splits with a splitter configured per-file and adds to the vector store.
 * 3) Before inserting, removes any previous rows from `docs` that match the same source file
 *    in metadata (prevents duplicates when re-running ingest).
 *
 * Notes:
 * - Requires `pdf-parse` for PDF and `mammoth` for DOCX.
 * - Indexes (HNSW/IVF) need NOT be recreated; they survive re-ingest.
 */

// -----------------------------
// Resolve current file/dir
// -----------------------------
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// -----------------------------
// Configuration (fallbacks)
// You can override via env if you like.
// -----------------------------
const DOCS_DIR = path.resolve(__dirname, '../../data/docs');

// These are *fallbacks*; real values are chosen per-file by `pickChunkParams`.
const DEFAULT_CHUNK_SIZE = Number(process.env.CHUNK_SIZE ?? 700);
const DEFAULT_CHUNK_OVERLAP = Number(process.env.CHUNK_OVERLAP ?? 150);

// Base heuristic thresholds. Per-file logic will refine them.
const BASE_MIN_TEXT_CHARS_PER_PAGE = Number(process.env.MIN_TEXT_CHARS_PER_PAGE ?? 220); // after removing whitespace
const BASE_SKIP_FILE_IF_LOW_TEXT_RATIO = Number(process.env.SKIP_FILE_IF_LOW_TEXT_RATIO ?? 0.6); // skip file if >=60% low-text pages

// -----------------------------
// Helpers
// -----------------------------

/**
 * Compute basic text stats for an array of Document objects:
 * - lengths: array of non-whitespace char counts
 * - avg, min, max, total
 */
function basicStats(docs) {
  const lengths = docs.map(d => (d.pageContent || '').replace(/\s+/g, '').length);
  const total = lengths.reduce((a, b) => a + b, 0);
  const avg = lengths.length ? total / lengths.length : 0;
  const min = lengths.length ? Math.min(...lengths) : 0;
  const max = lengths.length ? Math.max(...lengths) : 0;
  return { lengths, total, avg, min, max };
}

/**
 * Decide per-file chunking + thresholds from content density.
 * We look at avg chars per "unit" (page for PDFs, single blob for DOCX/TXT)
 * and set both chunking params and the low-text skip ratio/thresholds.
 */
function pickChunkParams(avgCharsPerUnit) {
  // Start from base thresholds; adjust per density.
  let minTextCharsPerPage = BASE_MIN_TEXT_CHARS_PER_PAGE;
  let skipRatio = BASE_SKIP_FILE_IF_LOW_TEXT_RATIO;

  let chunkSize = DEFAULT_CHUNK_SIZE;
  let chunkOverlap = DEFAULT_CHUNK_OVERLAP;

  if (avgCharsPerUnit >= 3000) {
    // Heavy text (e.g., legal docs / dense reports)
    chunkSize = 950;
    chunkOverlap = Math.round(chunkSize * 0.22);
    minTextCharsPerPage = Math.max(minTextCharsPerPage, 240);
    skipRatio = Math.max(skipRatio, 0.6);
  } else if (avgCharsPerUnit >= 1500) {
    // Medium density (policies, agreements, many paragraphs)
    chunkSize = 700;
    chunkOverlap = Math.round(chunkSize * 0.22);
    minTextCharsPerPage = Math.max(minTextCharsPerPage, 220);
    skipRatio = Math.max(skipRatio, 0.55);
  } else {
    // Short/snippet-like pages (lots of headings/bullets)
    chunkSize = 500;
    chunkOverlap = Math.round(chunkSize * 0.28); // a bit more overlap to preserve context
    minTextCharsPerPage = Math.max(minTextCharsPerPage, 200);
    skipRatio = Math.max(skipRatio, 0.5);
  }

  return { chunkSize, chunkOverlap, minTextCharsPerPage, skipRatio };
}

/**
 * Returns true if the text looks like it came from an image-only page (needs OCR).
 * We count non-whitespace characters and compare to the per-file threshold.
 */
function isLowText(text, threshold) {
  const len = (text || '').replace(/\s+/g, '').length;
  return len < threshold;
}

/**
 * Load a single file into array of Document objects BEFORE splitting.
 * Adds consistent metadata: { source, page } (page for PDFs, null otherwise).
 * Returns { docs, stats, chosen } for logging and downstream splitting.
 */
async function loadOneFileWithStats(filePath) {
  const file = path.basename(filePath);
  const isPdf = /\.pdf$/i.test(file);
  const isDocx = /\.docx$/i.test(file);
  const isTextLike = /\.(txt|md)$/i.test(file);

  let loader;
  if (isPdf) {
    loader = new PDFLoader(filePath, { splitPages: true }); // page granularity
  } else if (isDocx) {
    loader = new DocxLoader(filePath); // mammoth extracts plain text
  } else if (isTextLike) {
    loader = new TextLoader(filePath);
  } else {
    console.warn(`[SKIP] Unsupported file extension: ${file}`);
    return { docs: [], stats: null, chosen: null };
  }

  try {
    const raw = await loader.load();

    // Compute initial stats (pre-filtering)
    const { avg: avgChars } = basicStats(raw);
    const chosen = pickChunkParams(avgChars);

    if (!isPdf) {
      // DOCX/TXT/MD path:
      const totalLen = raw.reduce((a, d) => a + (d.pageContent || '').replace(/\s+/g, '').length, 0);
      if (isDocx && totalLen < chosen.minTextCharsPerPage) {
        console.warn(`[OCR NEEDED][SKIP FILE] ${file} has too little extractable text (DOCX). Total non-ws chars=${totalLen}.`);
        return { docs: [], stats: { type: 'docx', totalUnits: 1, avgCharsPerUnit: totalLen }, chosen };
      }

      const docs = raw.map((d) => {
        d.metadata = { ...d.metadata, source: file, page: null };
        return d;
      });

      // Log per-file stats
      console.log(
        `[ANALYZE][${file}] type=${isDocx ? 'docx' : 'text'} | totalUnits=${docs.length} | ` +
        `avgCharsPerUnit=${Math.round(avgChars)} | chosen: chunk=${chosen.chunkSize}, overlap=${chosen.chunkOverlap}, ` +
        `minText=${chosen.minTextCharsPerPage}, skipRatio=${chosen.skipRatio}`
      );

      return { docs, stats: { type: isDocx ? 'docx' : 'text', totalUnits: docs.length, avgCharsPerUnit: avgChars }, chosen };
    }

    // PDF path:
    // Decide which pages to keep/skip using the per-file minText threshold.
    const pageLowFlags = raw.map((d) => isLowText(d.pageContent, chosen.minTextCharsPerPage));
    const totalPages = raw.length;
    const lowCount = pageLowFlags.filter(Boolean).length;
    const lowRatio = totalPages ? lowCount / totalPages : 0;

    if (totalPages > 0 && lowRatio >= chosen.skipRatio) {
      console.warn(
        `[OCR NEEDED][SKIP FILE] ${file} – ${lowCount}/${totalPages} pages look scanned ` +
        `(>= ${(chosen.skipRatio * 100).toFixed(0)}%).`
      );
      return {
        docs: [],
        stats: { type: 'pdf', totalUnits: totalPages, avgCharsPerUnit: avgChars, lowCount, lowRatio },
        chosen
      };
    }

    const kept = raw.filter((d, i) => {
      if (pageLowFlags[i]) {
        console.warn(`[OCR NEEDED][SKIP PAGE] ${file} page=${d.metadata?.loc?.pageNumber ?? 'n/a'} has too little text`);
        return false;
      }
      return true;
    });

    const docs = kept.map((d) => {
      const pageNum = d.metadata?.loc?.pageNumber ?? null;
      d.metadata = { ...d.metadata, source: file, page: pageNum };
      return d;
    });

    console.log(
      `[ANALYZE][${file}] type=pdf | pages(total=${totalPages}, kept=${docs.length}, low=${lowCount}, ` +
      `lowRatio=${(lowRatio * 100).toFixed(1)}%) | avgCharsPerPage=${Math.round(avgChars)} | ` +
      `chosen: chunk=${chosen.chunkSize}, overlap=${chosen.chunkOverlap}, minText=${chosen.minTextCharsPerPage}, skipRatio=${chosen.skipRatio}`
    );

    return { docs, stats: { type: 'pdf', totalUnits: totalPages, avgCharsPerUnit: avgChars, lowCount, lowRatio }, chosen };
  } catch (err) {
    console.error(`[ERROR] Failed loading ${file}:`, err);
    return { docs: [], stats: null, chosen: null };
  }
}

/**
 * Per-file splitting with per-file chunk params.
 * We split each file's docs batch with its own splitter (chunkSize/overlap).
 */
async function loadDocsAndSplitPerFile() {
  if (!fs.existsSync(DOCS_DIR)) {
    console.warn(`[WARN] Docs dir does not exist, creating: ${DOCS_DIR}`);
    fs.mkdirSync(DOCS_DIR, { recursive: true });
  }

  const files = fs.readdirSync(DOCS_DIR).filter((f) => /\.(pdf|txt|md|docx)$/i.test(f));
  if (files.length === 0) {
    console.warn(`[WARN] No files found under: ${DOCS_DIR}`);
  }

  // Cleanup: remove previous rows for these sources to avoid duplicates
  if (files.length > 0) {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM docs WHERE metadata->>'source' = ANY($1::text[]) RETURNING id`,
        [files]
      );
      console.log(`[CLEANUP] Removed ${rowCount} existing chunks for sources: ${files.join(', ')}`);
    } catch (e) {
      console.error('[CLEANUP] Failed to delete existing rows by source:', e);
    }
  }

  const finalChunks = [];
  for (const file of files) {
    const fpath = path.join(DOCS_DIR, file);
    const { docs, chosen } = await loadOneFileWithStats(fpath);

    if (!docs || docs.length === 0) {
      console.warn(`[SKIP][${file}] No usable text units after filtering. (Likely needs OCR or unsupported.)`);
      continue;
    }

    // Split per-file with the chosen params
    const splitter = new RecursiveCharacterTextSplitter({
      chunkSize: chosen?.chunkSize ?? DEFAULT_CHUNK_SIZE,
      chunkOverlap: chosen?.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP,
    });

    const splitDocs = await splitter.splitDocuments(docs);
    const normalized = splitDocs.map(
      (d) => new Document({ pageContent: d.pageContent, metadata: d.metadata })
    );

    console.log(
      `[SPLIT][${file}] chunks=${normalized.length} (chunk=${chosen?.chunkSize ?? DEFAULT_CHUNK_SIZE}, ` +
      `overlap=${chosen?.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP})`
    );

    finalChunks.push(...normalized);
  }

  console.log(`[INFO] Prepared total ${finalChunks.length} chunks across ${files.length} file(s).`);
  return finalChunks;
}

// -----------------------------
// Main
// -----------------------------
(async () => {
  try {
    const splitDocs = await loadDocsAndSplitPerFile();
    if (splitDocs.length === 0) {
      console.warn('[WARN] Nothing to insert. Exiting gracefully.');
      process.exit(0);
    }

    console.log(`[INFO] Inserting ${splitDocs.length} chunks into vector store...`);
    const vs = await getVectorStore();
    await vs.addDocuments(splitDocs);

    console.log('[SUCCESS] Ingest completed.');
    console.log('[NOTE] Indexes (HNSW/IVF) do not need to be recreated. You may run `ANALYZE docs;` for better recall.');
    process.exit(0);
  } catch (e) {
    console.error('[FATAL] Ingest error:', e);
    process.exit(1);
  }
})();
