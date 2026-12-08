const router = require('express').Router();
const db = require('../../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const customerAuth = require('../../middleware/customerAuth');

function signToken(user, tenantId) {
  return jwt.sign(
    { id: user.id, email: user.email, type: 'customer', tenant_id: tenantId },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

// POST /register
router.post('/register', async (req, res) => {
  try {
    const { first_name, last_name, email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

    const [existing] = await db.query('SELECT id FROM users WHERE tenant_id = ? AND email = ?', [req.tenantId, email]);
    if (existing[0]) return res.status(409).json({ error: 'Email already registered' });

    const hash = await bcrypt.hash(password, 10);
    const name = [first_name, last_name].filter(Boolean).join(' ') || email.split('@')[0];
    const [result] = await db.query(
      'INSERT INTO users (tenant_id, name, first_name, last_name, email, password_hash, role_id) VALUES (?, ?, ?, ?, ?, ?, 3)',
      [req.tenantId, name, first_name || '', last_name || '', email, hash]
    );
    const user = { id: result.insertId, email, name, first_name: first_name || '', last_name: last_name || '' };
    res.json({ token: signToken(user, req.tenantId), user });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const [rows] = await db.query('SELECT * FROM users WHERE tenant_id = ? AND email = ? AND role_id = 3 AND is_active = 1', [req.tenantId, email]);
    const user = rows[0];
    if (!user || !user.password_hash || !await bcrypt.compare(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const { password_hash, ...safeUser } = user;
    res.json({ token: signToken(user, req.tenantId), user: safeUser });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /google — verify Google ID token, create/find user
router.post('/google', async (req, res) => {
  try {
    const { id_token } = req.body;
    if (!id_token) return res.status(400).json({ error: 'id_token required' });
    if (!process.env.GOOGLE_CLIENT_ID) return res.status(501).json({ error: 'Google auth not configured' });

    const { OAuth2Client } = require('google-auth-library');
    const gClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
    const ticket = await gClient.verifyIdToken({ idToken: id_token, audience: process.env.GOOGLE_CLIENT_ID });
    const { sub: google_id, email, name, given_name, family_name } = ticket.getPayload();

    let [rows] = await db.query('SELECT * FROM users WHERE tenant_id = ? AND (google_id = ? OR (email = ? AND role_id = 3))', [req.tenantId, google_id, email]);
    let user = rows[0];

    if (!user) {
      const [result] = await db.query(
        'INSERT INTO users (tenant_id, name, first_name, last_name, email, password_hash, google_id, role_id) VALUES (?, ?, ?, ?, ?, ?, ?, 3)',
        [req.tenantId, name, given_name || '', family_name || '', email, '', google_id]
      );
      user = { id: result.insertId, email, name, first_name: given_name, last_name: family_name };
    } else if (!user.google_id) {
      await db.query('UPDATE users SET google_id = ? WHERE id = ? AND tenant_id = ?', [google_id, user.id, req.tenantId]);
    }

    const { password_hash, ...safeUser } = user;
    res.json({ token: signToken(user, req.tenantId), user: safeUser });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /me
router.get('/me', customerAuth, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, name, first_name, last_name, email, phone, created_at FROM users WHERE id = ? AND tenant_id = ?',
      [req.customer.id, req.tenantId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PUT /me
router.put('/me', customerAuth, async (req, res) => {
  try {
    const { first_name, last_name, phone } = req.body;
    const name = [first_name, last_name].filter(Boolean).join(' ');
    await db.query(
      'UPDATE users SET first_name = ?, last_name = ?, name = ?, phone = ? WHERE id = ? AND tenant_id = ?',
      [first_name || '', last_name || '', name, phone || null, req.customer.id, req.tenantId]
    );
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PUT /me/password
router.put('/me/password', customerAuth, async (req, res) => {
  try {
    const { current_password, new_password } = req.body;
    if (!new_password || new_password.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });

    const [rows] = await db.query('SELECT password_hash FROM users WHERE id = ? AND tenant_id = ?', [req.customer.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });

    if (rows[0].password_hash && !await bcrypt.compare(current_password, rows[0].password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }
    await db.query('UPDATE users SET password_hash = ? WHERE id = ? AND tenant_id = ?', [await bcrypt.hash(new_password, 10), req.customer.id, req.tenantId]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /me/addresses
router.get('/me/addresses', customerAuth, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT * FROM user_addresses WHERE tenant_id = ? AND user_id = ? ORDER BY is_default DESC, id DESC',
      [req.tenantId, req.customer.id]
    );
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /me/addresses
router.post('/me/addresses', customerAuth, async (req, res) => {
  try {
    const { line1, line2, city, state, pincode, is_default } = req.body;
    if (is_default) await db.query('UPDATE user_addresses SET is_default = FALSE WHERE tenant_id = ? AND user_id = ?', [req.tenantId, req.customer.id]);
    const [result] = await db.query(
      'INSERT INTO user_addresses (tenant_id, user_id, line1, line2, city, state, pincode, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [req.tenantId, req.customer.id, line1, line2 || '', city, state, pincode, !!is_default]
    );
    res.json({ id: result.insertId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /me/addresses/:id
router.delete('/me/addresses/:id', customerAuth, async (req, res) => {
  try {
    await db.query('DELETE FROM user_addresses WHERE id = ? AND user_id = ? AND tenant_id = ?', [req.params.id, req.customer.id, req.tenantId]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
