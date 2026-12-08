const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT pl.*, pv.sku, pv.size, pv.color, p.name as product_name,
             v.vendor_name, c.name as category_name, i.invoice_no
      FROM purchase_line pl
      LEFT JOIN product_variants pv ON pl.product_variant_id = pv.id AND pv.tenant_id = pl.tenant_id
      LEFT JOIN products p ON pv.product_id = p.id AND p.tenant_id = pl.tenant_id
      LEFT JOIN vendors v ON pl.vendor_id = v.id AND v.tenant_id = pl.tenant_id
      LEFT JOIN categories c ON pl.category_id = c.id AND c.tenant_id = pl.tenant_id
      LEFT JOIN invoices i ON pl.invoice_id = i.id AND i.tenant_id = pl.tenant_id
      WHERE pl.tenant_id = ?
      ORDER BY pl.created_at DESC
    `, [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM purchase_line WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Purchase line not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const {
      invoice_id, item_date, vendor_id, product_variant_id, description,
      qty_purchased, unit, base_unit_cost
    } = req.body;

    // Fetch invoice for allocation calculation
    const [invRows] = await db.query('SELECT goods_total, charge_for_allocation FROM invoices WHERE id = ? AND tenant_id = ?', [invoice_id, req.tenantId]);
    const invoice = invRows[0] || {};
    const goods_total = parseFloat(invoice.goods_total) || 0;
    const allocation_charges = parseFloat(invoice.charge_for_allocation) || 0;

    const qty = parseFloat(qty_purchased) || 0;
    const base = parseFloat(base_unit_cost) || 0;
    const line_total = qty * base;
    const allocated = goods_total > 0 ? (line_total / goods_total) * allocation_charges : 0;
    const landed_unit_cost = qty > 0 ? (line_total + allocated) / qty : 0;

    // Fetch margin from settings
    const [settRows] = await db.query('SELECT margin FROM settings WHERE tenant_id = ? LIMIT 1', [req.tenantId]);
    const margin = parseFloat(settRows[0]?.margin) || 0;
    const recommended_sell_price = landed_unit_cost * (1 + margin / 100);

    // Auto-detect category from product's category_id (first/parent)
    let category_id = null;
    if (product_variant_id) {
      const [pvRows] = await db.query('SELECT product_id FROM product_variants WHERE id = ? AND tenant_id = ?', [product_variant_id, req.tenantId]);
      if (pvRows[0]) {
        const [pRows] = await db.query('SELECT category_id FROM products WHERE id = ? AND tenant_id = ?', [pvRows[0].product_id, req.tenantId]);
        if (pRows[0] && pRows[0].category_id) {
          // First ID is the top-level parent
          const ids = pRows[0].category_id.split(',').map(s => parseInt(s)).filter(Boolean);
          category_id = ids[0] || null;
        }
      }
    }

    const [result] = await db.query(
      `INSERT INTO purchase_line (tenant_id, invoice_id, item_date, vendor_id, product_variant_id, description,
        qty_purchased, unit, base_unit_cost, line_total, landed_unit_cost, recommended_sell_price, category_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [req.tenantId, invoice_id, item_date, vendor_id, product_variant_id, description,
        qty, unit, base, line_total, landed_unit_cost, recommended_sell_price, category_id]
    );

    // Update product_variants: actual_price = landed_unit_cost, selling_price = recommended_sell_price
    if (product_variant_id) {
      await db.query(
        'UPDATE product_variants SET actual_price=?, selling_price=? WHERE id=? AND tenant_id=?',
        [landed_unit_cost, recommended_sell_price, product_variant_id, req.tenantId]
      );
    }

    res.status(201).json({
      id: result.insertId,
      line_total, landed_unit_cost, recommended_sell_price, category_id,
      message: 'Purchase line created'
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const {
      invoice_id, item_date, vendor_id, product_variant_id, description,
      qty_purchased, unit, base_unit_cost
    } = req.body;

    const [invRows] = await db.query('SELECT goods_total, charge_for_allocation FROM invoices WHERE id = ? AND tenant_id = ?', [invoice_id, req.tenantId]);
    const invoice = invRows[0] || {};
    const goods_total = parseFloat(invoice.goods_total) || 0;
    const allocation_charges = parseFloat(invoice.charge_for_allocation) || 0;
    const qty = parseFloat(qty_purchased) || 0;
    const base = parseFloat(base_unit_cost) || 0;
    const line_total = qty * base;
    const allocated = goods_total > 0 ? (line_total / goods_total) * allocation_charges : 0;
    const landed_unit_cost = qty > 0 ? (line_total + allocated) / qty : 0;
    const [settRows] = await db.query('SELECT margin FROM settings WHERE tenant_id = ? LIMIT 1', [req.tenantId]);
    const margin = parseFloat(settRows[0]?.margin) || 0;
    const recommended_sell_price = landed_unit_cost * (1 + margin / 100);

    let category_id = null;
    if (product_variant_id) {
      const [pvRows] = await db.query('SELECT product_id FROM product_variants WHERE id = ? AND tenant_id = ?', [product_variant_id, req.tenantId]);
      if (pvRows[0]) {
        const [pRows] = await db.query('SELECT category_id FROM products WHERE id = ? AND tenant_id = ?', [pvRows[0].product_id, req.tenantId]);
        if (pRows[0] && pRows[0].category_id) {
          const ids = pRows[0].category_id.split(',').map(s => parseInt(s)).filter(Boolean);
          category_id = ids[0] || null;
        }
      }
    }

    await db.query(
      `UPDATE purchase_line SET invoice_id=?, item_date=?, vendor_id=?, product_variant_id=?, description=?,
        qty_purchased=?, unit=?, base_unit_cost=?, line_total=?, landed_unit_cost=?, recommended_sell_price=?, category_id=?
       WHERE id=? AND tenant_id=?`,
      [invoice_id, item_date, vendor_id, product_variant_id, description,
        qty, unit, base, line_total, landed_unit_cost, recommended_sell_price, category_id, req.params.id, req.tenantId]
    );

    if (product_variant_id) {
      await db.query(
        'UPDATE product_variants SET actual_price=?, selling_price=? WHERE id=? AND tenant_id=?',
        [landed_unit_cost, recommended_sell_price, product_variant_id, req.tenantId]
      );
    }

    res.json({ message: 'Purchase line updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id', auth, async (req, res) => {
  try {
    await db.query('DELETE FROM purchase_line WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Purchase line deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
