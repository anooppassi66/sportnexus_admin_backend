const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT pv.*, p.name as product_name, p.product_code
      FROM product_variants pv
      LEFT JOIN products p ON pv.product_id = p.id AND p.tenant_id = pv.tenant_id
      WHERE pv.tenant_id = ?
      ORDER BY p.name ASC, pv.size ASC, pv.color ASC
    `, [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Distinct sizes from variants
router.get('/sizes', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT DISTINCT size FROM product_variants WHERE tenant_id = ? AND size IS NOT NULL AND size != "" ORDER BY size ASC', [req.tenantId]);
    res.json(rows.map(r => r.size));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Distinct colors from variants
router.get('/colors', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT DISTINCT color FROM product_variants WHERE tenant_id = ? AND color IS NOT NULL AND color != "" ORDER BY color ASC', [req.tenantId]);
    res.json(rows.map(r => r.color));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT pv.*, p.name as product_name FROM product_variants pv
      LEFT JOIN products p ON pv.product_id = p.id AND p.tenant_id = pv.tenant_id WHERE pv.id = ? AND pv.tenant_id = ?
    `, [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Variant not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const { product_id, size, color, sku, actual_price, selling_price, offer_price } = req.body;
    if (!product_id) return res.status(400).json({ error: 'Product ID required' });
    const [result] = await db.query(
      'INSERT INTO product_variants (tenant_id, product_id, size, color, sku, actual_price, selling_price, offer_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [req.tenantId, product_id, size, color, sku, actual_price || 0, selling_price || 0, offer_price || null]
    );
    res.status(201).json({ id: result.insertId, message: 'Variant created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const { product_id, size, color, sku, actual_price, selling_price, offer_price } = req.body;
    await db.query(
      'UPDATE product_variants SET product_id=?, size=?, color=?, sku=?, actual_price=?, selling_price=?, offer_price=? WHERE id=? AND tenant_id=?',
      [product_id, size, color, sku, actual_price || 0, selling_price || 0, offer_price || null, req.params.id, req.tenantId]
    );
    res.json({ message: 'Variant updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE product_variants SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
