

import { config } from '../src/config.js';
import { rows, first } from '../src/db.js';
import bcrypt from 'bcryptjs';

const [username, password] = process.argv.slice(2);
const tick = (ok) => (ok ? 'OK  ' : 'FAIL');

console.log('\n=== TALENTFLOW AI — diagnosi ===\n');

console.log('1. Environment');
console.log(`   ${tick(!!config.db.password)} DB_PASSWORD        ${config.db.password ? 'set' : 'MISSING'}`);
console.log(`   ${tick(!!config.auth.secret)} SESSION_SECRET     ${config.auth.secret ? `set (${config.auth.secret.length} chars)` : 'MISSING'}`);
console.log(`   ${tick(!!config.openai.apiKey)} OPENAI_API_KEY     ${config.openai.apiKey ? 'set' : 'missing (AI features disabled)'}`);
console.log(`        server             ${config.db.server}${config.db.instanceName ? '\\' + config.db.instanceName : ''}`);
console.log(`        database           ${config.db.database}`);

console.log('\n2. Database');
let connected = false;
try {
  const who = await first('SELECT DB_NAME() AS db, SUSER_NAME() AS login');
  console.log(`   OK   connected to "${who.db}" as "${who.login}"`);
  connected = true;
} catch (err) {
  console.log(`   FAIL cannot connect: ${err.message}`);
}

if (connected) {

  console.log('\n3. Accounts');
  const table = await first(`SELECT COUNT(*) AS n FROM sys.tables WHERE name = 'app_users'`);
  if (!table.n) {
    console.log('   FAIL app_users table does not exist — run: npm run setup');
  } else {
    const users = await rows('SELECT id, username, is_active, LEN(password_hash) AS hashlen FROM app_users ORDER BY id');
    if (!users.length) {
      console.log('   FAIL app_users is EMPTY — no one can log in.');
      console.log("        Fix: node scripts/users.js set admin 'a-long-password'");
    } else {
      console.log(`   OK   ${users.length} account(s):`);
      for (const u of users) {
        const bad = u.hashlen !== 60 ? '  <-- hash looks wrong' : '';
        console.log(`        #${u.id} "${u.username}" ${u.is_active ? 'active' : 'DISABLED'} hash=${u.hashlen}ch${bad}`);
      }
    }
  }

  if (username && password) {
    console.log('\n4. Credential check');
    const preview = password[0] + '*'.repeat(Math.max(0, password.length - 2)) + password.slice(-1);
    console.log(`        testing "${username}" with ${preview} (${password.length} characters)`);
    console.log('        if that length is wrong, your shell mangled it — use single quotes');

    const u = await first('SELECT username, password_hash, is_active FROM app_users WHERE username = @u',
      { u: String(username).trim() });

    if (!u) {
      console.log(`   FAIL no account named "${username}"`);
    } else if (!u.is_active) {
      console.log('   FAIL account exists but is DISABLED');
    } else {
      const ok = await bcrypt.compare(String(password), u.password_hash);
      console.log(ok
        ? '   OK   these credentials ARE valid — login should work'
        : '   FAIL password does not match the stored hash');
      if (!ok) console.log(`        Fix: node scripts/users.js set ${username} 'your-password'`);
    }
  } else {
    console.log('\n4. Credential check  (skipped)');
    console.log("        run: node scripts/doctor.js admin 'the-password-you-type'");
  }
}

console.log('');
process.exit(0);
