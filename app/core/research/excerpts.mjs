// Splits documents into passages, scores them against a question by plain word overlap (no model),
// and picks the best ones within a character budget; code picks what the local model reads, so the model never roams the folder.
// This module provides chunking, scoring, and selection utilities for the Neon assistant's research pipeline.

export const STOP = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'do', 'does', 'for', 'from', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its',
  'of', 'on', 'or', 'so', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'to', 'was', 'what', 'when', 'where',
  'which', 'who', 'why', 'will', 'with', 'you', 'your', 'about', 'each', 'one', 'more', 'most', 'other', 'some', 'such', 'only', 'also', 'not',
  'no', 'yes', 'has', 'have', 'had', 'been', 'being', 'were', 'our', 'we', 'us', 'my', 'me'
]);

function collapseWhitespace(text) {
  return text.replace(/\s+/g, ' ').trim();
}

// Pieces of at most `size` characters; each next piece starts `overlap` characters before the previous one ended. A cut lands on a space when
// there is one in the last 200 characters of the piece. (Rewritten by hand: the drafted loop pushed every piece twice.)
function splitPage(text, size, overlap) {
  if (text.length <= size) return [text];
  const pieces = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) { const sp = text.lastIndexOf(' ', end - 1); if (sp >= Math.max(start + 1, end - 200)) end = sp; }
    pieces.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return pieces.filter(Boolean);
}

export function chunkPages(file, pages, { size = 1500, overlap = 200 } = {}) {
  const chunks = [];

  for (let i = 0; i < pages.length; i++) {
    const pageText = collapseWhitespace(pages[i]);
    if (!pageText) continue;

    const pieces = splitPage(pageText, size, overlap);
    for (const piece of pieces) {
      chunks.push({
        file: file,
        page: i + 1,
        text: piece
      });
    }
  }

  return chunks;
}


export function terms(text) {
  const lower = text.toLowerCase();
  // Split on anything that is not a letter or digit.
  const rawWords = lower.split(/[^a-z0-9]+/);
  
  const result = [];
  for (const word of rawWords) {
    if (word.length < 3) continue;
    if (STOP.has(word)) continue;
    result.push(word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word); // plurals fold: models -> model
  }
  return result;
}

export function scoreChunks(chunks, question) {
  const qTerms = terms(question);
  // Unique terms for scoring presence, but we need counts. 
  // "q = the unique terms of the question" -> implies we iterate over unique terms for the main score part?
  // "For each chunk, its score = for each q-term present in the chunk's terms: 1 + Math.log(1 + count...)"
  // This implies iterating over the set of unique question terms.
  const qUnique = [...new Set(qTerms)];

  const scored = chunks.map(chunk => {
    const cTerms = terms(chunk.text);
    const termCounts = new Map();
    for (const t of cTerms) {
      termCounts.set(t, (termCounts.get(t) || 0) + 1);
    }

    let score = 0;

    // 1. Term presence score
    for (const qTerm of qUnique) {
      if (termCounts.has(qTerm)) {
        const count = termCounts.get(qTerm);
        score += 1 + Math.log(1 + count);
      }
    }

    // 2. Consecutive pair bonus
    // "plus 2 extra for each pair of consecutive question terms (as they appear in the question's terms list) that appears as a consecutive pair in the chunk's terms"
    // We need to check if the sequence [qTerms[i], qTerms[i+1]] exists in cTerms.
    // Note: qTerms here is the full list including duplicates? "question's terms list". 
    // If question is "apple apple pie", terms are ['apple', 'apple', 'pie'].
    // Pairs: ('apple', 'apple'), ('apple', 'pie').
    // We should check these pairs in cTerms.
    for (let i = 0; i < qTerms.length - 1; i++) {
      const t1 = qTerms[i];
      const t2 = qTerms[i + 1];
      
      // Find if t1, t2 appear consecutively in cTerms.
      // We can scan cTerms for the pair.
      let found = false;
      for (let j = 0; j < cTerms.length - 1; j++) {
        if (cTerms[j] === t1 && cTerms[j + 1] === t2) {
          found = true;
          break;
        }
      }
      if (found) {
        score += 2;
      }
    }

    // 3. File name bonus
    const fileTerms = terms(chunk.file);
    for (const qTerm of qUnique) {
      if (fileTerms.includes(qTerm)) {
        score += 0.5;
      }
    }

    return { ...chunk, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    // Ties broken by file name then page ascending.
    if (a.file !== b.file) {
      return a.file < b.file ? -1 : 1;
    }
    return a.page - b.page;
  });

  return scored;
}

export function pickChunks(scored, { budget = 24000, maxPerFile = 6, minScore = 0.0001 } = {}) {
  const picked = [];
  let totalLength = 0;
  const fileCounts = new Map();

  for (const chunk of scored) {
    if (chunk.score < minScore) continue;

    const count = fileCounts.get(chunk.file) || 0;
    if (count >= maxPerFile) continue;

    const textLen = chunk.text.length;

    // Check budget
    if (totalLength + textLen > budget) {
      // "stop adding when the next chunk's text would make the total text length exceed budget"
      // "but always allow the first chunk even if it is longer, cut to budget"
      if (picked.length === 0) {
        const truncatedText = chunk.text.slice(0, budget);
        picked.push({ ...chunk, n: 1, text: truncatedText });
        totalLength += truncatedText.length;
        fileCounts.set(chunk.file, count + 1);
      }
      break; // Stop adding further chunks.
    }

    picked.push({ ...chunk, n: picked.length + 1 });
    totalLength += textLen;
    fileCounts.set(chunk.file, count + 1);
  }

  return picked;
}
