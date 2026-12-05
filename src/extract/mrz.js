

const TD3_LINE = /^[A-Z0-9<]{40,50}$/;

export function findMrzLines(ocrText) {
  const candidates = String(ocrText || '')
    .toUpperCase()
    .split('\n')
    .map((line) => line.replace(/[^A-Z0-9<]/g, ''))
    .filter((line) => TD3_LINE.test(line));

  for (let i = 0; i < candidates.length - 1; i++) {
    if (candidates[i].startsWith('P<')) return [candidates[i], candidates[i + 1]];
  }
  return candidates.length >= 2 ? candidates.slice(-2) : [];
}

const yymmdd = (raw) => {
  if (!/^\d{6}$/.test(raw)) return null;
  const yy = Number(raw.slice(0, 2));
  const century = yy < 50 ? 2000 : 1900;
  const mm = raw.slice(2, 4);
  const dd = raw.slice(4, 6);
  if (Number(mm) < 1 || Number(mm) > 12 || Number(dd) < 1 || Number(dd) > 31) return null;
  return `${century + yy}-${mm}-${dd}`;
};

const clean = (s) => s.replace(/</g, ' ').replace(/\s+/g, ' ').trim();

export function parseMrz(ocrText) {
  const lines = findMrzLines(ocrText);
  if (lines.length < 2) return {};

  const [l1, l2] = lines;
  const out = {};

  const nameField = l1.slice(5);
  const [surnameRaw, givenRaw] = nameField.split('<<');
  const cognome = clean(surnameRaw || '');
  const nome = clean(givenRaw || '');

  if (cognome) out.cognome = titleCase(cognome);
  if (nome) out.nome = titleCase(nome);
  if (cognome || nome) out.nome_completo = titleCase(`${nome} ${cognome}`.trim());

  const nazionalita = clean(l1.slice(2, 5));
  if (nazionalita) out.nazionalita = nazionalita;

  const numero = clean(l2.slice(0, 9));
  if (numero) out.numero_passaporto = numero;

  const nascita = yymmdd(l2.slice(13, 19));
  if (nascita) out.data_nascita = nascita;

  const scadenza = yymmdd(l2.slice(21, 27));
  if (scadenza) out.data_scadenza = scadenza;

  const sesso = l2[20];
  if (sesso === 'M' || sesso === 'F') out.sesso = sesso;

  return out;
}

const titleCase = (s) =>
  s.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());

export const looksLikePassport = (text) => {
  const t = String(text || '').toLowerCase();
  return t.includes('passport') || t.includes('passeport') || t.includes('passaporto');
};
