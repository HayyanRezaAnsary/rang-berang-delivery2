import crypto from 'node:crypto';
import pg from 'pg';
for (const k of ['DATABASE_URL','OTP_SECRET']) if (!process.env[k]) throw new Error(`${k} is required`);
if (process.env.NODE_ENV === 'production' && process.env.SMS_PROVIDER !== 'msg91') throw new Error('Production requires SMS_PROVIDER=msg91');
export const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export const hash = v => crypto.createHmac('sha256', process.env.OTP_SECRET).update(String(v)).digest('hex');
export const code6 = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');
export const token = () => crypto.randomBytes(32).toString('base64url');
export const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const passwordHash = (p, salt = token()) => `${salt}:${crypto.scryptSync(p, salt, 32).toString('hex')}`;
export async function tx(fn) {
  const c = await db.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}
export async function sendSms(mobile, otp, template) {
  if (process.env.SMS_PROVIDER !== 'msg91') return console.log(`[MOCK SMS] ${mobile}: ${otp}`);
  const q = new URLSearchParams({ template_id: template, mobile: '91' + mobile, otp });
  const r = await fetch(`https://control.msg91.com/api/v5/otp?${q}`, { method: 'POST', headers: { authkey: process.env.MSG91_AUTH_KEY } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.type !== 'success') fail(502, 'SMS could not be sent');
}
export async function session(role, id) {
  const t = token();
  await db.query("INSERT INTO partner_sessions VALUES($1,$2,$3,now()+interval '12 hours')", [hash(t), role, id]);
  return t;
}
export const auth = role => async (req, res, next) => {
  const t = req.get('authorization')?.replace('Bearer ', '') ?? '';
  const { rows } = await db.query('SELECT user_id FROM partner_sessions WHERE token_hash=$1 AND role=$2 AND expires_at>now()', [hash(t), role]);
  if (!rows[0]) return res.status(401).json({ error: 'Please sign in again' });
  if (role === 'partner' && !(await db.query('SELECT 1 FROM delivery_partners WHERE id=$1 AND approved', [rows[0].user_id])).rowCount) return res.status(403).json({ error: 'Account suspended' });
  req.userId = rows[0].user_id; next();
};
