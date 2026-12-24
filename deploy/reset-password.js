// Elfelejtett admin jelszó: új, véletlen jelszót ad, a foglalások megmaradnak. node deploy/reset-password.js
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');

const db = new Database(path.join(__dirname, '..', 'barber.db'), { fileMustExist: true });
const password = crypto.randomBytes(8).toString('hex');
const r = db.prepare("UPDATE admin_users SET password_hash = ? WHERE username = 'admin'").run(bcrypt.hashSync(password, 10));
if (r.changes !== 1) throw new Error('Nincs „admin” nevű felhasználó az adatbázisban.');
console.log('Új admin jelszó: ' + password + '\nJelentkezz be vele, és cseréld le a Beállításoknál.');
