const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const auth = require('../middleware/auth');

// Admin login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const [rows] = await db.query(
      'SELECT u.*, r.name as role_name FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE u.tenant_id = ? AND u.email = ? AND u.is_active = 1',
      [req.tenantId, email]
    );
    const user = rows[0];
    if (!user || ['customer', 'store'].includes(user.role_name)) return res.status(401).json({ error: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role_name, tenant_id: req.tenantId },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN }
    );

    res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role_name } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Store login
router.post('/store-login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const [rows] = await db.query('SELECT * FROM stores WHERE tenant_id = ? AND email = ? AND is_active = 1', [req.tenantId, email]);
    const store = rows[0];
    if (!store) return res.status(401).json({ error: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, store.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    const token = jwt.sign(
      { id: store.id, email: store.email, role: 'store', tenant_id: req.tenantId },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN }
    );

    res.json({ token, store: { id: store.id, name: store.name, email: store.email } });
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
