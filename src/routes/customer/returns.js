const express = require('express');
const router = express.Router();
const db = require('../../config/db');
const customerAuth = require('../../middleware/customerAuth');

const RETURN_WINDOW_DAYS = 30;
const REASONS = ['Wrong item received', 'Item damaged or defective', 'Not as described', 'Changed my mind', 'Missing parts or accessories', 'Other'];

// POST / — submit a return request
router.post('/', customerAuth, async (req, res) => {
  const { order_no, reason, message } = req.body;
  if (!order_no || !reason) return res.status(400).json({ error: 'Order number and reason are required' });
  if (!REASONS.includes(reason)) return res.status(400).json({ error: 'Invalid reason' });

  try {
    // Verify order belongs to this customer and is delivered
    const [rows] = await db.query(
      `SELECT MIN(date) as date, ps.order_status
       FROM product_sale ps
       WHERE ps.tenant_id = ? AND ps.order_no = ? AND ps.customer_id = ?
       GROUP BY ps.order_status LIMIT 1`,
      [req.tenantId, order_no, req.customer.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Order not found' });

    const order = rows[0];
    if (order.order_status !== 'delivered') {
      return res.status(400).json({ error: 'Only delivered orders can be returned' });
    }

    const daysSince = (Date.now() - new Date(order.date).getTime()) / (1000 * 60 * 60 * 24);
    if (daysSince > RETURN_WINDOW_DAYS) {
      return res.status(400).json({ error: `Return window of ${RETURN_WINDOW_DAYS} days has passed` });
    }

    // Check no existing open return for this order
    const [existing] = await db.query(
      "SELECT id FROM product_returns WHERE tenant_id = ? AND order_no = ? AND customer_id = ? AND status NOT IN ('rejected')",
      [req.tenantId, order_no, req.customer.id]
    );
    if (existing.length) return res.status(409).json({ error: 'A return request for this order already exists' });

    const [result] = await db.query(
      'INSERT INTO product_returns (tenant_id, order_no, customer_id, reason, message) VALUES (?, ?, ?, ?, ?)',
      [req.tenantId, order_no, req.customer.id, reason, message || null]
    );
    res.status(201).json({ id: result.insertId, message: 'Return request submitted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET / — my return requests
router.get('/', customerAuth, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, order_no, reason, message, status, admin_note, created_at FROM product_returns WHERE tenant_id = ? AND customer_id = ? ORDER BY created_at DESC',
      [req.tenantId, req.customer.id]
    );
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
