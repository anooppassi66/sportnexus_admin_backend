const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM vendors WHERE tenant_id = ? ORDER BY vendor_name ASC', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Distinct countries from vendors
router.get('/countries', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT DISTINCT country FROM vendors WHERE tenant_id = ? AND country IS NOT NULL ORDER BY country ASC', [req.tenantId]);
    res.json(rows.map(r => r.country));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM vendors WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Vendor not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const { vendor_name, country, email, notes } = req.body;
    if (!vendor_name) return res.status(400).json({ error: 'Vendor name required' });
    const [result] = await db.query(
      'INSERT INTO vendors (tenant_id, vendor_name, country, email, notes) VALUES (?, ?, ?, ?, ?)',
      [req.tenantId, vendor_name, country, email, notes]
    );
    res.status(201).json({ id: result.insertId, message: 'Vendor created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const { vendor_name, country, email, notes } = req.body;
    await db.query(
      'UPDATE vendors SET vendor_name=?, country=?, email=?, notes=? WHERE id=? AND tenant_id=?',
      [vendor_name, country, email, notes, req.params.id, req.tenantId]
    );
    res.json({ message: 'Vendor updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE vendors SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
