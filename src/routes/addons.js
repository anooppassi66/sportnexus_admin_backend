const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM addons WHERE tenant_id = ? ORDER BY name ASC', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const { name, price } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name required' });
    const [result] = await db.query(
      'INSERT INTO addons (tenant_id, name, price) VALUES (?, ?, ?)',
      [req.tenantId, name.trim(), parseFloat(price) || 0]
    );
    res.status(201).json({ id: result.insertId, message: 'Addon created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const { name, price } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name required' });
    await db.query(
      'UPDATE addons SET name=?, price=? WHERE id=? AND tenant_id=?',
      [name.trim(), parseFloat(price) || 0, req.params.id, req.tenantId]
    );
    res.json({ message: 'Addon updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE addons SET is_active = NOT is_active WHERE id=? AND tenant_id=?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id', auth, async (req, res) => {
  try {
    await db.query('DELETE FROM addons WHERE id=? AND tenant_id=?', [req.params.id, req.tenantId]);
    res.json({ message: 'Addon deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
