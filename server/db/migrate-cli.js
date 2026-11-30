import { config } from '../config.js';
import { createDb } from './index.js';
import { migrate } from './migrate.js';

const db = await createDb({ url: config.databaseUrl, dataDir: config.dataDir, ca: config.databaseCa, pool: 2 });
await migrate(db, console.log);
await db.close();
console.log('migrations up to date');
