const router = require('express').Router();
const db = require('../../config/db');

router.get('/', async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, name, type, address, phone, email FROM stores WHERE tenant_id = ? AND is_active = 1 ORDER BY priority ASC, id ASC',
      [req.tenantId]
    );
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
