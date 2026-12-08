const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const multer = require('multer');
const csv = require('csv-parse/sync');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

function parseCSV(buffer) {
  return csv.parse(buffer, { columns: true, skip_empty_lines: true, trim: true });
}

function slugify(str) {
  return (str || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

// POST /api/bulk-upload/categories
router.post('/categories', auth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'CSV file required' });
  try {
    const rows = parseCSV(req.file.buffer);
    const results = { inserted: 0, updated: 0, errors: [] };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNo = i + 2;
      const name = (row.name || '').trim();
      if (!name) { results.errors.push(`Row ${lineNo}: name is required`); continue; }

      const slug = row.slug ? row.slug.trim() : slugify(name);
      const parentName = (row.parent_name || '').trim();

      let parentId = null;
      let level = 0;
      if (parentName) {
        const [pRows] = await db.query('SELECT id, level FROM categories WHERE tenant_id = ? AND name = ? LIMIT 1', [req.tenantId, parentName]);
        if (!pRows[0]) { results.errors.push(`Row ${lineNo}: parent_name "${parentName}" not found`); continue; }
        parentId = pRows[0].id;
        level = pRows[0].level + 1;
      }

      const [existing] = await db.query('SELECT id FROM categories WHERE tenant_id = ? AND name = ?', [req.tenantId, name]);
      if (existing[0]) {
        await db.query('UPDATE categories SET parent_id=?, level=?, slug=? WHERE id=? AND tenant_id=?', [parentId, level, slug, existing[0].id, req.tenantId]);
        results.updated++;
      } else {
        await db.query('INSERT INTO categories (tenant_id, name, parent_id, level, slug) VALUES (?, ?, ?, ?, ?)', [req.tenantId, name, parentId, level, slug]);
        results.inserted++;
      }
    }

    res.json({ ...results, total: rows.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/bulk-upload/products
router.post('/products', auth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'CSV file required' });
  try {
    const rows = parseCSV(req.file.buffer);
    const results = {
      inserted: 0, updated: 0,
      variants_inserted: 0, variants_updated: 0,
      services_linked: 0, addons_linked: 0,
      errors: []
    };

    // Cache per-product service/addon links so we only replace once per product
    const processedServiceLinks = new Set();
    const processedAddonLinks = new Set();

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNo = i + 2;
      const name = (row.name || '').trim();
      if (!name) { results.errors.push(`Row ${lineNo}: name is required`); continue; }

      // Resolve brand
      let brandId = null;
      if (row.brand_name?.trim()) {
        const [bRows] = await db.query('SELECT id FROM brands WHERE tenant_id = ? AND brand_name = ? LIMIT 1', [req.tenantId, row.brand_name.trim()]);
        if (bRows[0]) brandId = bRows[0].id;
      }

      // Resolve category — store all ancestor IDs as comma-separated string
      let categoryId = '';
      if (row.category_name?.trim()) {
        const [cRows] = await db.query('SELECT id, parent_id FROM categories WHERE tenant_id = ? AND name = ? LIMIT 1', [req.tenantId, row.category_name.trim()]);
        if (cRows[0]) {
          const ids = [cRows[0].id];
          let pid = cRows[0].parent_id;
          while (pid) {
            const [p] = await db.query('SELECT id, parent_id FROM categories WHERE id = ? AND tenant_id = ?', [pid, req.tenantId]);
            if (!p[0]) break;
            ids.unshift(p[0].id);
            pid = p[0].parent_id;
          }
          categoryId = ids.join(',');
        }
      }

      const slug = row.slug?.trim() || slugify(name);
      const productCode = row.product_code?.trim() || '';
      const sellPrice = parseFloat(row.sell_price) || 0;
      const description = row.description?.trim() || '';

      let productId;
      const [existing] = await db.query('SELECT id FROM products WHERE tenant_id = ? AND product_code = ? AND product_code != ""', [req.tenantId, productCode]);
      const [existingByName] = await db.query('SELECT id FROM products WHERE tenant_id = ? AND name = ?', [req.tenantId, name]);

      if (existing[0]) {
        productId = existing[0].id;
        await db.query(
          'UPDATE products SET name=?, slug=?, category_id=?, brand_id=?, sell_price=?, description=? WHERE id=? AND tenant_id=?',
          [name, slug, categoryId, brandId, sellPrice, description, productId, req.tenantId]
        );
        results.updated++;
      } else if (existingByName[0]) {
        productId = existingByName[0].id;
        await db.query(
          'UPDATE products SET slug=?, category_id=?, brand_id=?, sell_price=?, description=?, product_code=? WHERE id=? AND tenant_id=?',
          [slug, categoryId, brandId, sellPrice, description, productCode, productId, req.tenantId]
        );
        results.updated++;
      } else {
        const [ins] = await db.query(
          'INSERT INTO products (tenant_id, product_code, name, slug, category_id, brand_id, sell_price, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [req.tenantId, productCode, name, slug, categoryId, brandId, sellPrice, description]
        );
        productId = ins.insertId;
        results.inserted++;
      }

      // Variant columns
      const sku = row.sku?.trim();
      const size = row.size?.trim() || '';
      const color = row.color?.trim() || '';
      const actualPrice = parseFloat(row.actual_price) || 0;
      const sellingPrice = parseFloat(row.selling_price) || sellPrice;
      const offerPrice = row.offer_price?.trim() ? parseFloat(row.offer_price) : null;

      if (sku) {
        const [vEx] = await db.query('SELECT id FROM product_variants WHERE tenant_id = ? AND sku = ?', [req.tenantId, sku]);
        if (vEx[0]) {
          await db.query(
            'UPDATE product_variants SET product_id=?, size=?, color=?, actual_price=?, selling_price=?, offer_price=? WHERE sku=? AND tenant_id=?',
            [productId, size, color, actualPrice, sellingPrice, offerPrice, sku, req.tenantId]
          );
          results.variants_updated++;
        } else {
          await db.query(
            'INSERT INTO product_variants (tenant_id, product_id, size, color, sku, actual_price, selling_price, offer_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [req.tenantId, productId, size, color, sku, actualPrice, sellingPrice, offerPrice]
          );
          results.variants_inserted++;
        }
      }

      // ── Services (pipe-separated offering names, e.g. "Machine Knocking|Hand Knocking") ──
      // Only process once per product (first row that mentions services)
      const serviceNamesRaw = (row.service_names || '').trim();
      if (serviceNamesRaw && !processedServiceLinks.has(productId)) {
        processedServiceLinks.add(productId);
        await db.query('DELETE FROM product_service_links WHERE product_id = ? AND tenant_id = ?', [productId, req.tenantId]);
        const svcNames = serviceNamesRaw.split('|').map(s => s.trim()).filter(Boolean);
        for (const svcName of svcNames) {
          const [sRows] = await db.query('SELECT id FROM service_offerings WHERE tenant_id = ? AND name = ? LIMIT 1', [req.tenantId, svcName]);
          if (sRows[0]) {
            await db.query('INSERT IGNORE INTO product_service_links (tenant_id, product_id, offering_id) VALUES (?, ?, ?)', [req.tenantId, productId, sRows[0].id]);
            results.services_linked++;
          } else {
            results.errors.push(`Row ${lineNo}: service "${svcName}" not found — skipped`);
          }
        }
      }

      // ── Addons (pipe-separated addon names, e.g. "Extra Grip|Bat Cover") ──
      const addonNamesRaw = (row.addon_names || '').trim();
      if (addonNamesRaw && !processedAddonLinks.has(productId)) {
        processedAddonLinks.add(productId);
        await db.query('DELETE FROM product_addon_links WHERE product_id = ? AND tenant_id = ?', [productId, req.tenantId]);
        const addonNames = addonNamesRaw.split('|').map(s => s.trim()).filter(Boolean);
        for (const addonName of addonNames) {
          const [aRows] = await db.query('SELECT id FROM addons WHERE tenant_id = ? AND name = ? LIMIT 1', [req.tenantId, addonName]);
          if (aRows[0]) {
            await db.query('INSERT IGNORE INTO product_addon_links (tenant_id, product_id, addon_id) VALUES (?, ?, ?)', [req.tenantId, productId, aRows[0].id]);
            results.addons_linked++;
          } else {
            results.errors.push(`Row ${lineNo}: addon "${addonName}" not found — skipped`);
          }
        }
      }
    }

    res.json({ ...results, total: rows.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/bulk-upload/inventory
router.post('/inventory', auth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'CSV file required' });
  try {
    const rows = parseCSV(req.file.buffer);
    const results = { updated: 0, errors: [] };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNo = i + 2;
      const sku = (row.sku || '').trim();
      const storeName = (row.store_name || '').trim();
      if (!sku || !storeName) { results.errors.push(`Row ${lineNo}: sku and store_name are required`); continue; }

      const qty = parseInt(row.quantity) || 0;

      const [vRows] = await db.query('SELECT id FROM product_variants WHERE tenant_id = ? AND sku = ?', [req.tenantId, sku]);
      if (!vRows[0]) { results.errors.push(`Row ${lineNo}: SKU "${sku}" not found`); continue; }

      const [sRows] = await db.query('SELECT id FROM stores WHERE tenant_id = ? AND name = ? LIMIT 1', [req.tenantId, storeName]);
      if (!sRows[0]) { results.errors.push(`Row ${lineNo}: store "${storeName}" not found`); continue; }

      await db.query(
        `INSERT INTO inventory (tenant_id, store_id, product_variation_id, quantity) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE quantity = ?`,
        [req.tenantId, sRows[0].id, vRows[0].id, qty, qty]
      );
      results.updated++;
    }

    res.json({ ...results, total: rows.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
