

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
const examplePath = path.join(root, '.env.example');

console.log('\n=== Preparazione ambiente ===\n');

if (!fs.existsSync(envPath)) {
  if (!fs.existsSync(examplePath)) {
    console.error('[env] Neither .env nor .env.example found. Is this the backend folder?');
    process.exit(1);
  }
  fs.copyFileSync(examplePath, envPath);
  console.log('[env] .env created from .env.example');
} else {
  console.log('[env] .env found');
}

let lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
let changed = false;

const read = (key) => {
  const line = lines.find((l) => l.trim().startsWith(`${key}=`));
  if (!line) return null;
  let value = line.slice(line.indexOf('=') + 1);

  if (!/^\s*["']/.test(value)) value = value.split('#')[0];
  return value.trim().replace(/^["']|["']$/g, '');
};

const write = (key, raw) => {
  const idx = lines.findIndex((l) => l.trim().startsWith(`${key}=`));
  const line = `${key}=${raw}`;
  if (idx >= 0) lines[idx] = line; else lines.push(line);
  changed = true;
};

if (!read('SESSION_SECRET')) {
  write('SESSION_SECRET', crypto.randomBytes(32).toString('hex'));
  console.log('[env] SESSION_SECRET generated');
} else {
  console.log('[env] SESSION_SECRET present');
}

for (const key of ['DB_PASSWORD', 'INITIAL_ADMIN_PASSWORD', 'OPENAI_API_KEY']) {
  const idx = lines.findIndex((l) => l.trim().startsWith(`${key}=`));
  if (idx < 0) continue;
  const rawValue = lines[idx].slice(lines[idx].indexOf('=') + 1);
  const alreadyQuoted = /^\s*".*"\s*$/.test(rawValue);
  if (!alreadyQuoted && /[#\s]/.test(rawValue.trim()) && rawValue.trim()) {
    write(key, `"${rawValue.trim()}"`);
    console.log(`[env] ${key} quoted (it contained # or a space)`);
  }
}

if (changed) fs.writeFileSync(envPath, lines.join('\r\n'));

const missing = [];
if (!read('DB_PASSWORD')) missing.push('DB_PASSWORD        (your SQL Server password)');
if (!read('OPENAI_API_KEY')) missing.push('OPENAI_API_KEY     (needed for parsing, search, matching)');

const adminUser = read('INITIAL_ADMIN_USER');
const adminPass = read('INITIAL_ADMIN_PASSWORD');
if (!adminUser || !adminPass) {
  missing.push('INITIAL_ADMIN_USER / INITIAL_ADMIN_PASSWORD  (your login, 10+ characters)');
} else if (adminPass.length < 10) {
  missing.push(`INITIAL_ADMIN_PASSWORD is only ${adminPass.length} characters — 10 minimum`);
}

if (missing.length) {
  console.log('\n--- Da completare in .env ---\n');
  for (const item of missing) console.log(`  ${item}`);
  console.log(`\n  File: ${envPath}\n`);

  process.exit(read('DB_PASSWORD') ? 0 : 2);
}

console.log('[env] Configurazione completa\n');
process.exit(0);
