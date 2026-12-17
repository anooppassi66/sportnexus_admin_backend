// End-to-end tenant isolation check against a running API.
//
//   SUPER_ADMIN_EMAIL=... SUPER_ADMIN_PASSWORD=... node scripts/test-tenant-isolation.js
//
// Tenant A is the existing default tenant (DEFAULT_TENANT_SLUG, admin from TENANT_A_EMAIL /
// TENANT_A_PASSWORD). Tenant B is created fresh through the platform API, filled with data,
// and deleted again at the end (pass --keep to leave it).
require('dotenv').config();
const mysql = require('mysql2/promise');
const TENANT_TABLES = require('../src/config/tenantTables');

const API = process.env.API_URL || `http://localhost:${process.env.PORT || 5001}/api`;
const DOMAIN = process.env.PLATFORM_DOMAIN || 'localhost';
const A_SLUG = process.env.DEFAULT_TENANT_SLUG || 'papas';
const B_SLUG = `isotest${Date.now().toString(36)}`;
const hostOf = slug => `${slug}.${DOMAIN}`;

let failures = 0;
function check(ok, label) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
}

async function call(method, path, { host, slug, token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (host) headers['X-Tenant-Host'] = host;
  if (slug) headers['X-Tenant-Slug'] = slug; // how the common admin panel names its store
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

const ids = list => (Array.isArray(list) ? list.map(r => r.id) : []);

async function main() {
  const platform = await call('POST', '/platform/auth/login', {
    body: { email: process.env.SUPER_ADMIN_EMAIL, password: process.env.SUPER_ADMIN_PASSWORD },
  });
  if (!platform.data?.token) throw new Error(`Super admin login failed: ${JSON.stringify(platform.data)}`);
  const P = platform.data.token;

  const created = await call('POST', '/platform/tenants', {
    token: P,
    body: { name: 'Isolation Test Store', slug: B_SLUG, admin_name: 'Test Admin', admin_email: 'admin@isotest.local', admin_password: 'Isotest@123' },
  });
  check(created.status === 201, `platform creates tenant "${B_SLUG}"`);
  const bTenantId = created.data?.id;

  try {
    const dupe = await call('POST', '/platform/tenants', {
      token: P,
      body: { name: 'Dupe', slug: B_SLUG, admin_name: 'X', admin_email: 'x@x.local', admin_password: 'Isotest@123' },
    });
    check(dupe.status === 409, 'duplicate sub-domain is rejected');
    const reserved = await call('POST', '/platform/tenants', {
      token: P,
      body: { name: 'Bad', slug: 'admin', admin_name: 'X', admin_email: 'x@x.local', admin_password: 'Isotest@123' },
    });
    check(reserved.status === 400, 'reserved sub-domain is rejected');

    const A = { host: hostOf(A_SLUG) };
    const B = { host: hostOf(B_SLUG) };
    // Every store's admins sign in at one common admin address, so no store host is sent.
    // Tenant A is named in case its admin email is also used in another store.
    const aLogin = await call('POST', '/auth/login', { body: { email: process.env.TENANT_A_EMAIL || 'admin@papas.com', password: process.env.TENANT_A_PASSWORD || 'Admin@123', store: A_SLUG } });
    const bLogin = await call('POST', '/auth/login', { body: { email: 'admin@isotest.local', password: 'Isotest@123' } });
    A.token = aLogin.data?.token;
    B.token = bLogin.data?.token;
    check(!!A.token && aLogin.data.store?.slug === A_SLUG, "tenant A's admin signs in at the common admin address");
    check(!!B.token && bLogin.data.store?.slug === B_SLUG, "tenant B's admin signs in at the common address and the store is found from the email");
    check((await call('POST', '/auth/login', { body: { email: 'admin@isotest.local', password: 'wrong' } })).status === 401, 'a wrong admin password is refused');
    check((await call('GET', '/brands', { slug: B_SLUG, token: B.token })).status === 200, "the admin panel works in tenant B's store when it names that store");
    check((await call('GET', '/brands', { slug: A_SLUG, token: B.token })).status === 401, "tenant B's admin token is refused when the panel names tenant A");

    // The same email and password as an admin in two stores: the admin picks the store.
    const db = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
    const [copy] = await db.query(
      `INSERT INTO users (tenant_id, name, first_name, last_name, email, password_hash, role_id, is_active)
       SELECT (SELECT id FROM tenants WHERE slug = ?), name, first_name, last_name, email, password_hash, role_id, 1
         FROM users WHERE tenant_id = ? AND email = 'admin@isotest.local'`,
      [A_SLUG, bTenantId]
    );
    try {
      const both = await call('POST', '/auth/login', { body: { email: 'admin@isotest.local', password: 'Isotest@123' } });
      check(!both.data?.token && both.data?.stores?.map(st => st.slug).sort().join() === [A_SLUG, B_SLUG].sort().join(),
        'an admin of two stores is asked which store to open, without a token yet');
      const picked = await call('POST', '/auth/login', { body: { email: 'admin@isotest.local', password: 'Isotest@123', store: B_SLUG } });
      check(!!picked.data?.token && picked.data.store?.slug === B_SLUG, 'picking a store signs in to that store');
    } finally {
      await db.query('DELETE FROM users WHERE id = ? AND tenant_id = (SELECT id FROM tenants WHERE slug = ?)', [copy.insertId, A_SLUG]);
      await db.end();
    }

    // ── Tenant B creates data, reusing slugs that already exist in tenant A ──
    const aCategories = (await call('GET', '/categories', A)).data;
    const sharedSlug = aCategories[0]?.slug || 'bats';
    const asB = (method, path, body) => call(method, path, { ...B, body });
    const brand = await asB('POST', '/brands', { brand_name: 'Iso Brand' });
    const category = await asB('POST', '/categories', { name: 'Iso Category', slug: sharedSlug });
    check(category.status === 201, `tenant B can reuse a category slug tenant A already has ("${sharedSlug}")`);
    const product = await asB('POST', '/products', { product_code: 'ISO-1', name: 'Iso Bat', category_id: String(category.data.id), brand_id: brand.data.id, sell_price: 99 });
    const variant = await asB('POST', '/product-variants', { product_id: product.data.id, size: 'SH', sku: 'ISO-SKU-1', selling_price: 99 });
    const store = await asB('POST', '/stores', { name: 'Iso Store', email: 'store@isotest.local', password: 'Isotest@123' });
    await asB('POST', '/inventory', { store_id: store.data.id, product_variation_id: variant.data.id, quantity: 5 });
    const vendor = await asB('POST', '/vendors', { vendor_name: 'Iso Supplier' });
    const addon = await asB('POST', '/addons', { name: 'Iso Grip', price: 5 });
    check([brand, product, variant, store, vendor, addon].every(r => r.status === 201), 'tenant B creates brand, product, variant, store, vendor, addon');

    // ── The POS also signs in at the common address: the store is found from the email ──
    const posLogin = await call('POST', '/auth/store-login', { body: { email: 'store@isotest.local', password: 'Isotest@123' } });
    const posToken = posLogin.data?.token;
    check(!!posToken && posLogin.data.tenant?.slug === B_SLUG && posLogin.data.store?.id === store.data.id,
      "tenant B's POS account signs in at the common address and the store is found from the email");
    check((await call('POST', '/auth/store-login', { body: { email: 'store@isotest.local', password: 'wrong' } })).status === 401, 'a wrong POS password is refused');
    check((await call('GET', '/pos/products', { slug: B_SLUG, token: posToken })).status === 200, "the POS works in tenant B's store when it names that store");
    check((await call('GET', '/pos/products', { slug: A_SLUG, token: posToken })).status === 401, "tenant B's POS token is refused when the POS names tenant A");

    // The same POS email and password in two stores: the user picks the store.
    const posDb = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
    const [posCopy] = await posDb.query(
      `INSERT INTO stores (tenant_id, name, email, password_hash, is_active)
       SELECT (SELECT id FROM tenants WHERE slug = ?), name, email, password_hash, 1
         FROM stores WHERE tenant_id = ? AND email = 'store@isotest.local'`,
      [A_SLUG, bTenantId]
    );
    try {
      const both = await call('POST', '/auth/store-login', { body: { email: 'store@isotest.local', password: 'Isotest@123' } });
      check(!both.data?.token && both.data?.tenants?.map(t => t.slug).sort().join() === [A_SLUG, B_SLUG].sort().join(),
        'a POS email used in two stores is asked which store to open, without a token yet');
      const picked = await call('POST', '/auth/store-login', { body: { email: 'store@isotest.local', password: 'Isotest@123', tenant: A_SLUG } });
      check(!!picked.data?.token && picked.data.tenant?.slug === A_SLUG && picked.data.store?.id === posCopy.insertId,
        "picking a store signs the POS in to that store's account");
    } finally {
      await posDb.query('DELETE FROM stores WHERE id = ? AND tenant_id = (SELECT id FROM tenants WHERE slug = ?)', [posCopy.insertId, A_SLUG]);
      await posDb.end();
    }

    // ── Lists never mix tenants ──
    const lists = ['/brands', '/categories', '/products', '/product-variants', '/stores', '/inventory', '/vendors', '/addons', '/homepage-sections'];
    for (const path of lists) {
      const a = ids((await call('GET', path, A)).data);
      const b = ids((await call('GET', path, B)).data);
      check(a.length > 0 || path === '/vendors', `${path}: tenant A still sees its own rows (${a.length})`);
      check(!a.some(id => b.includes(id)), `${path}: tenant A and B lists share no rows`);
    }
    const bHome = (await call('GET', '/homepage-sections', B)).data;
    check(bHome.length === 5, 'new tenant was seeded with 5 homepage sections');

    // ── Direct access by ID across tenants ──
    check((await call('GET', `/brands/${brand.data.id}`, A)).status === 404, "tenant A gets 404 for tenant B's brand ID");
    check((await call('GET', `/products/${product.data.id}`, A)).status === 404, "tenant A gets 404 for tenant B's product ID");
    check((await call('GET', `/stores/${store.data.id}`, A)).status === 404, "tenant A gets 404 for tenant B's store ID");
    const aBrandId = ids((await call('GET', '/brands', A)).data)[0];
    check((await call('GET', `/brands/${aBrandId}`, B)).status === 404, "tenant B gets 404 for tenant A's brand ID");

    await call('PUT', `/brands/${brand.data.id}`, { ...A, body: { brand_name: 'HIJACKED' } });
    await call('PATCH', `/products/${product.data.id}/toggle`, A);
    const bBrand = (await call('GET', `/brands/${brand.data.id}`, B)).data;
    const bProduct = (await call('GET', `/products/${product.data.id}`, B)).data;
    check(bBrand.brand_name === 'Iso Brand', "tenant A's update of tenant B's brand changes nothing");
    check(bProduct.is_active === 1, "tenant A's toggle of tenant B's product changes nothing");

    // ── Tokens are bound to their tenant ──
    check((await call('GET', '/brands', { host: A.host, token: B.token })).status === 401, "tenant B's token is rejected on tenant A's host");
    check((await call('GET', '/brands', { host: B.host, token: A.token })).status === 401, "tenant A's token is rejected on tenant B's host");
    check((await call('GET', '/brands', { host: A.host, token: P })).status === 401, 'super admin token is rejected by tenant admin routes');
    check((await call('GET', '/platform/tenants', { token: A.token })).status === 403, 'tenant admin token is rejected by platform routes');

    // ── Storefront ──
    const aShop = (await call('GET', '/customer/products?limit=24', { host: A.host })).data.products.map(p => p.slug);
    const bShop = (await call('GET', '/customer/products?limit=24', { host: B.host })).data.products.map(p => p.slug);
    check(bShop.length === 1 && bShop[0] === 'iso-bat', "tenant B's storefront lists only its own product");
    check(!aShop.includes('iso-bat'), "tenant A's storefront does not list tenant B's product");
    check((await call('GET', '/customer/products/iso-bat', { host: A.host })).status === 404, "tenant B's product page 404s on tenant A's host");
    check((await call('GET', '/customer/products/iso-bat', { host: B.host })).status === 200, "tenant B's product page works on its own host");
    const bStores = (await call('GET', '/customer/stores', { host: B.host })).data;
    check(bStores.length === 1 && bStores[0].name === 'Iso Store', "tenant B's storefront store list shows only its store");

    // ── Customers are per tenant ──
    const email = `shopper-${B_SLUG}@example.com`;
    const regA = await call('POST', '/customer/auth/register', { host: A.host, body: { email, password: 'Shopper@123' } });
    const regB = await call('POST', '/customer/auth/register', { host: B.host, body: { email, password: 'Shopper@123' } });
    check(regA.status === 200 && regB.status === 200, 'the same email can register as a customer in both tenants');
    check((await call('GET', '/customer/auth/me', { host: A.host, token: regB.data?.token })).status === 401, "tenant B's customer token is rejected on tenant A's host");
    const meB = await call('GET', '/customer/auth/me', { host: B.host, token: regB.data?.token });
    check(meB.status === 200 && meB.data.email === email, "tenant B's customer can read their own profile");

    // ── Shoppers cannot use admin routes ──
    check((await call('GET', '/brands', { host: B.host, token: regB.data?.token })).status === 403, "a shopper's token is rejected by admin routes");
    check((await call('POST', '/auth/login', { host: B.host, body: { email, password: 'Shopper@123' } })).status === 401, 'a shopper cannot log in to the admin panel');

    // ── Payment gateway keys are per tenant ──
    const B_PK = 'pk_test_isoB000000000000PUBLIC';
    const B_SK = 'sk_test_isoB000000000000SECRET';
    const savePay = (who, body) => call('PUT', '/settings/payment', { ...who, body });
    check((await savePay(B, { stripe_publishable_key: B_PK })).status === 400, 'a publishable key without a secret key is rejected');
    check((await savePay(B, { stripe_publishable_key: B_PK, stripe_secret_key: 'sk_live_mixed' })).status === 400, 'mixing test and live keys is rejected');
    check((await savePay(B, { stripe_publishable_key: B_PK, stripe_secret_key: B_SK, stripe_currency: 'aud' })).status === 200, 'tenant B saves its own Stripe keys');
    check((await call('PUT', '/settings/payment', { host: B.host, token: regB.data?.token, body: { stripe_publishable_key: 'pk_test_x', stripe_secret_key: 'sk_test_x' } })).status === 403, "a shopper's token cannot change the store's Stripe keys");

    const bPay = (await call('GET', '/settings/payment', B)).data;
    check(bPay?.stripe_secret_key_hint === 'sk_test_…CRET' && !JSON.stringify(bPay).includes(B_SK), "tenant B's admin sees only a hint of the saved secret key");
    check(!JSON.stringify((await call('GET', '/settings', B)).data).includes('stripe'), 'the general settings response carries no Stripe fields');
    check((await call('GET', '/settings/payment', A)).data?.stripe_publishable_key !== B_PK, "tenant A's admin does not see tenant B's keys");
    const bConfig = (await call('GET', '/customer/payment-config', { host: B.host })).data;
    check(bConfig?.stripe_publishable_key === B_PK && bConfig.currency === 'aud', "tenant B's checkout gets tenant B's publishable key and currency");
    check(!JSON.stringify(bConfig).includes(B_SK), "the public checkout config never includes the secret key");
    check((await call('GET', '/customer/payment-config', { host: A.host })).data?.stripe_publishable_key !== B_PK, "tenant A's checkout does not get tenant B's key");

    const conn = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
    const [[stored]] = await conn.query('SELECT stripe_secret_key FROM settings WHERE tenant_id = ?', [bTenantId]);
    await conn.end();
    check(!!stored?.stripe_secret_key && !stored.stripe_secret_key.includes('sk_'), 'the secret key is stored encrypted');

    check((await savePay(B, { stripe_publishable_key: B_PK, stripe_secret_key: '', stripe_currency: 'gbp' })).status === 200, 'saving with a blank secret key keeps the saved one');
    check((await call('GET', '/settings/payment', B)).data?.stripe_secret_key_hint === 'sk_test_…CRET', 'the saved secret key is unchanged');
    await call('DELETE', '/settings/payment', B);
    check((await call('GET', '/customer/payment-config', { host: B.host })).data?.stripe_publishable_key === null, 'after removing keys, checkout has no Stripe key');

    // ── No Stripe keys: no orders, no gift cards ──
    const order = { items: [{ product_id: product.data.id, product_variant_id: variant.data.id, quantity: 1, unit_price: 99 }], shipping: { name: 'T', line1: '1 St', city: 'X' } };
    const noKeysOrder = await call('POST', '/customer/orders', { host: B.host, token: regB.data?.token, body: { ...order, payment_method: 'stripe' } });
    check(noKeysOrder.status === 400 && /accepting online payments/.test(noKeysOrder.data?.error), 'a store without Stripe keys cannot take orders');
    check((await call('POST', '/customer/orders', { host: B.host, token: regB.data?.token, body: { ...order, payment_method: 'cod' } })).status === 400, 'orders cannot skip card payment by choosing another method');
    const noKeysGift = await call('POST', '/gift-cards/purchase', { host: B.host, body: { amount: 50, purchaser_email: email } });
    check(noKeysGift.status === 400 && /accepting online payments/.test(noKeysGift.data?.error), 'a store without Stripe keys cannot sell gift cards');

    // ── Easyship keys and webhooks are per tenant ──
    check((await call('PUT', '/settings/easyship', { ...B, body: { webhook_secret: 'x' } })).status === 400, 'Easyship settings need an API key');
    const ES_SECRET = 'whsec_isoB_easyship';
    check((await call('PUT', '/settings/easyship', { ...B, body: { api_key: 'sand_isoB_000000KEY1', webhook_secret: ES_SECRET } })).status === 200, 'tenant B saves its Easyship keys');
    const bShip = (await call('GET', '/settings/easyship', B)).data;
    check(bShip?.api_key_hint === 'sand_…KEY1' && bShip.webhook_secret_set && bShip.webhook_path.endsWith(`/${B_SLUG}`), 'tenant B sees a key hint and its own webhook URL');
    check((await call('GET', '/settings/easyship', A)).data?.api_key_hint !== 'sand_…KEY1', "tenant A does not see tenant B's Easyship key");

    // Both tenants have a shipment with the same Easyship ID; B's webhook may only touch B's.
    await call('POST', '/shipments/ISO-ORDER-1', { ...A, body: { easyship_shipment_id: 'ES-ISO-SHARED' } });
    await call('POST', '/shipments/ISO-ORDER-1', { ...B, body: { easyship_shipment_id: 'ES-ISO-SHARED' } });
    const hookBody = JSON.stringify({ event: 'shipment.tracking.status.changed', data: { shipment: { easyship_shipment_id: 'ES-ISO-SHARED' }, tracking: { tracking_state: 'delivered' } } });
    const crypto = require('crypto');
    const sendHook = signature => fetch(`${API}/shipments/webhook/easyship/${B_SLUG}`, {
      method: 'POST', body: hookBody,
      headers: { 'Content-Type': 'application/json', ...(signature ? { 'X-Easyship-Signature': signature } : {}) },
    });
    check((await sendHook(null)).status === 401, 'an unsigned Easyship webhook is rejected');
    check((await sendHook('sha256=forged')).status === 401, 'a wrongly signed Easyship webhook is rejected');
    const signed = await sendHook('sha256=' + crypto.createHmac('sha256', ES_SECRET).update(hookBody).digest('hex'));
    check(signed.status === 200, 'a correctly signed Easyship webhook is accepted');
    const aShipment = (await call('GET', '/shipments/ISO-ORDER-1', A)).data;
    const bShipment = (await call('GET', '/shipments/ISO-ORDER-1', B)).data;
    check(bShipment?.tracking_state === 'delivered' && aShipment?.tracking_state === 'created', "tenant B's webhook updates only tenant B's shipment");

    // ── Branding and pages are per tenant ──
    check((await call('PUT', '/settings/branding', { ...B, body: { primary_color: 'blue' } })).status === 400, 'an invalid colour is rejected');
    check((await call('PUT', '/settings/branding', { ...B, body: { primary_color: '#1d4ed8', secondary_color: '#0f172a' } })).status === 200, 'tenant B saves its colours');
    const bTenant = (await call('GET', '/customer/tenant', { host: B.host })).data;
    const aTenant = (await call('GET', '/customer/tenant', { host: A.host })).data;
    check(bTenant.primary_color === '#1d4ed8' && aTenant.primary_color !== '#1d4ed8', "tenant B's colours show only on tenant B's storefront");
    check((await call('PUT', '/settings/branding', { ...B, body: { primary_text_color: 'white' } })).status === 400, 'an invalid text colour is rejected');
    await call('PUT', '/settings/branding', { ...B, body: { primary_color: '#ffffff', primary_text_color: '#111827', secondary_color: '#f8fafc', secondary_text_color: '#0f172a', accent_color: '#1d4ed8' } });
    const bText = (await call('GET', '/customer/tenant', { host: B.host })).data;
    check(bText.primary_text_color === '#111827' && bText.secondary_text_color === '#0f172a', 'tenant B saves text colours for its primary and header/footer colours');
    check(bText.accent_color === '#1d4ed8', 'tenant B saves a link & highlight colour');
    check((await call('GET', '/customer/tenant', { host: A.host })).data?.primary_text_color !== '#111827', "tenant B's text colours don't affect tenant A");
    const aAbout = (await call('GET', '/customer/pages/our-story', { host: A.host })).data;
    check((await call('PUT', '/pages/our-story', { ...B, body: { title: 'About Iso', subtitle: 'Hi', content: '## 2020 — Founded\nWe opened.' } })).status === 200, 'tenant B saves its About page');
    check((await call('GET', '/customer/pages/our-story', { host: B.host })).data?.title === 'About Iso', "tenant B's storefront shows tenant B's About page");
    const aAboutAfter = (await call('GET', '/customer/pages/our-story', { host: A.host })).data;
    check(aAboutAfter.title === aAbout.title && aAboutAfter.content === aAbout.content, "tenant A's About page is unchanged");
    check((await call('GET', '/customer/pages/privacy-policy', { host: B.host })).data?.content === '', "tenant B's unwritten pages are empty, not tenant A's");
    check((await call('PUT', '/pages/not-a-page', { ...B, body: { title: 'x' } })).status === 404, 'only the known store pages can be saved');

    // ── The category bar / mega menu is per tenant ──
    const aMenu = (await call('GET', '/mega-menu', { host: A.host })).data;
    const menuItem = { title: 'Iso Running', slug: 'iso-running', link: '/cricket/iso-running', highlight: true, sort_order: 1, data: { version: 2, items: [{ id: 'x', label: 'Trail', href: '/cricket/trail', depth: 1 }] } };
    const bItem = await call('POST', '/mega-menu', { ...B, body: menuItem });
    check(bItem.status === 201, 'tenant B adds a menu item with its own label and link');
    check((await call('POST', '/mega-menu', { ...B, body: menuItem })).status === 409, 'a second menu item with the same name is refused');
    check((await call('POST', '/mega-menu', { ...B, body: { ...menuItem, slug: 'iso-bad', link: 'javascript:alert(1)' } })).status === 400, 'a javascript: menu link is refused');
    const bMenu = (await call('GET', '/mega-menu', { host: B.host })).data;
    check(bMenu.length === 1 && bMenu[0].title === 'Iso Running' && bMenu[0].link === '/cricket/iso-running' && bMenu[0].highlight === 1,
      "tenant B's storefront menu has only tenant B's item, with its link and highlight");
    const aMenuAfter = (await call('GET', '/mega-menu', { host: A.host })).data;
    check(aMenuAfter.length === aMenu.length && !aMenuAfter.some(m => m.title === 'Iso Running'), "tenant A's storefront menu is unchanged");
    if (aMenu[0]) {
      await call('PUT', `/mega-menu/${aMenu[0].id}`, { ...B, body: { ...menuItem, title: 'Hijacked' } });
      check((await call('GET', '/mega-menu', { host: A.host })).data[0]?.title === aMenu[0].title, "tenant B cannot rename tenant A's menu item");
    }

    // ── Checkout pricing comes from the database, never from the browser ──
    await call('PUT', `/product-variants/${variant.data.id}`, { ...B, body: { product_id: product.data.id, size: 'SH', sku: 'ISO-SKU-1', actual_price: 40, selling_price: 99, offer_price: 89 } });
    const svcCat = await asB('POST', '/service-categories', { name: 'Iso Knocking' });
    const svc = await asB('POST', '/service-offerings', { category_id: svcCat.data.id, name: 'Machine Knock', price: 20 });
    await asB('PUT', `/products/${product.data.id}/services`, { offering_ids: [svc.data.id] });
    await asB('PUT', `/products/${product.data.id}/addons`, { addon_ids: [addon.data.id] });
    const unlinkedAddon = await asB('POST', '/addons', { name: 'Iso Not Linked', price: 1 });
    const quote = body => call('POST', '/customer/orders/quote', { host: B.host, body });
    const line = { product_variant_id: variant.data.id, quantity: 2, services: [svc.data.id], addons: [addon.data.id] };

    const q1 = (await quote({ items: [{ ...line, unit_price: 0.01 }] })).data;
    // (89 offer price + 20 service + 5 add-on) x 2 = 228; free shipping; 7% tax = 15.96
    check(q1?.subtotal === 228 && q1.shipping === 0 && q1.tax === 15.96 && q1.total === 243.96,
      `quote uses database prices for item, service and add-on, ignoring the browser's price (got ${JSON.stringify(q1 && { s: q1.subtotal, sh: q1.shipping, t: q1.tax, tot: q1.total })})`);
    const q2 = (await quote({ items: [{ product_variant_id: variant.data.id, quantity: 1 }] })).data;
    check(q2?.subtotal === 89 && q2.shipping === 9.99 && q2.tax === 6.23 && q2.total === 105.22, 'orders under $100 pay shipping, and tax is added');
    check((await quote({ items: [{ ...line, addons: [unlinkedAddon.data.id] }] })).status === 400, "an add-on that isn't offered with the product is refused");
    const aVariantId = ids((await call('GET', '/product-variants', A)).data)[0];
    check((await quote({ items: [{ product_variant_id: aVariantId, quantity: 1 }] })).status === 400, "another store's item can't be priced or bought");

    const gcConn = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
    await gcConn.query(
      "INSERT INTO gift_cards (tenant_id, code, amount, balance, purchaser_email, payment_status) VALUES (?, 'ISO-GC-50', 50, 50, 'x@iso.local', 'paid'), (?, 'ISO-GC-1000', 1000, 1000, 'x@iso.local', 'paid'), (?, 'ISO-GC-UNPAID', 50, 50, 'x@iso.local', 'pending')",
      [bTenantId, bTenantId, bTenantId]
    );
    const q3 = (await quote({ items: [line], gift_card_code: 'iso-gc-50' })).data;
    check(q3?.gift_card_discount === 50 && q3.total === 193.96, 'a gift card is taken off the server total');
    check((await quote({ items: [line], gift_card_code: 'ISO-GC-UNPAID' })).status === 400, "an unpaid gift card can't be used");

    await savePay(B, { stripe_publishable_key: B_PK, stripe_secret_key: 'sk_test_isoB_fakeKEY', stripe_currency: 'aud' });
    const placeOrder = gift_card_code => call('POST', '/customer/orders', { host: B.host, token: regB.data?.token, body: { ...order, items: [line], gift_card_code } });
    const partial = await placeOrder('ISO-GC-50');
    const [[gc50]] = await gcConn.query("SELECT balance FROM gift_cards WHERE tenant_id = ? AND code = 'ISO-GC-50'", [bTenantId]);
    check(partial.status === 500 && Number(gc50.balance) === 50, 'when the card payment cannot be set up, the gift card is not spent');

    const full = await placeOrder('ISO-GC-1000');
    check(full.status === 200 && full.data.client_secret === null && full.data.total === 0, 'a gift card covering the whole order needs no card payment');
    const [saleRows] = await gcConn.query('SELECT sell_price, actual_price, payment_statu, payment_mode FROM product_sale WHERE tenant_id = ? AND order_no = ?', [bTenantId, full.data.order_no]);
    const [svcRows] = await gcConn.query('SELECT price FROM order_services WHERE tenant_id = ? AND order_no = ?', [bTenantId, full.data.order_no]);
    const [[gc1000]] = await gcConn.query("SELECT balance FROM gift_cards WHERE tenant_id = ? AND code = 'ISO-GC-1000'", [bTenantId]);
    check(saleRows.length === 1 && Number(saleRows[0].sell_price) === 89 && Number(saleRows[0].actual_price) === 40, 'the order stores the database price and cost');
    check(saleRows[0]?.payment_statu === 'paid' && saleRows[0].payment_mode === 'gift_card' && Number(svcRows[0]?.price) === 20, 'the gift-card order is paid, with its service at the database price');
    check(Number(gc1000.balance) === 1000 - 243.96, `the gift card is charged exactly the order total (balance ${gc1000.balance})`);
    await gcConn.end();
    await call('DELETE', '/settings/payment', B);

    // The shipment this run added to tenant A.
    const cleanup = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
    await cleanup.query("DELETE FROM order_shipments WHERE order_no = 'ISO-ORDER-1' AND tenant_id = (SELECT id FROM tenants WHERE slug = ?)", [A_SLUG]);
    await cleanup.end();

    // ── Suspension ──
    await call('PATCH', `/platform/tenants/${bTenantId}/status`, { token: P, body: { status: 'suspended' } });
    const suspended = await call('GET', '/customer/products', { host: B.host });
    check(suspended.status === 503 && suspended.data?.code === 'TENANT_SUSPENDED', 'suspended tenant returns 503 TENANT_SUSPENDED');
    check((await call('POST', '/auth/login', { body: { email: 'admin@isotest.local', password: 'Isotest@123' } })).status === 503, "a suspended store's admin cannot sign in");
    check((await call('POST', '/auth/store-login', { body: { email: 'store@isotest.local', password: 'Isotest@123' } })).status === 503, "a suspended store's POS cannot sign in");
    check((await call('GET', '/brands', A)).status === 200, 'suspending tenant B does not affect tenant A');
    await call('PATCH', `/platform/tenants/${bTenantId}/status`, { token: P, body: { status: 'active' } });
    check((await call('GET', '/customer/products', { host: B.host })).status === 200, 'reactivated tenant is served again');

    check((await call('GET', '/customer/tenant', { host: hostOf('no-such-store') })).status === 404, 'unknown sub-domain returns 404');

    // Clean up the customer this run added to tenant A.
    if (regA.data?.user?.id) {
      const conn = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
      await conn.query('DELETE FROM users WHERE id = ? AND tenant_id = (SELECT id FROM tenants WHERE slug = ?)', [regA.data.user.id, A_SLUG]);
      await conn.end();
    }
  } finally {
    if (bTenantId && !process.argv.includes('--keep')) {
      const conn = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
      await conn.query('SET FOREIGN_KEY_CHECKS = 0');
      for (const table of TENANT_TABLES) await conn.query(`DELETE FROM \`${table}\` WHERE tenant_id = ?`, [bTenantId]);
      await conn.query('DELETE FROM tenants WHERE id = ?', [bTenantId]);
      await conn.query('SET FOREIGN_KEY_CHECKS = 1');
      await conn.end();
      console.log(`Removed test tenant "${B_SLUG}"`);
    }
  }

  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll isolation checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });
