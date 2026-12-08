const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

// Services catalog
router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM services WHERE tenant_id = ? ORDER BY service_name ASC', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const { service_name, product_variant_ids, price } = req.body;
    if (!service_name) return res.status(400).json({ error: 'Service name required' });
    const variantIds = Array.isArray(product_variant_ids) ? product_variant_ids.join(',') : product_variant_ids;
    const [result] = await db.query(
      'INSERT INTO services (tenant_id, service_name, product_variant_ids, price) VALUES (?, ?, ?, ?)',
      [req.tenantId, service_name, variantIds, price || 0]
    );
    res.status(201).json({ id: result.insertId, message: 'Service created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const { service_name, product_variant_ids, price } = req.body;
    const variantIds = Array.isArray(product_variant_ids) ? product_variant_ids.join(',') : product_variant_ids;
    await db.query(
      'UPDATE services SET service_name=?, product_variant_ids=?, price=? WHERE id=? AND tenant_id=?',
      [service_name, variantIds, price || 0, req.params.id, req.tenantId]
    );
    res.json({ message: 'Service updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE services SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Product service orders
router.get('/orders', auth, async (req, res) => {
  try {
    const { month, year } = req.query;
    let query = `
      SELECT ps.*, b.brand_name, pv.sku, pv.size, pv.color, p.name as product_name
      FROM product_service ps
      LEFT JOIN brands b ON ps.brand_id = b.id AND b.tenant_id = ps.tenant_id
      LEFT JOIN product_variants pv ON ps.product_variant_id = pv.id AND pv.tenant_id = ps.tenant_id
      LEFT JOIN products p ON pv.product_id = p.id AND p.tenant_id = ps.tenant_id
      WHERE ps.tenant_id = ?
    `;
    const params = [req.tenantId];
    if (month && year) {
      query += ' AND MONTH(ps.date)=? AND YEAR(ps.date)=?';
      params.push(month, year);
    }
    query += ' ORDER BY ps.date DESC';
    const [rows] = await db.query(query, params);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/orders', auth, async (req, res) => {
  try {
    const {
      customer_id, brand_id, product_variant_id, repair_reason, size,
      quantity, payment_mode, price, selling_price
    } = req.body;
    const pending_amount = parseFloat(selling_price) - parseFloat(price);
    const profit_amount = parseFloat(selling_price) - parseFloat(price);
    const [result] = await db.query(
      `INSERT INTO product_service (tenant_id, customer_id, brand_id, product_variant_id, repair_reason, size,
        quantity, payment_mode, price, selling_price, pending_amount, profit_amount, date)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NOW())`,
      [req.tenantId, customer_id, brand_id, product_variant_id, repair_reason, size,
        quantity || 1, payment_mode, price || 0, selling_price || 0, pending_amount, profit_amount]
    );
    res.status(201).json({ id: result.insertId, message: 'Service order created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/orders/:id/status', auth, async (req, res) => {
  try {
    const { status } = req.body;
    const allowed = ['Picked up', 'Repair not possible', 'Repair done', 'In store'];
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    await db.query('UPDATE product_service SET status=? WHERE id=? AND tenant_id=?', [status, req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/orders/:id/payment', auth, async (req, res) => {
  try {
    const { moeed_payment_status } = req.body;
    if (!['pending', 'paid'].includes(moeed_payment_status)) {
      return res.status(400).json({ error: 'Invalid payment status' });
    }
    await db.query('UPDATE product_service SET moeed_payment_status=? WHERE id=? AND tenant_id=?', [moeed_payment_status, req.params.id, req.tenantId]);
    res.json({ message: 'Payment status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
