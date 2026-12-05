

import { chatJson } from './client.js';
import {
  getAllowedDocumentTypes, getDocumentSchema, normalizeDocumentType,
} from '../normalizer.js';

function buildSystemPrompt() {
  const allowedTypes = getAllowedDocumentTypes();

  const schemaLines = allowedTypes
    .filter((t) => t !== 'generico')
    .map((docType) => {
      const schema = getDocumentSchema(docType);
      const canonical = schema.canonicalFields;
      const required = schema.requiredFields;
      return [
        `TIPO: ${docType}`,
        `- campi canonici tipici: ${canonical.length ? canonical.join(', ') : 'nessuno'}`,
        `- campi più indicativi: ${required.length ? required.join(', ') : 'nessuno'}`,
      ].join('\n');
    });

  schemaLines.push([
    'TIPO: generico',
    '- usa questo tipo solo se i dati non sono sufficienti o non corrispondono chiaramente a nessuno schema',
  ].join('\n'));

  return `
Sei un classificatore di documenti business.

Riceverai:
1. il tipo documento proposto da un precedente parsing AI
2. i campi strutturati estratti dal documento

Il tuo compito è determinare il tipo documento finale basandoti PRINCIPALMENTE sui campi estratti.

Puoi usare SOLO uno di questi tipi canonici:
${JSON.stringify(allowedTypes)}

Schemi documentali di riferimento:
${schemaLines.join('\n\n')}

Regole:
- NON inventare nuovi tipi documento.
- Usa SOLO uno dei tipi canonici ammessi.
- Basati PRINCIPALMENTE sui campi strutturati, non sul testo OCR grezzo.
- Il tipo documento proposto in precedenza è solo un indizio, non è vincolante.
- Se i dati non sono sufficienti o non corrispondono chiaramente a nessuno schema, usa "generico".
- Se non sei sicuro, restituisci il tipo più probabile con confidence più bassa.
- Non usare sinonimi nel valore finale: restituisci sempre il tipo canonico.

Rispondi SOLO con JSON valido:
{
  "tipo_documento_finale": "uno dei tipi canonici ammessi",
  "confidence": 0.0,
  "reason": "breve motivazione"
}
`.trim();
}

export async function classifyDocumentFromFields(fields, tipoGpt = null) {
  try {
    const data = await chatJson({
      system: buildSystemPrompt(),
      user: JSON.stringify({ tipo_documento_proposto: tipoGpt, campi_estratti: fields }),
    });

    const tipoFinale = normalizeDocumentType(data.tipo_documento_finale || tipoGpt || 'generico');
    let confidence = Number.parseFloat(data.confidence);
    if (!Number.isFinite(confidence)) confidence = 0;

    return {
      tipo_documento_finale: tipoFinale,
      confidence: Math.max(0, Math.min(confidence, 1)),
      reason: String(data.reason || ''),
    };
  } catch (err) {
    return {
      tipo_documento_finale: normalizeDocumentType(tipoGpt),
      confidence: 0,
      reason: `fallback per errore classificazione GPT: ${err.message}`,
    };
  }
}

export function shouldApplyReclassification(original, verdict, minConfidence = 0.7) {
  const from = normalizeDocumentType(original);
  const to = verdict?.tipo_documento_finale;

  if (!to || to === from) return false;
  if (verdict.confidence < minConfidence) return false;
  if (to === 'generico' && from !== 'generico') return false;
  return true;
}
