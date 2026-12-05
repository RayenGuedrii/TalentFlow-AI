process.env.DB_PASSWORD='x'; process.env.SESSION_SECRET='y';
const V = await import('../src/ai/vector_store.js');
const E = await import('../src/ai/embeddings.js');
const S = await import('../src/services/search.js');

let pass=0,fail=0;
const eq=(l,a,b)=>{const ok=JSON.stringify(a)===JSON.stringify(b);
  ok?pass++:(fail++,console.log(`FAIL ${l}\n  got ${JSON.stringify(a)}\n  exp ${JSON.stringify(b)}`));};

const words = Array.from({length:500},(_,i)=>`w${i}`).join(' ');
const chunks = V.splitTextIntoChunks(words,220,40);
eq('chunk count', chunks.length, 3);
eq('first chunk size', chunks[0].split(' ').length, 220);

const tail = chunks[0].split(' ').slice(-40);
const head = chunks[1].split(' ').slice(0,40);
eq('overlap preserved', tail.join(' '), head.join(' '));
eq('short text one chunk', V.splitTextIntoChunks('solo poche parole').length, 1);
eq('empty text', V.splitTextIntoChunks('   '), []);

const text = V.buildTextForAi('cedolino','/up/busta_marzo.pdf',
  {nome:'Mario',cognome:'Rossi',vuoto:''},{netto:'1500'},'testo ocr');
eq('has type', text.includes('Tipo documento: cedolino'), true);
eq('has filename', text.includes('busta_marzo.pdf'), true);
eq('canonical first', text.indexOf('netto') < text.indexOf('Mario'), true);
eq('empty dropped', text.includes('vuoto'), false);

const prefix = V.buildChunkContextPrefix('cedolino','/up/x.pdf',{},{nome:'Mario'});
eq('prefix identity', prefix.includes('nome: Mario'), true);

eq('identical', E.cosine([1,0,0],[1,0,0]), 1);
eq('orthogonal', E.cosine([1,0,0],[0,1,0]), 0);
eq('negative clamped', E.cosine([1,0],[-1,0]), 0);
eq('null safe', E.cosine(null,[1,0]), 0);
eq('length mismatch', E.cosine([1,0],[1,0,0]), 0);

eq('semantic weight', S.WEIGHTS.semantic_weight, 0.45);
eq('person strong', S.WEIGHTS.person_strong_bonus, 0.55);
eq('no person penalty', S.WEIGHTS.penalty_no_person, -0.45);
eq('field match', S.WEIGHTS.structured_field_match_bonus, 0.40);
eq('weight count', Object.keys(S.WEIGHTS).length, 29);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
