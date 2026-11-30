// One-off backup commands (run with the same environment as the server):
//   npm run backup             upload every repository, wiki and uploaded file now
//   npm run backup -- --restore  rebuild missing repositories/files from the backup
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { createDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { createBackup, backupConfigured } from './services/backup.js';

const log = { info: (m, x) => console.log(m, x ? JSON.stringify(x) : ''), error: console.error, warn: console.warn };
if (!backupConfigured(config)) {
  console.error('Backups are off. Set KEX_BACKUP=supabase, SUPABASE_URL and SUPABASE_SERVICE_KEY.');
  process.exit(2);
}
const db = await createDb({ url: config.databaseUrl, dataDir: config.dataDir, ca: config.databaseCa, pool: 2 });
await migrate(db);
const backup = createBackup({ config, db, log });
if (process.argv.includes('--restore')) {
  await backup.restore();
} else {
  await backup.backupAll();
  let files = 0;
  const root = path.join(config.dataDir, 'objects');
  if (fs.existsSync(root)) {
    for (const prefix of fs.readdirSync(root)) {
      for (const name of fs.readdirSync(path.join(root, prefix))) {
        if (name.endsWith('.part')) continue;
        await backup.run({ key: `${prefix}/${name}`, action: 'put' });
        files++;
      }
    }
  }
  console.log(`backup: uploaded all repositories and ${files} files to bucket "${config.backup.bucket}".`);
}
await db.close();
