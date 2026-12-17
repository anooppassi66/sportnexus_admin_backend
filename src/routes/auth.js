const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const auth = require('../middleware/auth');

// Admin login. Every store's admins sign in at the same address, so the store is found from
// the email, whichever host the request comes from. An email can be an admin in more than one
// store: when the password matches several, the stores are returned to pick from and the login
// is sent again with `store` (the chosen store's slug).
router.post('/login', async (req, res) => {
  try {
    const { email, password, store } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    // Deliberately across tenants: the user rows are only read to find the store to sign in to.
    const [rows] = await db.unscoped.query(
      `SELECT u.id, u.name, u.email, u.password_hash, u.tenant_id, r.name AS role_name,
              t.slug AS store_slug, t.name AS store_name, t.status AS store_status
         FROM users u
         JOIN tenants t ON t.id = u.tenant_id
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.email = ? AND u.is_active = 1 AND (? IS NULL OR t.slug = ?)
        ORDER BY t.name`,
      [email, store || null, store || null]
    );
    const matches = [];
    for (const user of rows) {
      if (['customer', 'store'].includes(user.role_name)) continue; // shoppers and POS accounts can't sign in here
      if (await bcrypt.compare(password, user.password_hash)) matches.push(user);
    }
    if (!matches.length) return res.status(401).json({ error: 'Invalid credentials' });

    const open = matches.filter(u => u.store_status === 'active');
    if (!open.length) return res.status(503).json({ error: 'This store is currently unavailable', code: 'TENANT_SUSPENDED' });
    if (open.length > 1) return res.json({ stores: open.map(u => ({ slug: u.store_slug, name: u.store_name })) });

    const user = open[0];
    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role_name, tenant_id: user.tenant_id },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN }
    );

    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role_name },
      store: { slug: user.store_slug, name: user.store_name },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POS (store account) login. Like the admin login it works at the common address: the business
// is found from the store account's email. When the password matches store accounts in more
// than one business, those are returned to pick from and the login is sent again with `tenant`
// (the chosen business's slug).
router.post('/store-login', async (req, res) => {
  try {
    const { email, password, tenant } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    // Deliberately across tenants: the store accounts are only read to find the one to sign in to.
    const [rows] = await db.unscoped.query(
      `SELECT s.id, s.name, s.email, s.password_hash, s.tenant_id,
              t.slug AS tenant_slug, t.name AS tenant_name, t.status AS tenant_status
         FROM stores s
         JOIN tenants t ON t.id = s.tenant_id
        WHERE s.email = ? AND s.is_active = 1 AND (? IS NULL OR t.slug = ?)
        ORDER BY t.name`,
      [email, tenant || null, tenant || null]
    );
    const matches = [];
    for (const store of rows) {
      if (store.password_hash && await bcrypt.compare(password, store.password_hash)) matches.push(store);
    }
    if (!matches.length) return res.status(401).json({ error: 'Invalid credentials' });

    const open = matches.filter(s => s.tenant_status === 'active');
    if (!open.length) return res.status(503).json({ error: 'This store is currently unavailable', code: 'TENANT_SUSPENDED' });
    if (open.length > 1) return res.json({ tenants: open.map(s => ({ slug: s.tenant_slug, name: s.tenant_name })) });

    const store = open[0];
    const token = jwt.sign(
      { id: store.id, email: store.email, role: 'store', tenant_id: store.tenant_id },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN }
    );

    res.json({
      token,
      store: { id: store.id, name: store.name, email: store.email },
      tenant: { slug: store.tenant_slug, name: store.tenant_name },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get current user
router.get('/me', auth, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT u.id, u.name, u.email, r.name as role FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE u.id = ? AND u.tenant_id = ?',
      [req.user.id, req.tenantId]
    );
    res.json(rows[0] || {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
