

import { assertConfig } from '../src/config.js';
import { createUser } from '../src/auth.js';

const [username, password, fullName] = process.argv.slice(2);
if (!username || !password) {
  console.error('Usage: node scripts/create-user.js <username> <password> ["Full Name"]');
  process.exit(1);
}
assertConfig();
await createUser(username, password, fullName);
console.log(`Account "${username}" created.`);
process.exit(0);
