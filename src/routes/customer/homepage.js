const router = require('express').Router();
const db = require('../../config/db');

async function getCategoryDetails(tenantId, idStr) {
  if (!idStr) return [];
  const ids = String(idStr).split(',').map(s => parseInt(s.trim())).filter(Boolean);
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await db.query(
    `SELECT id, name, slug, image FROM categories WHERE tenant_id = ? AND id IN (${placeholders}) AND is_active = 1`,
    [tenantId, ...ids]
  );
  return ids.map(id => rows.find(r => r.id === id)).filter(Boolean);
}

router.get('/', async (req, res) => {
  try {
    const [sections] = await db.query('SELECT * FROM homepage_sections WHERE tenant_id = ?', [req.tenantId]);
    const sectionMap = {};
    for (const s of sections) sectionMap[s.section_key] = s;

    const [shopByDept, essentials, shoes, otherDepts] = await Promise.all([
      getCategoryDetails(req.tenantId, sectionMap['shop_by_department']?.category_ids),
      getCategoryDetails(req.tenantId, sectionMap['essentials']?.category_ids),
      getCategoryDetails(req.tenantId, sectionMap['shoes']?.category_ids),
      getCategoryDetails(req.tenantId, sectionMap['other_departments']?.category_ids),
    ]);

    let featuredBrand = null;
    const brandId = sectionMap['featured_brand']?.brand_id;
    if (brandId) {
      const [brands] = await db.query(
        'SELECT id, brand_name, brand_image FROM brands WHERE id = ? AND tenant_id = ? AND is_active = 1',
        [brandId, req.tenantId]
      );
      if (brands[0]) {
        const [products] = await db.query(
          `SELECT p.id, p.name, p.slug, p.images, p.sell_price
           FROM products p
           WHERE p.tenant_id = ? AND p.brand_id = ? AND p.is_active = 1
           ORDER BY p.created_at DESC LIMIT 4`,
          [req.tenantId, brandId]
        );
        featuredBrand = {
          id: brands[0].id,
          brand_name: brands[0].brand_name,
          brand_image: brands[0].brand_image,
          products: products.map(p => ({
            id: p.id,
            name: p.name,
            slug: p.slug,
            sell_price: p.sell_price,
            image: p.images ? p.images.split(',')[0].trim() : null,
          })),
        };
      }
    }

    res.json({
      shop_by_department: shopByDept,
      essentials,
      shoes,
      featured_brand: featuredBrand,
      other_departments: otherDepts,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
