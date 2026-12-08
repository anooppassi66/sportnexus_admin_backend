// Every table whose rows belong to one tenant. Each has a NOT NULL tenant_id column,
// and every query that touches one must filter by it (enforced in config/db.js).
module.exports = [
  'addons', 'banners', 'blog_categories', 'blogs', 'brands', 'categories', 'gift_cards',
  'homepage_sections', 'inventory', 'invoices', 'mega_menu', 'newsletter_subscribers',
  'order_addons', 'order_services', 'order_shipments', 'pos_sale_items', 'pos_sales',
  'product_addon_links', 'product_ratings', 'product_returns', 'product_sale', 'product_service',
  'product_service_links', 'product_variants', 'products', 'profit_loss', 'purchase_line',
  'service_categories', 'service_offerings', 'services', 'settings', 'stores', 'tenant_pages',
  'user_addresses', 'user_sessions', 'users', 'vendors',
];
