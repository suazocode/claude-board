import { config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { importMarkdownFile } from '../src/importers/markdown.js';
const [file, area] = process.argv.slice(2);
if (!file) { console.error('usage: npm run import-md -- <file.md> [home|work]'); process.exit(1); }
const db = openDb(config.dbPath);
console.log(JSON.stringify(importMarkdownFile(db, file, { defaultArea: area || 'work' })));
