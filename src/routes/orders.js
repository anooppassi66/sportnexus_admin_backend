const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

// GET / — all orders grouped by order_no
router.get('/', auth, async (req, res) => {
  try {
    const { status } = req.query;
    let where = 'WHERE ps.tenant_id = ? AND ps.order_no IS NOT NULL';
    const params = [req.tenantId];
    if (status) { where += ' AND ps.order_status = ?'; params.push(status); }

    const [rows] = await db.query(`
      SELECT
        ps.order_no,
        MIN(ps.date) as date,
        ps.payment_statu,
        ps.order_status,
        ps.shipping_name,
        ps.shipping_line1,
        ps.shipping_city,
        ps.shipping_state,
        ps.shipping_pincode,
        ps.shipping_phone,
        ps.payment_mode,
        SUM(ps.sell_price * ps.quantity) as subtotal,
        SUM(COALESCE(ps.tax_amount, 0)) as total_tax,
        SUM(ps.sell_price * ps.quantity) + SUM(COALESCE(ps.tax_amount, 0)) as total,
        SUM(ps.quantity) as total_qty,
        COUNT(*) as item_count
      FROM product_sale ps
      ${where}
      GROUP BY ps.order_no, ps.payment_statu, ps.order_status,
        ps.shipping_name, ps.shipping_line1, ps.shipping_city,
        ps.shipping_state, ps.shipping_pincode, ps.shipping_phone, ps.payment_mode
      ORDER BY MIN(ps.date) DESC
    `, params);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /:order_no — order items detail
router.get('/:order_no', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        ps.id, ps.product_id, ps.product_variant_id,
        ps.quantity, ps.sell_price, ps.actual_price,
        ps.payment_statu, ps.order_status,
        ps.shipping_name, ps.shipping_line1, ps.shipping_line2,
        ps.shipping_city, ps.shipping_state, ps.shipping_pincode, ps.shipping_phone,
        ps.payment_mode, ps.date,
        p.name as product_name, p.slug as product_slug,
        SUBSTRING_INDEX(p.images, ',', 1) as product_image,
        pv.size, pv.color, pv.sku,
        b.brand_name
      FROM product_sale ps
      LEFT JOIN products p ON ps.product_id = p.id AND p.tenant_id = ps.tenant_id
      LEFT JOIN product_variants pv ON ps.product_variant_id = pv.id AND pv.tenant_id = ps.tenant_id
      LEFT JOIN brands b ON ps.brand_id = b.id AND b.tenant_id = ps.tenant_id
      WHERE ps.order_no = ? AND ps.tenant_id = ?
      ORDER BY ps.id ASC
    `, [req.params.order_no, req.tenantId]);

    if (!rows.length) return res.status(404).json({ error: 'Order not found' });
    const [svcRows] = await db.query('SELECT * FROM order_services WHERE order_no = ? AND tenant_id = ? ORDER BY id ASC', [req.params.order_no, req.tenantId]);
    const [addonRows] = await db.query('SELECT * FROM order_addons WHERE order_no = ? AND tenant_id = ? ORDER BY id ASC', [req.params.order_no, req.tenantId]);
    res.json({ items: rows, services: svcRows, addons: addonRows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /services/:id/status — update service booking status
router.patch('/services/:id/status', auth, async (req, res) => {
  try {
    const { status } = req.body;
    const valid = ['pending', 'in_progress', 'completed', 'cancelled'];
    if (!valid.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    await db.query('UPDATE order_services SET status = ? WHERE id = ? AND tenant_id = ?', [status, req.params.id, req.tenantId]);
    res.json({ message: 'Service status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /addons/:id/pack — toggle packed status
router.patch('/addons/:id/pack', auth, async (req, res) => {
  try {
    await db.query('UPDATE order_addons SET packed = NOT packed WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Addon pack status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /:order_no/status — update order_status for all rows of this order
router.patch('/:order_no/status', auth, async (req, res) => {
  try {
    const { order_status } = req.body;
    const valid = ['pending', 'dispatched', 'shipped', 'delivered'];
    if (!valid.includes(order_status)) return res.status(400).json({ error: 'Invalid status' });
    await db.query('UPDATE product_sale SET order_status = ? WHERE order_no = ? AND tenant_id = ?', [order_status, req.params.order_no, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
