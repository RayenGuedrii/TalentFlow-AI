

import { normalizeText } from './normalizer.js';

function findLongestMatch(a, b, alo, ahi, blo, bhi, b2j) {
  let besti = alo;
  let bestj = blo;
  let bestsize = 0;

  let j2len = new Map();

  for (let i = alo; i < ahi; i++) {
    const newj2len = new Map();
    for (const j of b2j.get(a[i]) || []) {
      if (j < blo) continue;
      if (j >= bhi) break;
      const k = (j2len.get(j - 1) || 0) + 1;
      newj2len.set(j, k);
      if (k > bestsize) {
        besti = i - k + 1;
        bestj = j - k + 1;
        bestsize = k;
      }
    }
    j2len = newj2len;
  }

  while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
    besti--; bestj--; bestsize++;
  }
  while (
    besti + bestsize < ahi && bestj + bestsize < bhi
    && a[besti + bestsize] === b[bestj + bestsize]
  ) {
    bestsize++;
  }

  return [besti, bestj, bestsize];
}

function matchCount(a, b) {
  if (!a.length || !b.length) return 0;

  const b2j = new Map();
  for (let j = 0; j < b.length; j++) {
    const ch = b[j];
    if (!b2j.has(ch)) b2j.set(ch, []);
    b2j.get(ch).push(j);
  }

  let matched = 0;
  const queue = [[0, a.length, 0, b.length]];

  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const [i, j, size] = findLongestMatch(a, b, alo, ahi, blo, bhi, b2j);
    if (!size) continue;
    matched += size;
    if (alo < i && blo < j) queue.push([alo, i, blo, j]);
    if (i + size < ahi && j + size < bhi) queue.push([i + size, ahi, j + size, bhi]);
  }
  return matched;
}

export function ratio(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  const total = x.length + y.length;
  if (!total) return 1.0;
  return (2.0 * matchCount(x, y)) / total;
}

export function textSimilarity(a, b) {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return 0;
  return ratio(x, y);
}

export function tokenizeText(value) {
  const norm = normalizeText(value);
  if (!norm) return [];
  return norm.split(' ').filter((t) => t.length > 1);
}

export function tokenFuzzyMatch(token, text, minRatio = 0.82) {
  const t = normalizeText(token);
  const haystack = normalizeText(text);
  if (!t || !haystack) return false;

  for (const word of haystack.split(' ')) {
    if (word === t) return true;
    if (ratio(t, word) >= minRatio) return true;
  }
  return false;
}

export function countSimilarTokenMatches(tokens, text, threshold = 0.84) {
  if (!tokens?.length || !text) return 0;
  let count = 0;
  for (const token of tokens) {
    if (tokenFuzzyMatch(token, text, threshold)) count++;
  }
  return count;
}

export function hasFuzzyPersonMatch({ strongText, mediumText, genericText }, personTokens) {
  if (!personTokens?.length) return false;

  const strong = countSimilarTokenMatches(personTokens, strongText, 0.84);
  const medium = countSimilarTokenMatches(personTokens, mediumText, 0.84);
  const generic = countSimilarTokenMatches(personTokens, genericText, 0.88);

  if (personTokens.length === 1) return strong + medium + generic > 0;

  return strong >= 1
    || medium >= 2
    || (strong + medium) >= 2
    || (strong + medium + generic) >= 2;
}
