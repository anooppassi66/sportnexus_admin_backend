const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT so.*, sc.name as category_name
      FROM service_offerings so
      LEFT JOIN service_categories sc ON so.category_id = sc.id AND sc.tenant_id = so.tenant_id
      WHERE so.tenant_id = ?
      ORDER BY sc.name ASC, so.name ASC
    `, [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const { category_id, name, price } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name required' });
    const [result] = await db.query(
      'INSERT INTO service_offerings (tenant_id, category_id, name, price) VALUES (?, ?, ?, ?)',
      [req.tenantId, category_id || null, name.trim(), parseFloat(price) || 0]
    );
    res.status(201).json({ id: result.insertId, message: 'Service created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const { category_id, name, price } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name required' });
    await db.query(
      'UPDATE service_offerings SET category_id=?, name=?, price=? WHERE id=? AND tenant_id=?',
      [category_id || null, name.trim(), parseFloat(price) || 0, req.params.id, req.tenantId]
    );
    res.json({ message: 'Service updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE service_offerings SET is_active = NOT is_active WHERE id=? AND tenant_id=?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id', auth, async (req, res) => {
  try {
    await db.query('DELETE FROM service_offerings WHERE id=? AND tenant_id=?', [req.params.id, req.tenantId]);
    res.json({ message: 'Service deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
