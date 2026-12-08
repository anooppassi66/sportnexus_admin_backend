const router = require('express').Router();
const db = require('../../config/db');

async function resolvePermalink(tenantId, permalink) {
  const segments = permalink.split('/').filter(Boolean);
  const lastSlug = segments[segments.length - 1];
  if (!lastSlug) return null;
  const [rows] = await db.query(
    'SELECT id FROM categories WHERE tenant_id = ? AND slug = ? AND is_active = 1 LIMIT 1',
    [tenantId, lastSlug]
  );
  return rows[0]?.id || null;
}

// GET /filters — brands, price ranges, parent categories
router.get('/filters', async (req, res) => {
  try {
    const [brands] = await db.query('SELECT id, brand_name FROM brands WHERE tenant_id = ? AND is_active = 1 ORDER BY brand_name', [req.tenantId]);
    const [categories] = await db.query(`
      SELECT c.id, c.name, c.slug,
        JSON_ARRAYAGG(JSON_OBJECT('id', ch.id, 'name', ch.name, 'slug', ch.slug)) as children
      FROM categories c
      LEFT JOIN categories ch ON ch.parent_id = c.id AND ch.tenant_id = c.tenant_id AND ch.is_active = 1
      WHERE c.tenant_id = ? AND c.parent_id IS NULL AND c.is_active = 1
      GROUP BY c.id
      ORDER BY c.name
    `, [req.tenantId]);

    const priceRanges = [
      { label: 'Under $50',     min: 0,   max: 50 },
      { label: '$50 – $100',   min: 50,  max: 100 },
      { label: '$100 – $200',  min: 100, max: 200 },
      { label: 'Over $200',    min: 200, max: 99999 },
    ];

    res.json({
      brands,
      price_ranges: priceRanges,
      categories: categories.map(c => ({
        ...c,
        children: c.children ? (typeof c.children === 'string' ? JSON.parse(c.children) : c.children).filter(ch => ch.id) : []
      })),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET / — fetch products with search, filter, sort, pagination
router.get('/', async (req, res) => {
  try {
    const { q, permalink, category_id, brand_ids, price_min, price_max, sort = 'newest', page = 1, limit = 8 } = req.query;

    let catId = category_id ? parseInt(category_id) : null;
    if (permalink && !catId) catId = await resolvePermalink(req.tenantId, permalink);

    const brandList = brand_ids ? brand_ids.split(',').map(Number).filter(Boolean) : [];
    const pageNum = Math.max(1, parseInt(page) || 1);
    const limitNum = Math.min(24, Math.max(1, parseInt(limit) || 8));
    const offset = (pageNum - 1) * limitNum;

    const where = ['p.tenant_id = ?', 'p.is_active = 1'];
    const params = [req.tenantId];
    const havingClauses = [];
    const havingParams = [];

    if (q) {
      where.push('(p.name LIKE ? OR p.description LIKE ?)');
      params.push(`%${q}%`, `%${q}%`);
    }
    if (catId) {
      where.push('FIND_IN_SET(?, p.category_id)');
      params.push(String(catId));
    }
    if (brandList.length) {
      where.push(`p.brand_id IN (${brandList.map(() => '?').join(',')})`);
      params.push(...brandList);
    }
    if (price_min) { havingClauses.push('sell_price >= ?'); havingParams.push(parseFloat(price_min)); }
    if (price_max) { havingClauses.push('sell_price <= ?'); havingParams.push(parseFloat(price_max)); }

    const whereSQL = `WHERE ${where.join(' AND ')}`;
    const havingSQL = havingClauses.length ? `HAVING ${havingClauses.join(' AND ')}` : '';

    const sortMap = {
      price_asc: 'sell_price ASC',
      price_desc: 'sell_price DESC',
      top_rated: 'avg_rating DESC, rating_count DESC',
      newest: 'p.created_at DESC',
      featured: 'p.created_at DESC',
    };
    const orderSQL = `ORDER BY ${sortMap[sort] || 'p.created_at DESC'}`;

    const baseQuery = `
      SELECT
        p.id, p.name, p.slug, p.images, p.created_at,
        b.brand_name, b.id as brand_id,
        COALESCE(MIN(pv.selling_price), p.sell_price) as sell_price,
        MIN(pv.offer_price) as min_offer_price,
        ROUND(COALESCE(AVG(pr.rating), 0), 1) as avg_rating,
        COUNT(DISTINCT pr.id) as rating_count
      FROM products p
      LEFT JOIN brands b ON p.brand_id = b.id AND b.tenant_id = p.tenant_id
      LEFT JOIN product_variants pv ON pv.product_id = p.id AND pv.tenant_id = p.tenant_id AND pv.is_active = 1
      LEFT JOIN product_ratings pr ON pr.product_id = p.id AND pr.tenant_id = p.tenant_id
      ${whereSQL}
      GROUP BY p.id, p.name, p.slug, p.images, p.created_at, b.brand_name, b.id
      ${havingSQL}
    `;

    const allParams = [...params, ...havingParams];
    const [rows] = await db.query(`${baseQuery} ${orderSQL} LIMIT ? OFFSET ?`, [...allParams, limitNum, offset]);
    const [countRows] = await db.query(`SELECT COUNT(*) as total FROM (${baseQuery}) as sub`, allParams);


    const total = countRows[0].total;
    res.json({
      products: rows.map(p => ({
        id: p.id,
        name: p.name,
        slug: p.slug,
        image: p.images ? p.images.split(',')[0] : null,
        brand_name: p.brand_name,
        brand_id: p.brand_id,
        sell_price: p.sell_price,
        avg_rating: p.avg_rating,
        rating_count: p.rating_count,
        link: `/products/${p.slug}`,
      })),
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /:slug — single product detail with variants, stock, reviews
router.get('/:slug', async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT p.*, b.brand_name, b.id as brand_id,
        ROUND(COALESCE(AVG(pr.rating), 0), 1) as avg_rating,
        COUNT(DISTINCT pr.id) as rating_count
      FROM products p
      LEFT JOIN brands b ON p.brand_id = b.id AND b.tenant_id = p.tenant_id
      LEFT JOIN product_ratings pr ON pr.product_id = p.id AND pr.tenant_id = p.tenant_id
      WHERE p.tenant_id = ? AND p.slug = ? AND p.is_active = 1
      GROUP BY p.id
    `, [req.tenantId, req.params.slug]);

    if (!rows[0]) return res.status(404).json({ error: 'Product not found' });
    const product = rows[0];

    // Variants with total stock across all stores (priority: parent store first for display)
    const [variants] = await db.query(`
      SELECT pv.*,
        COALESCE(SUM(i.quantity), 0) as total_stock,
        COALESCE(
          SUM(CASE WHEN s.parent_store_id = 0 THEN i.quantity ELSE 0 END), 0
        ) as parent_stock
      FROM product_variants pv
      LEFT JOIN inventory i ON i.product_variation_id = pv.id AND i.tenant_id = pv.tenant_id
      LEFT JOIN stores s ON i.store_id = s.id AND s.tenant_id = pv.tenant_id AND s.is_active = 1
      WHERE pv.tenant_id = ? AND pv.product_id = ? AND pv.is_active = 1
      GROUP BY pv.id
      ORDER BY pv.id ASC
    `, [req.tenantId, product.id]);

    const [reviews] = await db.query(`
      SELECT pr.id, pr.rating, pr.title, pr.body, pr.is_verified_purchase, pr.created_at,
        COALESCE(u.name, pr.customer_name) as reviewer_name
      FROM product_ratings pr
      LEFT JOIN users u ON pr.customer_id = u.id AND u.tenant_id = pr.tenant_id
      WHERE pr.tenant_id = ? AND pr.product_id = ?
      ORDER BY pr.created_at DESC
      LIMIT 20
    `, [req.tenantId, product.id]);

    // Related products in same category
    const catIds = product.category_id ? product.category_id.split(',').map(Number).filter(Boolean) : [];
    let related = [];
    if (catIds.length) {
      const [relRows] = await db.query(`
        SELECT p.id, p.name, p.slug, p.images,
          COALESCE(MIN(pv.selling_price), p.sell_price) as sell_price,
          b.brand_name
        FROM products p
        LEFT JOIN brands b ON p.brand_id = b.id AND b.tenant_id = p.tenant_id
        LEFT JOIN product_variants pv ON pv.product_id = p.id AND pv.tenant_id = p.tenant_id AND pv.is_active = 1
        WHERE p.tenant_id = ? AND p.is_active = 1 AND p.id != ? AND FIND_IN_SET(?, p.category_id)
        GROUP BY p.id
        LIMIT 6
      `, [req.tenantId, product.id, catIds[catIds.length - 1]]);
      related = relRows.map(r => ({ ...r, image: r.images ? r.images.split(',')[0] : null }));
    }

    // Services grouped by category
    const [serviceRows] = await db.query(`
      SELECT so.id, so.name, so.price, sc.id as category_id, sc.name as category_name
      FROM product_service_links psl
      JOIN service_offerings so ON psl.offering_id = so.id AND so.tenant_id = psl.tenant_id AND so.is_active = 1
      LEFT JOIN service_categories sc ON so.category_id = sc.id AND sc.tenant_id = psl.tenant_id
      WHERE psl.tenant_id = ? AND psl.product_id = ?
      ORDER BY sc.name ASC, so.name ASC
    `, [req.tenantId, product.id]);

    // Group services by category
    const servicesByCat = {};
    for (const row of serviceRows) {
      const key = row.category_id || 0;
      if (!servicesByCat[key]) servicesByCat[key] = { id: row.category_id, name: row.category_name || 'Services', items: [] };
      servicesByCat[key].items.push({ id: row.id, name: row.name, price: parseFloat(row.price) });
    }
    const services = Object.values(servicesByCat);

    // Addons
    const [addonRows] = await db.query(`
      SELECT a.id, a.name, a.price
      FROM product_addon_links pal
      JOIN addons a ON pal.addon_id = a.id AND a.tenant_id = pal.tenant_id AND a.is_active = 1
      WHERE pal.tenant_id = ? AND pal.product_id = ?
      ORDER BY a.name ASC
    `, [req.tenantId, product.id]);

    res.json({
      ...product,
      images: product.images ? product.images.split(',') : [],
      variants,
      reviews,
      related,
      services,
      addons: addonRows.map(a => ({ ...a, price: parseFloat(a.price) })),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /:slug/reviews — public reviews list
router.get('/:slug/reviews', async (req, res) => {
  try {
    const [products] = await db.query('SELECT id FROM products WHERE tenant_id = ? AND slug = ?', [req.tenantId, req.params.slug]);
    if (!products[0]) return res.status(404).json({ error: 'Product not found' });

    const [reviews] = await db.query(`
      SELECT pr.id, pr.rating, pr.title, pr.body, pr.is_verified_purchase, pr.created_at,
        COALESCE(u.name, pr.customer_name) as reviewer_name
      FROM product_ratings pr
      LEFT JOIN users u ON pr.customer_id = u.id AND u.tenant_id = pr.tenant_id
      WHERE pr.tenant_id = ? AND pr.product_id = ?
      ORDER BY pr.created_at DESC
    `, [req.tenantId, products[0].id]);

    res.json(reviews);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
