const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const auth = require('../middleware/auth');

// List all stores
router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT s.*, p.name as parent_name
      FROM stores s
      LEFT JOIN stores p ON s.parent_store_id = p.id AND p.tenant_id = s.tenant_id
      WHERE s.tenant_id = ?
      ORDER BY s.priority ASC, s.created_at DESC
    `, [req.tenantId]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get single store
router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Store not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create store
router.post('/', auth, async (req, res) => {
  try {
    const { name, priority, parent_store_id, type, address, phone, email, password } = req.body;
    if (!name || !email || !password) return res.status(400).json({ error: 'Name, email, password required' });

    const hash = await bcrypt.hash(password, 10);
    const [result] = await db.query(
      'INSERT INTO stores (tenant_id, name, priority, parent_store_id, type, address, phone, email, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [req.tenantId, name, priority || 0, parent_store_id || 0, type, address, phone, email, hash]
    );
    res.status(201).json({ id: result.insertId, message: 'Store created' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update store
router.put('/:id', auth, async (req, res) => {
  try {
    const { name, priority, parent_store_id, type, address, phone, email, password } = req.body;
    let query = 'UPDATE stores SET name=?, priority=?, parent_store_id=?, type=?, address=?, phone=?, email=?';
    const params = [name, priority || 0, parent_store_id || 0, type, address, phone, email];

    if (password) {
      const hash = await bcrypt.hash(password, 10);
      query += ', password_hash=?';
      params.push(hash);
    }
    query += ' WHERE id=? AND tenant_id=?';
    params.push(req.params.id, req.tenantId);

    await db.query(query, params);
    res.json({ message: 'Store updated' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle active status
router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE stores SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Assign products to store
router.post('/:id/inventory', auth, async (req, res) => {
  try {
    const { product_variation_id, quantity } = req.body;
    await db.query(
      'INSERT INTO inventory (tenant_id, store_id, product_variation_id, quantity) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE quantity = quantity + ?',
      [req.tenantId, req.params.id, product_variation_id, quantity, quantity]
    );
    res.json({ message: 'Inventory assigned' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
