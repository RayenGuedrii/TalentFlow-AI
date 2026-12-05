

process.env.DB_PASSWORD = 'x'; process.env.SESSION_SECRET = 'y';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from '../src/fuzzy.js';
import { shouldApplyReclassification } from '../src/ai/reclassifier.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const eq = (l, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b);
  ok ? pass++ : (fail++, console.log(`FAIL ${l}\n  got ${JSON.stringify(a)}\n  exp ${JSON.stringify(b)}`)); };

const vectors = JSON.parse(fs.readFileSync(path.join(here, 'difflib-vectors.json'), 'utf8'));
let worst = 0, mismatches = 0;
for (const { a, b, r } of vectors) {
  const delta = Math.abs(F.ratio(a, b) - r);
  if (delta > worst) worst = delta;
  if (delta > 1e-12) mismatches++;
}
eq(`difflib parity over ${vectors.length} vectors`, mismatches, 0);
eq('max delta is zero', worst, 0);

eq('bianchi/biancki', F.tokenFuzzyMatch('bianchi', 'anna biancki'), true);
eq('ferrari/ferrarl', F.tokenFuzzyMatch('ferrari', 'luca ferrarl'), true);
eq('esposito/espositq', F.tokenFuzzyMatch('esposito', 'espositq'), true);
eq('short name too strict', F.tokenFuzzyMatch('rossi', 'mario rossl'), false);
eq('exact still matches', F.tokenFuzzyMatch('rossi', 'mario rossi'), true);
eq('unrelated name', F.tokenFuzzyMatch('rossi', 'giuseppe verdi'), false);
eq('empty safe', F.tokenFuzzyMatch('', 'mario'), false);

eq('tokenize', F.tokenizeText('Mario A. Rossi'), ['mario', 'rossi']);
eq('tokenize empty', F.tokenizeText('  '), []);

const tokens = F.tokenizeText('mario rossi');
eq('strong single hit', F.hasFuzzyPersonMatch(
  { strongText: 'mario rossi', mediumText: '', genericText: '' }, tokens), true);
eq('two medium hits', F.hasFuzzyPersonMatch(
  { strongText: '', mediumText: 'rossi mario', genericText: '' }, tokens), true);

eq('one weak hit rejected', F.hasFuzzyPersonMatch(
  { strongText: '', mediumText: '', genericText: 'mario' }, tokens), false);
eq('no tokens', F.hasFuzzyPersonMatch({ strongText: 'x' }, []), false);

eq('single token anywhere', F.hasFuzzyPersonMatch(
  { strongText: '', mediumText: '', genericText: 'rossi' }, ['rossi']), true);

const v = (t, c) => ({ tipo_documento_finale: t, confidence: c, reason: '' });
eq('confident disagreement wins', shouldApplyReclassification('generico', v('cedolino', 0.9)), true);
eq('low confidence ignored', shouldApplyReclassification('generico', v('cedolino', 0.3)), false);
eq('agreement is a no-op', shouldApplyReclassification('cedolino', v('cedolino', 0.99)), false);

eq('never downgrade to generico', shouldApplyReclassification('cedolino', v('generico', 0.99)), false);
eq('generico to generico', shouldApplyReclassification('generico', v('generico', 0.99)), false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
