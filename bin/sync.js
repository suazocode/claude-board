import { config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { syncWatcher } from '../src/sources/watcher.js';
const db = openDb(config.dbPath);
console.log(JSON.stringify(syncWatcher(db, config.watcherState)));
