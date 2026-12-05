

import bcrypt from 'bcryptjs';
import { config } from '../src/config.js';
import { first, query } from '../src/db.js';

const username = (config.auth.initialUser || '').trim();
const password = config.auth.initialPassword || '';

if (!username || !password) {
  console.log('\n[admin] INITIAL_ADMIN_USER / INITIAL_ADMIN_PASSWORD not set in .env — skipping.');
  console.log("[admin] Create an account manually: node scripts/users.js set admin 'a-long-password'\n");
  process.exit(0);
}

if (password.length < 10) {
  console.error(`\n[admin] INITIAL_ADMIN_PASSWORD is only ${password.length} characters; 10 is the minimum.`);
  console.error('[admin] If you typed more than that, an unquoted # truncated it — a # starts a');
  console.error('[admin] comment in .env. Wrap the value in double quotes:');
  console.error('[admin]   INITIAL_ADMIN_PASSWORD="my#password"\n');
  process.exit(1);
}

try {
  const hash = await bcrypt.hash(password, 12);
  const existing = await first('SELECT id FROM app_users WHERE username = @u', { u: username });

  if (existing) {
    await query('UPDATE app_users SET password_hash = @h, is_active = 1 WHERE id = @id',
      { h: hash, id: existing.id });
    console.log(`\n[admin] Account "${username}" updated to the password in .env.`);
  } else {
    await query('INSERT INTO app_users (username, password_hash, full_name) VALUES (@u, @h, @f)',
      { u: username, h: hash, f: username });
    console.log(`\n[admin] Account "${username}" created.`);
  }

  const stored = await first('SELECT password_hash FROM app_users WHERE username = @u', { u: username });
  const ok = await bcrypt.compare(password, stored.password_hash);

  if (!ok) {
    console.error('[admin] WARNING: the stored hash did not verify. Login will fail.\n');
    process.exit(1);
  }

  const preview = password[0] + '*'.repeat(Math.max(0, password.length - 2)) + password.slice(-1);
  console.log(`[admin] Verified. Sign in with "${username}" / ${preview} (${password.length} characters).`);
  console.log('[admin] If that length is not what you intended, fix .env and run this again.\n');
  process.exit(0);
} catch (err) {
  console.error(`\n[admin] Failed: ${err.message}\n`);
  process.exit(1);
}
