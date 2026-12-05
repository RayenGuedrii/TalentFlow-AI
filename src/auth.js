

import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { first, query } from './db.js';

const COOKIE = config.auth.cookieName;

function cookieOptions(req) {
  return {
    httpOnly: true,
    sameSite: 'lax',

    secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
    maxAge: config.auth.ttlHours * 3600 * 1000,
    path: '/',
  };
}

export function issueSession(res, req, user) {
  const token = jwt.sign(
    { sub: user.id, username: user.username, full_name: user.full_name },
    config.auth.secret,
    { expiresIn: `${config.auth.ttlHours}h` }
  );
  res.cookie(COOKIE, token, cookieOptions(req));
}

export function clearSession(res, req) {
  res.clearCookie(COOKIE, { ...cookieOptions(req), maxAge: undefined });
}

export function readSession(req) {
  const token = req.cookies?.[COOKIE];
  if (!token) return null;
  try {
    return jwt.verify(token, config.auth.secret);
  } catch {
    return null;
  }
}

export function sessionMiddleware(req, _res, next) {
  req.user = readSession(req);
  next();
}

export function requireAuth(req, res, next) {
  if (req.user) return next();
  res.status(401).json({ success: false, error: 'Sessione non valida o scaduta.' });
}

export async function verifyCredentials(username, password) {
  if (!username || !password) return null;

  const user = await first('SELECT TOP 1 * FROM app_users WHERE username = @u',
    { u: String(username).trim() });

  if (!user) {
    await bcrypt.compare(String(password), '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
    return null;
  }
  if ('is_active' in user && !user.is_active) return null;
  if (!user.password_hash) return null;

  const ok = await bcrypt.compare(String(password), user.password_hash);
  if (!ok) return null;

  try {
    await query('UPDATE app_users SET last_login_at = GETDATE() WHERE id = @id', { id: user.id });
  } catch (err) {
    console.warn(`[auth] could not record last_login_at (harmless): ${err.message}`);
  }

  return { id: user.id, username: user.username, full_name: user.full_name };
}

export async function createUser(username, password, fullName = null) {
  if (!username || !password) throw new Error('Nome utente e password sono obbligatori.');
  if (String(password).length < 10) throw new Error('La password deve avere almeno 10 caratteri.');

  const existing = await first('SELECT id FROM app_users WHERE username = @u', { u: username });
  if (existing) throw new Error('Nome utente già in uso.');

  const hash = await bcrypt.hash(String(password), 12);
  await query(
    'INSERT INTO app_users (username, password_hash, full_name) VALUES (@u, @h, @f)',
    { u: String(username).trim(), h: hash, f: fullName || username }
  );
}
