const router = require('express').Router();
const db = require('../../config/db');
const customerAuth = require('../../middleware/customerAuth');
const { redeemGiftCard } = require('../giftCards');
const { getTenantStripe, toStripeAmount } = require('../../config/payments');
const { priceOrder, PricingError } = require('../../config/pricing');

// Find best store for a product variant (parent store first, then by priority)
async function findStoreForVariant(tenantId, product_variant_id) {
  const [rows] = await db.query(`
    SELECT i.store_id, i.quantity, s.priority, s.parent_store_id
    FROM inventory i
    JOIN stores s ON i.store_id = s.id AND s.tenant_id = i.tenant_id AND s.is_active = 1
    WHERE i.tenant_id = ? AND i.product_variation_id = ? AND i.quantity > 0
    ORDER BY s.parent_store_id ASC, s.priority ASC
    LIMIT 1
  `, [tenantId, product_variant_id]);
  return rows[0] || null;
}

// POST /quote — what the checkout will charge, priced by the server from database prices.
// The checkout shows these figures, so the shopper sees exactly what POST / charges.
router.post('/quote', async (req, res) => {
  try {
    const { totalCents, lines, ...quote } = await priceOrder(req.tenantId, req.body.items, req.body.gift_card_code);
    // Internal figures (cost price, tax share) stay on the server: this endpoint is public.
    res.json({ ...quote, lines: lines.map(({ actual_price, tax_share, ...line }) => line) });
  } catch (err) {
    res.status(err instanceof PricingError ? 400 : 500).json({ error: err.message });
  }
});

// POST / — create order from cart items. Only ids and quantities are taken from the browser;
// every price is looked up by priceOrder().
router.post('/', customerAuth, async (req, res) => {
  try {
    const { items, shipping, payment_method = 'stripe', gift_card_code } = req.body;
    if (!items?.length) return res.status(400).json({ error: 'No items provided' });
    if (!shipping?.name || !shipping?.line1 || !shipping?.city) {
      return res.status(400).json({ error: 'Shipping address required' });
    }

    // Every order is paid by card through the store's own Stripe account; without one, no orders.
    if (payment_method !== 'stripe') return res.status(400).json({ error: 'Unsupported payment method' });
    const gateway = await getTenantStripe(req.tenantId);
    if (!gateway) return res.status(400).json({ error: "This store isn't accepting online payments yet" });

    const quote = await priceOrder(req.tenantId, items, gift_card_code);

    // Verify inventory, counting every cart line of the same variant together
    const wanted = {};
    for (const line of quote.lines) wanted[line.product_variant_id] = (wanted[line.product_variant_id] || 0) + line.quantity;
    for (const [variantId, quantity] of Object.entries(wanted)) {
      const [inv] = await db.query(
        'SELECT COALESCE(SUM(quantity), 0) as total FROM inventory WHERE tenant_id = ? AND product_variation_id = ?',
        [req.tenantId, variantId]
      );
      if ((inv[0]?.total || 0) < quantity) {
        return res.status(400).json({ error: `Insufficient stock for item ${variantId}` });
      }
    }

    const order_no = `${req.tenant.slug.toUpperCase()}-${Date.now()}`;

    // A gift card covering the whole order needs no card payment: it is redeemed straight away.
    // Otherwise the gift card is only redeemed once the card payment succeeds (see /confirm).
    let intent = null;
    if (quote.totalCents > 0) {
      intent = await gateway.stripe.paymentIntents.create({
        amount: toStripeAmount(quote.totalCents, gateway.currency),
        currency: gateway.currency,
        metadata: {
          order_no,
          customer_id: String(req.customer.id),
          ...(quote.gift_card_code ? { gift_card_code: quote.gift_card_code, gift_card_amount: String(quote.gift_card_discount) } : {}),
        },
      });
    }
    const paidByGiftCard = !intent;

    // Insert one product_sale row per item; tax is shared out by each line's part of the subtotal
    for (const line of quote.lines) {
      const store = await findStoreForVariant(req.tenantId, line.product_variant_id);
      const store_id = store?.store_id || null;
      const itemTax = Math.round(quote.tax * line.tax_share * 100) / 100;

      await db.query(`
        INSERT INTO product_sale
          (tenant_id, customer_id, product_id, product_variant_id, quantity, sell_price,actual_price,
           tax_amount, payment_mode, payment_statu, order_no, stripe_payment_intent, store_id,
           shipping_name, shipping_line1, shipping_line2,
           shipping_city, shipping_state, shipping_pincode, shipping_phone, date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,  ?, ?, ?, ?, ?, ?, ?, NOW())
      `, [
        req.tenantId, req.customer.id, line.product_id, line.product_variant_id, line.quantity, line.unit_price, line.actual_price,
        itemTax, paidByGiftCard ? 'gift_card' : payment_method, paidByGiftCard ? 'paid' : 'pending',
        order_no, intent?.id || null, store_id,
        shipping.name, shipping.line1, shipping.line2 || '',
        shipping.city, shipping.state || '', shipping.pincode || '', shipping.phone || '',
      ]);
    }

    // Save services and addons per item, with the names and prices from the database
    for (const line of quote.lines) {
      for (const svc of line.services) {
        await db.query(
          'INSERT INTO order_services (tenant_id, order_no, product_variant_id, offering_id, offering_name, category_name, price) VALUES (?,?,?,?,?,?,?)',
          [req.tenantId, order_no, line.product_variant_id, svc.id, svc.name, svc.category_name || '', svc.price]
        );
      }
      for (const addon of line.addons) {
        await db.query(
          'INSERT INTO order_addons (tenant_id, order_no, product_variant_id, addon_id, addon_name, price) VALUES (?,?,?,?,?,?)',
          [req.tenantId, order_no, line.product_variant_id, addon.id, addon.name, addon.price]
        );
      }
    }

    if (paidByGiftCard && quote.gift_card_code) {
      await redeemGiftCard(req.tenantId, quote.gift_card_code, quote.gift_card_discount);
    }

    // Save shipping address to user_addresses if it's new
    if (shipping.line1 && shipping.city) {
      const [existing] = await db.query(
        'SELECT id FROM user_addresses WHERE tenant_id = ? AND user_id = ? AND line1 = ? AND city = ? AND pincode = ?',
        [req.tenantId, req.customer.id, shipping.line1, shipping.city, shipping.pincode || '']
      );
      if (!existing.length) {
        const [defaults] = await db.query(
          'SELECT id FROM user_addresses WHERE tenant_id = ? AND user_id = ? AND is_default = 1',
          [req.tenantId, req.customer.id]
        );
        const isDefault = defaults.length === 0 ? 1 : 0;
        await db.query(
          'INSERT INTO user_addresses (tenant_id, user_id, line1, line2, city, state, pincode, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [req.tenantId, req.customer.id, shipping.line1, shipping.line2 || '', shipping.city, shipping.state || '', shipping.pincode || '', isDefault]
        );
      }
    }

    res.json({ order_no, client_secret: intent?.client_secret || null, total: quote.total, success: true });
  } catch (err) {
    res.status(err instanceof PricingError ? 400 : 500).json({ error: err.message });
  }
});

// PUT /:order_no/confirm — mark payment as paid (called after Stripe confirms in the browser).
// The browser's word is not enough: the payment is checked with the store's Stripe account.
router.put('/:order_no/confirm', customerAuth, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT stripe_payment_intent FROM product_sale WHERE order_no = ? AND customer_id = ? AND tenant_id = ? AND stripe_payment_intent IS NOT NULL LIMIT 1',
      [req.params.order_no, req.customer.id, req.tenantId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Order not found' });

    const gateway = await getTenantStripe(req.tenantId);
    if (!gateway) return res.status(400).json({ error: "This store isn't accepting online payments yet" });
    const intent = await gateway.stripe.paymentIntents.retrieve(rows[0].stripe_payment_intent);
    if (intent.status !== 'succeeded') return res.status(402).json({ error: 'Payment has not been completed' });

    const [result] = await db.query(
      "UPDATE product_sale SET payment_statu = 'paid' WHERE order_no = ? AND customer_id = ? AND tenant_id = ? AND payment_statu <> 'paid'",
      [req.params.order_no, req.customer.id, req.tenantId]
    );
    // Redeem the gift card only on the first confirmation, so repeating this call can't spend it twice.
    if (result.affectedRows && intent.metadata?.gift_card_code) {
      try {
        await redeemGiftCard(req.tenantId, intent.metadata.gift_card_code, Number(intent.metadata.gift_card_amount));
      } catch (err) {
        console.error(`[Order ${req.params.order_no}] gift card could not be redeemed:`, err.message);
      }
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET / — my orders
router.get('/', customerAuth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        ps.order_no,
        MIN(ps.date) as date,
        ps.payment_statu as status,
        ps.order_status,
        ps.shipping_name, ps.shipping_city,
        SUM(ps.sell_price * ps.quantity) as total,
        JSON_ARRAYAGG(JSON_OBJECT(
          'product_id', ps.product_id,
          'product_variant_id', ps.product_variant_id,
          'quantity', ps.quantity,
          'price', ps.sell_price,
          'product_name', p.name,
          'product_slug', p.slug,
          'product_image', SUBSTRING_INDEX(p.images, ',', 1),
          'variant_size', pv.size,
          'variant_color', pv.color
        )) as items
      FROM product_sale ps
      LEFT JOIN products p ON ps.product_id = p.id AND p.tenant_id = ps.tenant_id
      LEFT JOIN product_variants pv ON ps.product_variant_id = pv.id AND pv.tenant_id = ps.tenant_id
      WHERE ps.tenant_id = ? AND ps.customer_id = ? AND ps.order_no IS NOT NULL
      GROUP BY ps.order_no, ps.payment_statu, ps.order_status, ps.shipping_name, ps.shipping_city
      ORDER BY date DESC
    `, [req.tenantId, req.customer.id]);

    const orderNos = rows.map(r => r.order_no);
    let servicesMap = {}, addonsMap = {};
    if (orderNos.length) {
      const [svcRows] = await db.query(
        `SELECT * FROM order_services WHERE tenant_id = ? AND order_no IN (${orderNos.map(() => '?').join(',')})`,
        [req.tenantId, ...orderNos]
      );
      const [addonRows] = await db.query(
        `SELECT * FROM order_addons WHERE tenant_id = ? AND order_no IN (${orderNos.map(() => '?').join(',')})`,
        [req.tenantId, ...orderNos]
      );
      for (const s of svcRows) { (servicesMap[s.order_no] = servicesMap[s.order_no] || []).push(s); }
      for (const a of addonRows) { (addonsMap[a.order_no] = addonsMap[a.order_no] || []).push(a); }
    }

    res.json(rows.map(r => ({
      ...r,
      items: typeof r.items === 'string' ? JSON.parse(r.items) : r.items,
      services: servicesMap[r.order_no] || [],
      addons: addonsMap[r.order_no] || [],
    })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /:order_no — single order detail
router.get('/:order_no', customerAuth, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT ps.*, p.name as product_name, p.slug as product_slug,
        SUBSTRING_INDEX(p.images, ',', 1) as product_image,
        pv.size, pv.color, pv.sku
      FROM product_sale ps
      LEFT JOIN products p ON ps.product_id = p.id AND p.tenant_id = ps.tenant_id
      LEFT JOIN product_variants pv ON ps.product_variant_id = pv.id AND pv.tenant_id = ps.tenant_id
      WHERE ps.order_no = ? AND ps.customer_id = ? AND ps.tenant_id = ?
    `, [req.params.order_no, req.customer.id, req.tenantId]);

    if (!rows.length) return res.status(404).json({ error: 'Order not found' });
    const [svcRows] = await db.query('SELECT * FROM order_services WHERE order_no = ? AND tenant_id = ?', [req.params.order_no, req.tenantId]);
    const [addonRows] = await db.query('SELECT * FROM order_addons WHERE order_no = ? AND tenant_id = ?', [req.params.order_no, req.tenantId]);
    res.json({ items: rows, services: svcRows, addons: addonRows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
