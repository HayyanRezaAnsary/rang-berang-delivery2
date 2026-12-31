import fs from 'node:fs';
import { db, passwordHash } from './core.js';
await db.query(fs.readFileSync(new URL('../migrations/001_init.sql', import.meta.url), 'utf8'));
const { ADMIN_EMAIL: e, ADMIN_PASSWORD: p } = process.env;
if (e && p?.length >= 12) await db.query('INSERT INTO admins(email,password_hash) VALUES($1,$2) ON CONFLICT DO NOTHING', [e, passwordHash(p)]);
else console.log('No admin created: set ADMIN_EMAIL and a password of 12+ characters');
await db.end();
