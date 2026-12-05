

import { assertConfig } from '../src/config.js';
import { rows, query, first } from '../src/db.js';
import bcrypt from 'bcryptjs';

assertConfig();

const [command, username, password] = process.argv.slice(2);

async function list() {
  const users = await rows(`
    SELECT id, username, full_name, is_active, created_at, last_login_at
    FROM app_users ORDER BY id ASC
  `);

  if (!users.length) {
    console.log('\nNo accounts exist in app_users — that is why login fails.\n');
    console.log('Create one:\n  node scripts/users.js set admin "your-long-password"\n');
    return;
  }

  console.log(`\n${users.length} account(s):\n`);
  for (const u of users) {
    const state = u.is_active ? 'active' : 'DISABLED';
    const seen = u.last_login_at ? new Date(u.last_login_at).toISOString() : 'never logged in';
    console.log(`  #${u.id}  ${u.username}  (${state})  ${seen}`);
  }
  console.log('\nWrong password? Reset it:\n  node scripts/users.js set <username> "new-password"\n');
}

async function set() {
  if (!username || !password) {
    console.error('Usage: node scripts/users.js set <username> "<password>"');
    process.exit(1);
  }

  const preview = password[0] + '*'.repeat(Math.max(0, password.length - 2)) + password.slice(-1);
  console.log(`\nReceived password: ${preview}  (${password.length} characters)`);
  console.log('If that length is not what you typed, your shell altered it —');
  console.log("use SINGLE quotes in PowerShell: set admin 'my$pass'\n");

  if (password.length < 10) {
    console.error(`Password is ${password.length} characters; 10 is the minimum.`);
    process.exit(1);
  }

  const hash = await bcrypt.hash(password, 12);
  const existing = await first('SELECT id FROM app_users WHERE username = @u', { u: username });

  if (existing) {

    await query(
      'UPDATE app_users SET password_hash = @h, is_active = 1 WHERE id = @id',
      { h: hash, id: existing.id }
    );
    console.log(`\nPassword reset for "${username}" (account re-enabled).\n`);
  } else {
    await query(
      'INSERT INTO app_users (username, password_hash, full_name) VALUES (@u, @h, @f)',
      { u: username, h: hash, f: username }
    );
    console.log(`\nAccount "${username}" created.\n`);
  }

  const check = await first('SELECT password_hash FROM app_users WHERE username = @u', { u: username });
  const ok = await bcrypt.compare(password, check.password_hash);
  console.log(ok
    ? 'Verified: this password now works. Sign in at /login.\n'
    : 'WARNING: the stored hash did not verify. Something is wrong — tell Claude.\n');
}

try {
  if (command === 'set') await set();
  else await list();
  process.exit(0);
} catch (err) {
  console.error('\nFailed:', err.message, '\n');
  process.exit(1);
}
