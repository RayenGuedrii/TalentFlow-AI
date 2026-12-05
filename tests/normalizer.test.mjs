import * as N from '../src/normalizer.js';
import { parseMrz, looksLikePassport } from '../src/extract/mrz.js';

let pass=0, fail=0;
const eq=(label,a,b)=>{const ok=JSON.stringify(a)===JSON.stringify(b);
  ok?pass++:(fail++,console.log(`FAIL ${label}\n  got ${JSON.stringify(a)}\n  exp ${JSON.stringify(b)}`));};

eq('busta paga', N.normalizeDocumentType('busta paga'),'cedolino');
eq('Curriculum Vitae', N.normalizeDocumentType('Curriculum Vitae'),'curriculum');
eq('ticket ryanair', N.normalizeDocumentType('ticket ryanair'),'biglietto');
eq('passeport', N.normalizeDocumentType('passeport'),'passaporto');
eq('ordine di acquisto', N.normalizeDocumentType('ordine di acquisto'),'ordine_acquisto');
eq('nonsense', N.normalizeDocumentType('qualcosa'),'generico');
eq('null', N.normalizeDocumentType(null),'generico');
eq('typeMatches generico', N.documentTypeMatches('generico','generico'), false);

eq('accents', N.normalizeText('Società  PERÒ-x'),'societa pero x');

eq('it money', N.parseNumericValue('40.000,50 €'),40000.5);
eq('en money', N.parseNumericValue('$1,200.00'),1200);
eq('plain', N.parseNumericValue('40000'),40000);
eq('thousands dot', N.parseNumericValue('1.250'),1250);

const iso=d=>d&&d.toISOString().slice(0,10);
eq('iso', iso(N.tryParseDateValue('2026-03-04')),'2026-03-04');
eq('it date', iso(N.tryParseDateValue('04/03/2026')),'2026-03-04');
eq('long it', iso(N.tryParseDateValue('4 marzo 2026')),'2026-03-04');
eq('mrz date', iso(N.tryParseDateValue('260304')),'2026-03-04');
eq('bad date', N.tryParseDateValue('boh'),null);

eq('flatten nested', N.flattenDocumentFields({
  trattenute:{irpef:'120,50', tfr:''},
  skills:['SQL','Python'],
  experience_details:[{role:'Dev',company:'ACME'},{role:'Lead',company:'X'}],
}), {
  trattenute_irpef:'120,50',
  skills:'SQL, Python',
  experience_details_1_role:'Dev', experience_details_1_company:'ACME',
  experience_details_2_role:'Lead', experience_details_2_company:'X',
});

const canon = N.extractCanonicalFieldsOnly('contratto',
  {retribuzione_lorda_annuale:'45000', nome_datore_lavoro:'ACME Srl', sede_centrale:'Milano'});
eq('canonical ral', canon.ral,'45000');
eq('canonical datore', canon.datore_lavoro,'ACME Srl');
eq('canonical no junk', 'sede_centrale' in canon, false);

const canon2 = N.extractCanonicalFieldsOnly('contratto', {sede_centrale:'Milano'});
eq('no false ral', canon2.ral, undefined);

const canon3 = N.extractCanonicalFieldsOnly('bonifico', {importo_totale_bonifico:'250,00'});
eq('partial importo', canon3.importo,'250,00');

eq('field alias', N.normalizeQueryFieldName('cedolino','netto_busta'),'netto');
eq('field alias 2', N.normalizeQueryFieldName('contratto','retribuzione lorda annuale'),'ral');
eq('field fallback', N.normalizeQueryFieldName('cedolino','campo inventato'),'campo_inventato');

eq('skill token', N.skillMatch('sql','sql expert'), true);
eq('skill miss', N.skillMatch('sql','cucina'), false);

const mrz = parseMrz(`
GARBAGE LINE
P<ITAROSSI<<MARIO<<<<<<<<<<<<<<<<<<<<<<<<<<<
YA12345676ITA8503124M2603041ZE184226B<<<<10
`);
eq('mrz cognome', mrz.cognome,'Rossi');
eq('mrz nome', mrz.nome,'Mario');
eq('mrz numero', mrz.numero_passaporto,'YA1234567');
eq('mrz nascita', mrz.data_nascita,'1985-03-12');
eq('mrz scadenza', mrz.data_scadenza,'2026-03-04');
eq('mrz sesso', mrz.sesso,'M');
eq('mrz junk', parseMrz('nothing here'), {});
eq('passport detect', looksLikePassport('REPUBBLICA PASSPORT'), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
