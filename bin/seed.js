import { config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { seedAll } from '../src/seed.js';
const db = openDb(config.dbPath);
console.log(JSON.stringify(seedAll(db, config), null, 2));
