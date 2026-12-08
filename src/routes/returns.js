const express = require('express');
const router = express.Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const { getTenantStripe } = require('../config/payments');

// GET / — all returns (admin)
router.get('/', auth, async (req, res) => {
  try {
    const { status } = req.query;
    let where = 'pr.tenant_id = ?';
    const params = [req.tenantId];
    if (status) { where += ' AND pr.status = ?'; params.push(status); }

    const [rows] = await db.query(`
      SELECT pr.*,
        u.name as customer_name, u.email as customer_email,
        (SELECT COUNT(*) FROM product_sale ps WHERE ps.order_no = pr.order_no AND ps.tenant_id = pr.tenant_id) as item_count,
        (SELECT SUM(ps.sell_price * ps.quantity) FROM product_sale ps WHERE ps.order_no = pr.order_no AND ps.tenant_id = pr.tenant_id) as order_total
      FROM product_returns pr
      LEFT JOIN users u ON pr.customer_id = u.id AND u.tenant_id = pr.tenant_id
      WHERE ${where}
      ORDER BY pr.created_at DESC
    `, params);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /:id/status — update return status; triggers Stripe refund on approval
router.patch('/:id/status', auth, async (req, res) => {
  const { status, admin_note } = req.body;
  const VALID = ['pending', 'approved', 'rejected', 'completed'];
  if (!VALID.includes(status)) return res.status(400).json({ error: 'Invalid status' });

  try {
    let refundId = null;
    let refundError = null;

    const gateway = status === 'approved' ? await getTenantStripe(req.tenantId) : null;
    if (gateway) {
      // Look up the return to get order_no
      const [returnRows] = await db.query('SELECT * FROM product_returns WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
      const ret = returnRows[0];

      if (ret && !ret.stripe_refund_id) {
        // Get PaymentIntent ID and order total from the sale
        const [saleRows] = await db.query(
          `SELECT stripe_payment_intent, SUM(sell_price * quantity) as total
           FROM product_sale WHERE tenant_id = ? AND order_no = ? AND stripe_payment_intent IS NOT NULL
           GROUP BY stripe_payment_intent LIMIT 1`,
          [req.tenantId, ret.order_no]
        );

        if (saleRows[0]?.stripe_payment_intent) {
          try {
            const refund = await gateway.stripe.refunds.create({
              payment_intent: saleRows[0].stripe_payment_intent,
              amount: Math.round(parseFloat(saleRows[0].total) * 100),
              reason: 'requested_by_customer',
              metadata: { order_no: ret.order_no, return_id: String(ret.id) },
            });
            refundId = refund.id;
          } catch (stripeErr) {
            // Don't block status update if refund fails — log and surface the error
            refundError = stripeErr.message;
            console.error('[Stripe refund error]', stripeErr.message);
          }
        }
      }
    }

    await db.query(
      'UPDATE product_returns SET status = ?, admin_note = ?, stripe_refund_id = COALESCE(?, stripe_refund_id) WHERE id = ? AND tenant_id = ?',
      [status, admin_note || null, refundId, req.params.id, req.tenantId]
    );

    res.json({ success: true, refund_id: refundId, refund_error: refundError });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
