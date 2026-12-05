

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel,
  Table, TableRow, TableCell, WidthType, AlignmentType, BorderStyle,
} from 'docx';
import { config } from '../config.js';

const label = (key) =>
  String(key || '').replace(/_/g, ' ').replace(/\b\p{L}/u, (c) => c.toUpperCase());

const CELL_BORDERS = {
  top: { style: BorderStyle.SINGLE, size: 2, color: 'D8DEE8' },
  bottom: { style: BorderStyle.SINGLE, size: 2, color: 'D8DEE8' },
  left: { style: BorderStyle.SINGLE, size: 2, color: 'D8DEE8' },
  right: { style: BorderStyle.SINGLE, size: 2, color: 'D8DEE8' },
};

function cell(text, { bold = false, width = 34 } = {}) {
  return new TableCell({
    borders: CELL_BORDERS,
    width: { size: width, type: WidthType.PERCENTAGE },
    margins: { top: 90, bottom: 90, left: 140, right: 140 },
    children: [new Paragraph({ children: [new TextRun({ text: String(text ?? ''), bold, size: 20 })] })],
  });
}

export async function generateWord(fields, originalFile, meta = {}) {
  await fsp.mkdir(config.paths.outputs, { recursive: true });

  const baseName = path.basename(originalFile || 'documento', path.extname(originalFile || ''));
  const outPath = path.join(config.paths.outputs, `${sanitize(baseName)}.docx`);

  const entries = Object.entries(fields || {})
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    .sort(([a], [b]) => a.localeCompare(b));

  const children = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      alignment: AlignmentType.LEFT,
      children: [new TextRun({ text: meta.tipoDocumento ? label(meta.tipoDocumento) : 'Documento', bold: true })],
    }),
    new Paragraph({
      children: [new TextRun({ text: path.basename(originalFile || ''), color: '64748B', size: 18 })],
      spacing: { after: 240 },
    }),
  ];

  if (entries.length) {
    children.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          tableHeader: true,
          children: [cell('Campo', { bold: true, width: 34 }), cell('Valore', { bold: true, width: 66 })],
        }),
        ...entries.map(([key, value]) => new TableRow({
          children: [cell(label(key), { width: 34 }), cell(value, { width: 66 })],
        })),
      ],
    }));
  } else {
    children.push(new Paragraph({ children: [new TextRun({ text: 'Nessun campo estratto.', italics: true })] }));
  }

  if (meta.ocrText) {
    children.push(new Paragraph({
      heading: HeadingLevel.HEADING_2,
      children: [new TextRun({ text: 'Testo estratto', bold: true })],
      spacing: { before: 400, after: 160 },
    }));
    for (const line of String(meta.ocrText).slice(0, 20000).split('\n')) {
      children.push(new Paragraph({ children: [new TextRun({ text: line, size: 18 })] }));
    }
  }

  const doc = new Document({ sections: [{ children }] });
  const buffer = await Packer.toBuffer(doc);
  await fsp.writeFile(outPath, buffer);
  return outPath;
}

const sanitize = (name) => String(name).replace(/[^\w\-. ]+/g, '_').slice(0, 120) || 'documento';

export const wordExists = (p) => Boolean(p) && fs.existsSync(p);
