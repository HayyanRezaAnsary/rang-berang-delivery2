Partner: POST /api/auth/otp {mobile}; /api/auth/verify {mobile,code}; then with Bearer token:
GET /api/me; POST /api/online {qr}; /api/offline; /api/orders/:id/status {status,code?,reason?}
Admin: POST /admin/login; GET /admin/overview; POST /admin/partners, /admin/orders, /admin/qr, /admin/qr/deactivate
QR rule: scan the hub code to go online; finishing a delivery puts the partner offline again.
