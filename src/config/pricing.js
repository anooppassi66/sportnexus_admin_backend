const db = require('./db');

// Checkout rules. The server applies them to database prices, so the amount a shopper is
// charged never depends on prices sent by the browser. All maths is in cents.
const FREE_SHIPPING_FROM = 10000; // orders of $100 or more ship free
const SHIPPING_FEE = 999;         // $9.99
const TAX_RATE = 0.07;

// An invalid cart (unknown item, service no longer offered, unusable gift card): shown to the shopper.
class PricingError extends Error {}

const cents = amount => Math.round(Number(amount || 0) * 100);
const money = c => c / 100;

// Services and add-ons arrive as ids or as { id } objects.
const idList = list => [...new Set((Array.isArray(list) ? list : [])
  .map(x => Number(x && typeof x === 'object' ? x.id : x)).filter(Boolean))];

// Extras of one kind ('services' or 'addons') that are linked to the product, active, and priced in the DB.
async function linkedExtras(tenantId, productId, kind, requested) {
  const wanted = idList(requested);
  if (!wanted.length) return [];
  const [rows] = kind === 'services'
    ? await db.query(
      `SELECT so.id, so.name, so.price, sc.name AS category_name
       FROM product_service_links psl
       JOIN service_offerings so ON so.id = psl.offering_id AND so.tenant_id = psl.tenant_id AND so.is_active = 1
       LEFT JOIN service_categories sc ON sc.id = so.category_id AND sc.tenant_id = so.tenant_id
       WHERE psl.tenant_id = ? AND psl.product_id = ? AND so.id IN (?)`,
      [tenantId, productId, wanted])
    : await db.query(
      `SELECT a.id, a.name, a.price
       FROM product_addon_links pal
       JOIN addons a ON a.id = pal.addon_id AND a.tenant_id = pal.tenant_id AND a.is_active = 1
       WHERE pal.tenant_id = ? AND pal.product_id = ? AND a.id IN (?)`,
      [tenantId, productId, wanted]);
  if (rows.length !== wanted.length) {
    throw new PricingError(`A selected ${kind === 'services' ? 'service' : 'add-on'} is no longer available. Please update your cart.`);
  }
  return rows.map(r => ({ ...r, price: money(cents(r.price)) }));
}

// Prices a cart: item prices (offer price, else selling price, else the product price),
// linked services and add-ons, shipping, tax on the subtotal, then the gift card.
async function priceOrder(tenantId, items, giftCardCode) {
  if (!Array.isArray(items) || !items.length) throw new PricingError('No items provided');

  const lines = [];
  for (const item of items) {
    const quantity = parseInt(item.quantity, 10);
    if (!(quantity > 0)) throw new PricingError('Invalid quantity');

    const [rows] = await db.query(
      `SELECT pv.id, pv.product_id, pv.actual_price,
              COALESCE(NULLIF(pv.offer_price, 0), NULLIF(pv.selling_price, 0), p.sell_price, 0) AS price
       FROM product_variants pv
       JOIN products p ON p.id = pv.product_id AND p.tenant_id = pv.tenant_id AND p.is_active = 1
       WHERE pv.tenant_id = ? AND pv.id = ? AND pv.is_active = 1`,
      [tenantId, item.product_variant_id]
    );
    const variant = rows[0];
    if (!variant) throw new PricingError('An item in your cart is no longer available. Please update your cart.');

    const services = await linkedExtras(tenantId, variant.product_id, 'services', item.services);
    const addons = await linkedExtras(tenantId, variant.product_id, 'addons', item.addons);
    const unit = cents(variant.price);
    const extras = [...services, ...addons].reduce((s, x) => s + cents(x.price), 0);

    lines.push({
      product_id: variant.product_id,
      product_variant_id: variant.id,
      quantity,
      unit_price: money(unit),
      actual_price: Number(variant.actual_price || 0),
      extras: money(extras),
      line_total: money((unit + extras) * quantity),
      services,
      addons,
      lineCents: (unit + extras) * quantity,
    });
  }

  const subtotal = lines.reduce((s, l) => s + l.lineCents, 0);
  const shipping = subtotal >= FREE_SHIPPING_FROM ? 0 : SHIPPING_FEE;
  const tax = Math.round(subtotal * TAX_RATE);

  let giftCardDiscount = 0;
  const code = String(giftCardCode || '').toUpperCase().trim();
  if (code) {
    const [gcRows] = await db.query(
      "SELECT balance, is_active, expires_at FROM gift_cards WHERE tenant_id = ? AND code = ? AND payment_status = 'paid'",
      [tenantId, code]
    );
    const gc = gcRows[0];
    const expired = gc?.expires_at && new Date(gc.expires_at) < new Date();
    if (!gc || !gc.is_active || Number(gc.balance) <= 0 || expired) throw new PricingError('This gift card cannot be used');
    giftCardDiscount = Math.min(cents(gc.balance), subtotal + shipping + tax);
  }

  const totalCents = subtotal + shipping + tax - giftCardDiscount;
  return {
    lines: lines.map(({ lineCents, ...line }) => ({ ...line, tax_share: subtotal ? lineCents / subtotal : 0 })),
    subtotal: money(subtotal),
    shipping: money(shipping),
    tax: money(tax),
    tax_rate: TAX_RATE,
    gift_card_code: code || null,
    gift_card_discount: money(giftCardDiscount),
    total: money(totalCents),
    totalCents,
  };
}

module.exports = { priceOrder, PricingError };
