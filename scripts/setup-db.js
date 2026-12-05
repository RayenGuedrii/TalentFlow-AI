

import { assertConfig } from '../src/config.js';
import { initDb } from '../src/db_setup.js';

assertConfig();
await initDb();
console.log('Schema ready.');
process.exit(0);
