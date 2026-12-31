import { Router } from 'express';
import { db, tx, hash, code6, fail, sendSms, session, auth } from './core.js';
export const r = Router();
r.post('/auth/otp', async (req, res) => {
  const m = String(req.body.mobile);
  const p = (await db.query('SELECT 1 FROM delivery_partners WHERE mobile=$1 AND approved', [m])).rows[0];
  if (p) {
    const code = code6();
    const saved = await db.query(`INSERT INTO otp_codes(mobile,code_hash) VALUES($1,$2)
      ON CONFLICT(mobile) DO UPDATE SET code_hash=$2,attempts=0,sent_at=now() WHERE otp_codes.sent_at<now()-interval '45 seconds'`, [m, hash(m + code)]);
    if (saved.rowCount) await sendSms(m, code, process.env.MSG91_LOGIN_TEMPLATE_ID);
  }
  res.json({ message: 'If this number is registered, a code has been sent. Wait 45 seconds to resend.' });
});
r.post('/auth/verify', async (req, res) => {
  const m = String(req.body.mobile);
  const o = (await db.query(`UPDATE otp_codes SET attempts=attempts+1 WHERE mobile=$1 AND attempts<5 AND sent_at>now()-interval '5 minutes' RETURNING code_hash`, [m])).rows[0];
  if (!o || o.code_hash !== hash(m + req.body.code)) fail(401, 'Wrong or expired code');
  if (!(await db.query('DELETE FROM otp_codes WHERE mobile=$1 AND code_hash=$2', [m, o.code_hash])).rowCount) fail(401, 'Code already used');
  const p = (await db.query('SELECT id FROM delivery_partners WHERE mobile=$1 AND approved', [m])).rows[0];
  if (!p) fail(403, 'Account not approved');
  await db.query('UPDATE delivery_partners SET online=false WHERE id=$1', [p.id]);
  res.json({ token: await session('partner', p.id) });
});
r.use(auth('partner'));
const busy = async (c, id) => (await c.query("SELECT 1 FROM orders WHERE partner_id=$1 AND status NOT IN('delivered','failed','cancelled')", [id])).rowCount;
r.get('/me', async (req, res) => res.json({
  partner: (await db.query('SELECT name,mobile,online FROM delivery_partners WHERE id=$1', [req.userId])).rows[0],
  orders: (await db.query('SELECT id,store,address,customer_mobile,pay,status FROM orders WHERE partner_id=$1 ORDER BY id DESC LIMIT 50', [req.userId])).rows,
  earned: (await db.query('SELECT coalesce(sum(amount),0) AS total FROM earnings WHERE partner_id=$1', [req.userId])).rows[0].total
}));
r.post('/online', async (req, res) => {
  const result = await tx(async c => {
    await c.query('SELECT 1 FROM delivery_partners WHERE id=$1 FOR UPDATE', [req.userId]);
    const qr = (await c.query('SELECT active FROM qr_codes WHERE code_hash=$1', [hash(req.body.qr)])).rows[0];
    const result = !qr ? 'invalid' : !qr.active ? 'expired' : await busy(c, req.userId) ? 'active_order' : 'success';
    await c.query('INSERT INTO qr_scan_logs(partner_id,result) VALUES($1,$2)', [req.userId, result]);
    if (result === 'success') await c.query('UPDATE delivery_partners SET online=true WHERE id=$1', [req.userId]);
    return result;
  });
  const messages = { success: 'You are now ONLINE. Waiting for new orders.', invalid: 'Invalid QR code', expired: 'This QR code has expired', active_order: 'Finish your active order first' };
  res.status(result === 'success' ? 200 : 400).json({ message: messages[result] });
});
r.post('/offline', async (req, res) => {
  if (await busy(db, req.userId)) fail(409, 'Finish or cancel your active order first');
  await db.query('UPDATE delivery_partners SET online=false WHERE id=$1', [req.userId]);
  res.json({ online: false });
});
const next = { assigned: ['accepted', 'rejected'], accepted: ['reaching_store'], reaching_store: ['arrived_store'], arrived_store: ['picked_up'], picked_up: ['out_for_delivery'], out_for_delivery: ['reached_customer', 'failed'], reached_customer: ['delivered', 'failed'] };
r.post('/orders/:id/status', async (req, res) => {
  const { status, code, reason } = req.body;
  const ok = await tx(async c => {
    const o = (await c.query('SELECT * FROM orders WHERE id=$1 AND partner_id=$2 FOR UPDATE', [Number(req.params.id), req.userId])).rows[0];
    if (!o || !next[o.status]?.includes(status)) fail(409, 'That step is not allowed');
    if (status === 'failed' && !reason) fail(400, 'Give a reason');
    if (status === 'delivered') {
      if (o.delivery_attempts >= 5) fail(429, 'Too many attempts. Contact the hub.');
      if (o.delivery_hash !== hash(o.id + ':' + code)) {
        await c.query('UPDATE orders SET delivery_attempts=delivery_attempts+1 WHERE id=$1', [o.id]);
        return false;
      }
      await c.query('INSERT INTO earnings(order_id,partner_id,amount) VALUES($1,$2,$3)', [o.id, req.userId, o.pay]);
    }
    if (status === 'rejected') await c.query("UPDATE orders SET status='pending',partner_id=NULL WHERE id=$1", [o.id]);
    else await c.query('UPDATE orders SET status=$2 WHERE id=$1', [o.id, status]);
    await c.query('INSERT INTO order_status_history(order_id,status) VALUES($1,$2)', [o.id, status === 'failed' ? `failed: ${reason}` : status]);
    if (['delivered', 'failed'].includes(status)) await c.query('UPDATE delivery_partners SET online=false WHERE id=$1', [req.userId]);
    return true;
  });
  if (!ok) fail(400, 'Wrong delivery code');
  res.json({ status });
});
