require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { resolveTenant } = require('./middleware/tenant');

const app = express();

const allowedOrigins = [process.env.FRONTEND_URL, 'http://localhost:3000','http://localhost:4003', 'http://localhost:4004','http://localhost:4005','http://52.64.40.205:4005','http://52.64.40.205:4004','http://32.199.52.84:4004','http://32.199.52.84:4005'];
const platformDomain = (process.env.PLATFORM_DOMAIN || '').toLowerCase();

app.use(cors({
  // Every tenant sub-domain (<slug>.<PLATFORM_DOMAIN>) is an allowed origin.
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    const host = new URL(origin).hostname;
    cb(null, !!platformDomain && (host === platformDomain || host.endsWith(`.${platformDomain}`)));
  },
  credentials: true,
}));
// Capture raw body for webhook HMAC verification before JSON parsing
app.use(express.json({
  verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); }
}));
app.use(express.urlencoded({ extended: true }));

// Serve uploaded files
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Platform console (super admins) — not tied to any tenant
app.use('/api/platform', require('./routes/platform'));

// Everything else belongs to the tenant identified by the request host.
// Health checks and third-party webhooks arrive without a tenant host, and the admin and POS
// logins find the store from the email (routes/auth.js).
const TENANT_FREE_PATHS = ['/health', '/platform', '/shipments/webhook/', '/auth/login', '/auth/store-login'];
app.use('/api', (req, res, next) =>
  TENANT_FREE_PATHS.some(p => req.path.startsWith(p)) ? next() : resolveTenant(req, res, next));

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/stores', require('./routes/stores'));
app.use('/api/brands', require('./routes/brands'));
app.use('/api/categories', require('./routes/categories'));
app.use('/api/vendors', require('./routes/vendors'));
app.use('/api/products', require('./routes/products'));
app.use('/api/product-variants', require('./routes/productVariants'));
app.use('/api/invoices', require('./routes/invoices'));
app.use('/api/purchase-lines', require('./routes/purchaseLines'));
app.use('/api/inventory', require('./routes/inventory'));
app.use('/api/services', require('./routes/services'));
app.use('/api/profit-loss', require('./routes/profitLoss'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/mega-menu', require('./routes/megaMenu'));
app.use('/api/banners', require('./routes/banners'));
app.use('/api/homepage-sections', require('./routes/homepageSections'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/blog-categories', require('./routes/blogCategories'));
app.use('/api/blogs', require('./routes/blogs'));
app.use('/api/newsletter', require('./routes/newsletter'));
app.use('/api/gift-cards', require('./routes/giftCards'));
app.use('/api/returns', require('./routes/returns'));
app.use('/api/pos', require('./routes/pos'));
app.use('/api/shipments', require('./routes/shipments'));
app.use('/api/bulk-upload', require('./routes/bulkUpload'));
app.use('/api/service-categories', require('./routes/serviceCategories'));
app.use('/api/service-offerings', require('./routes/serviceOfferings'));
app.use('/api/addons', require('./routes/addons'));
app.use('/api/pages', require('./routes/pages'));

// Customer-facing public/auth APIs
app.use('/api/customer/tenant', require('./routes/customer/tenant'));
app.use('/api/customer/payment-config', require('./routes/customer/paymentConfig'));
app.use('/api/customer/pages', require('./routes/customer/pages'));
app.use('/api/customer/auth', require('./routes/customer/auth'));
app.use('/api/customer/products', require('./routes/customer/products'));
app.use('/api/customer/orders', require('./routes/customer/orders'));
app.use('/api/customer/reviews', require('./routes/customer/reviews'));
app.use('/api/customer/homepage', require('./routes/customer/homepage'));
app.use('/api/customer/stores', require('./routes/customer/stores'));
app.use('/api/customer/blogs', require('./routes/customer/blogs'));
app.use('/api/customer/gift-cards', require('./routes/customer/giftCards'));
app.use('/api/customer/returns', require('./routes/customer/returns'));
app.use('/api/customer/tracking', require('./routes/shipments')); // re-use status endpoint

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

const PORT = process.env.PORT || 5001;
app.listen(PORT, () => console.log(`Papas Admin API running on port ${PORT}`));

module.exports = app;
