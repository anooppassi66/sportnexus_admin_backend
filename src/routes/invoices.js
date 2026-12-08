const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT i.*, v.vendor_name
      FROM invoices i
      LEFT JOIN vendors v ON i.vendor_id = v.id AND v.tenant_id = i.tenant_id
      WHERE i.tenant_id = ?
      ORDER BY i.created_at DESC
    `, [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT i.*, v.vendor_name FROM invoices i
      LEFT JOIN vendors v ON i.vendor_id = v.id AND v.tenant_id = i.tenant_id WHERE i.id = ? AND i.tenant_id = ?
    `, [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Invoice not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const {
      invoice_no, vendor_id, country_name, invoice_date, delivery_note, our_order,
      goods_total, shipping, custom_duty, custom_status, labor,
      other_landing_charges, charge_for_allocation, vat, invoice_total
    } = req.body;

    const [result] = await db.query(
      `INSERT INTO invoices (tenant_id, invoice_no, vendor_id, country_name, invoice_date, delivery_note, our_order,
        goods_total, shipping, custom_duty, custom_status, labor, other_landing_charges,
        charge_for_allocation, vat, invoice_total) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [req.tenantId, invoice_no, vendor_id, country_name, invoice_date, delivery_note, our_order,
        goods_total || 0, shipping || 0, custom_duty || 0, custom_status || 'Pending', labor || 0,
        other_landing_charges || 0, charge_for_allocation || 0, vat || 0, invoice_total || 0]
    );
    res.status(201).json({ id: result.insertId, message: 'Invoice created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const {
      invoice_no, vendor_id, country_name, invoice_date, delivery_note, our_order,
      goods_total, shipping, custom_duty, custom_status, labor,
      other_landing_charges, charge_for_allocation, vat, invoice_total
    } = req.body;

    await db.query(
      `UPDATE invoices SET invoice_no=?, vendor_id=?, country_name=?, invoice_date=?, delivery_note=?,
        our_order=?, goods_total=?, shipping=?, custom_duty=?, custom_status=?, labor=?,
        other_landing_charges=?, charge_for_allocation=?, vat=?, invoice_total=? WHERE id=? AND tenant_id=?`,
      [invoice_no, vendor_id, country_name, invoice_date, delivery_note, our_order,
        goods_total || 0, shipping || 0, custom_duty || 0, custom_status || 'Pending', labor || 0,
        other_landing_charges || 0, charge_for_allocation || 0, vat || 0, invoice_total || 0, req.params.id, req.tenantId]
    );
    res.json({ message: 'Invoice updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get purchase lines for an invoice
router.get('/:id/lines', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT pl.*, pv.sku, pv.size, pv.color, p.name as product_name, v.vendor_name, c.name as category_name
      FROM purchase_line pl
      LEFT JOIN product_variants pv ON pl.product_variant_id = pv.id AND pv.tenant_id = pl.tenant_id
      LEFT JOIN products p ON pv.product_id = p.id AND p.tenant_id = pl.tenant_id
      LEFT JOIN vendors v ON pl.vendor_id = v.id AND v.tenant_id = pl.tenant_id
      LEFT JOIN categories c ON pl.category_id = c.id AND c.tenant_id = pl.tenant_id
      WHERE pl.invoice_id = ? AND pl.tenant_id = ?
    `, [req.params.id, req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
