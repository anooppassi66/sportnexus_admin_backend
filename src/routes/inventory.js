const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

router.get('/', auth, async (req, res) => {
  try {
    const { store_id } = req.query;
    let query = `
      SELECT inv.*, s.name as store_name, pv.sku, pv.size, pv.color,
             p.name as product_name, p.product_code
      FROM inventory inv
      LEFT JOIN stores s ON inv.store_id = s.id AND s.tenant_id = inv.tenant_id
      LEFT JOIN product_variants pv ON inv.product_variation_id = pv.id AND pv.tenant_id = inv.tenant_id
      LEFT JOIN products p ON pv.product_id = p.id AND p.tenant_id = inv.tenant_id
      WHERE inv.tenant_id = ?
    `;
    const params = [req.tenantId];
    if (store_id) { query += ' AND inv.store_id = ?'; params.push(store_id); }
    query += ' ORDER BY s.name ASC, p.name ASC';
    const [rows] = await db.query(query, params);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const { store_id, product_variation_id, quantity } = req.body;
    await db.query(
      `INSERT INTO inventory (tenant_id, store_id, product_variation_id, quantity) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)`,
      [req.tenantId, store_id, product_variation_id, quantity || 0]
    );
    res.status(201).json({ message: 'Inventory updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const { quantity } = req.body;
    await db.query('UPDATE inventory SET quantity=? WHERE id=? AND tenant_id=?', [quantity, req.params.id, req.tenantId]);
    res.json({ message: 'Inventory updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Transfer from parent to child store
router.post('/transfer', auth, async (req, res) => {
  try {
    const { from_store_id, to_store_id, product_variation_id, quantity } = req.body;
    const qty = parseInt(quantity);

    // Check source inventory
    const [srcRows] = await db.query(
      'SELECT quantity FROM inventory WHERE tenant_id=? AND store_id=? AND product_variation_id=?',
      [req.tenantId, from_store_id, product_variation_id]
    );
    if (!srcRows[0] || srcRows[0].quantity < qty) {
      return res.status(400).json({ error: 'Insufficient stock in source store' });
    }

    await db.query(
      'UPDATE inventory SET quantity = quantity - ? WHERE tenant_id=? AND store_id=? AND product_variation_id=?',
      [qty, req.tenantId, from_store_id, product_variation_id]
    );
    await db.query(
      `INSERT INTO inventory (tenant_id, store_id, product_variation_id, quantity) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)`,
      [req.tenantId, to_store_id, product_variation_id, qty]
    );

    res.json({ message: 'Transfer successful' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
