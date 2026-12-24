// Biztonsági mentés, futó szerver mellett is: node deploy/backup.js
// (A barber.db sima másolása kevés: a friss adatok a barber.db-wal fájlban vannak.)
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const KEEP = 30;
const root = path.join(__dirname, '..');
const dir = path.join(root, 'backups');

process.umask(0o077); // személyes adat: csak a tulajdonos olvashassa
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '');
const file = path.join(dir, `barber-${stamp}.db`);

const db = new Database(path.join(root, 'barber.db'), { fileMustExist: true });
db.backup(file).then(() => {
  db.close();
  const old = fs.readdirSync(dir).filter(f => /^barber-.*\.db$/.test(f)).sort().slice(0, -KEEP);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
  console.log('Mentés kész: ' + file);
});
