const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM homepage_sections WHERE tenant_id = ? ORDER BY id', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:key', auth, async (req, res) => {
  try {
    const { category_ids, brand_id } = req.body;
    const [result] = await db.query(
      'UPDATE homepage_sections SET category_ids=?, brand_id=? WHERE section_key=? AND tenant_id=?',
      [category_ids || null, brand_id || null, req.params.key, req.tenantId]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Section not found' });
    res.json({ message: 'Updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
