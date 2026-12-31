import express from 'express';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { db, tx, hash, code6, token, fail, sendSms, session, auth, passwordHash } from './core.js';
import { r as partner } from './partner.js';
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '20kb' }), (req, res, next) => { req.body ??= {}; next(); });
app.use(express.static(new URL('../public', import.meta.url).pathname));
app.use(['/api/auth', '/admin/login'], rateLimit({ windowMs: 15 * 60e3, limit: 20 }));
app.use('/api', partner);

app.post('/admin/login', async (req, res) => {
  const a = (await db.query('SELECT * FROM admins WHERE email=$1', [req.body.email])).rows[0];
  const given = a && passwordHash(String(req.body.password), a.password_hash.split(':')[0]);
  if (!a || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(a.password_hash))) fail(401, 'Wrong email or password');
  res.json({ token: await session('admin', a.id) });
});
app.use('/admin', auth('admin'));
app.get('/admin/overview', async (req, res) => {
  const q = async s => (await db.query(s)).rows;
  res.json({
    partners: await q(`SELECT p.id,p.name,p.mobile,p.online,p.approved,count(e.order_id)::int AS deliveries,coalesce(sum(e.amount),0)::float AS earned FROM delivery_partners p LEFT JOIN earnings e ON e.partner_id=p.id GROUP BY p.id ORDER BY p.id DESC`),
    orders: await q(`SELECT o.id,o.partner_id,p.name AS partner,o.store,o.address,o.customer_mobile,o.pay::float,o.status,(SELECT min(at) FROM order_status_history h WHERE h.order_id=o.id) AS created FROM orders o LEFT JOIN delivery_partners p ON p.id=o.partner_id ORDER BY o.id DESC LIMIT 1000`),
    history: await q('SELECT order_id,status,at FROM order_status_history ORDER BY id DESC LIMIT 5000'),
    week: await q(`SELECT to_char(d,'Dy') AS day,coalesce(sum(e.amount),0)::float AS total,count(e.order_id)::int AS n FROM generate_series((now() AT TIME ZONE 'Asia/Kolkata')::date-6,(now() AT TIME ZONE 'Asia/Kolkata')::date,'1 day') d LEFT JOIN earnings e ON (e.at AT TIME ZONE 'Asia/Kolkata')::date=d::date GROUP BY d ORDER BY d`),
    scans: await q('SELECT s.partner_id,p.name,s.result,s.at FROM qr_scan_logs s JOIN delivery_partners p ON p.id=s.partner_id ORDER BY s.id DESC LIMIT 200'),
    scanTotals: (await q(`SELECT count(*) FILTER (WHERE result='success')::int AS ok,count(*) FILTER (WHERE result<>'success')::int AS failed FROM qr_scan_logs`))[0],
    qr: (await q('SELECT active,created_at,code IS NOT NULL AS viewable FROM qr_codes ORDER BY id DESC LIMIT 1'))[0] ?? null
  });
});
app.get('/admin/qr', async (req, res) => {
  const q = (await db.query('SELECT code FROM qr_codes ORDER BY id DESC LIMIT 1')).rows[0];
  res.json({ image: q?.code ? await QRCode.toDataURL(q.code, { width: 800 }) : null });
});
app.post('/admin/qr/activate', async (req, res) => { await db.query('UPDATE qr_codes SET active=true WHERE id=(SELECT max(id) FROM qr_codes)'); res.json({ ok: true }); });
app.post('/admin/partners/:id/approval', async (req, res) => {
  await db.query('UPDATE delivery_partners SET approved=$2,online=false WHERE id=$1', [Number(req.params.id), req.body.approved === true]);
  res.json({ ok: true });
});
app.post('/admin/orders/:id/cancel', async (req, res) => {
  await tx(async c => {
    const r = await c.query("UPDATE orders SET status='cancelled' WHERE id=$1 AND status NOT IN('delivered','failed','cancelled')", [Number(req.params.id)]);
    if (!r.rowCount) fail(409, 'This order is already closed');
    await c.query("INSERT INTO order_status_history(order_id,status) VALUES($1,'cancelled')", [Number(req.params.id)]);
  });
  res.json({ ok: true });
});
app.post('/admin/partners', async (req, res) => {
  await db.query('INSERT INTO delivery_partners(name,mobile) VALUES($1,$2)', [req.body.name, req.body.mobile]);
  res.json({ ok: true });
});
app.post('/admin/qr', async (req, res) => {
  const code = 'RB-HUB:' + token();
  await tx(async c => {
    await c.query('UPDATE qr_codes SET active=false');
    await c.query('INSERT INTO qr_codes(code_hash,code) VALUES($1,$2)', [hash(code), code]);
  });
  res.json({ image: await QRCode.toDataURL(code, { width: 800 }) });
});
app.post('/admin/qr/deactivate', async (req, res) => { await db.query('UPDATE qr_codes SET active=false'); res.json({ ok: true }); });
app.post('/admin/orders', async (req, res) => {
  const { partnerId, store, address, pay, customerMobile } = req.body;
  if (!store || !address || !/^[6-9]\d{9}$/.test(customerMobile)) fail(400, 'Check store, address and customer mobile');
  const code = code6();
  await tx(async c => {
    const p = await c.query('SELECT 1 FROM delivery_partners WHERE id=$1 AND online AND approved FOR UPDATE', [partnerId]);
    if (!p.rowCount) fail(409, 'Partner is not online');
    const { id } = (await c.query("INSERT INTO orders(partner_id,store,address,pay,customer_mobile,status) VALUES($1,$2,$3,$4,$5,'assigned') RETURNING id", [partnerId, store, address, pay, customerMobile])).rows[0];
    await c.query('UPDATE orders SET delivery_hash=$2 WHERE id=$1', [id, hash(id + ':' + code)]);
    await c.query("INSERT INTO order_status_history(order_id,status) VALUES($1,'assigned')", [id]);
    await sendSms(customerMobile, code, process.env.MSG91_DELIVERY_TEMPLATE_ID);
  });
  res.json({ ok: true });
});
app.use((e, req, res, next) => {
  if (!e.status) console.error(e);
  res.status(e.status || (e.code === '23505' ? 409 : 500)).json({ error: e.status ? e.message : e.code === '23505' ? 'Already exists, or the partner is busy' : 'Something went wrong' });
});
app.listen(process.env.PORT || 4000, () => console.log('Rang Berang API running'));
