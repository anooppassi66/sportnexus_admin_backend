// Converts the single-store schema into the multi-tenant one.
// Safe to re-run: every step checks whether it has already been applied.
//
//   node scripts/migrate-multitenant.js
//
// Existing rows are assigned to the tenant named by DEFAULT_TENANT_SLUG (default "papas").
// The first super admin comes from SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD, or a random
// password is generated and printed once.
require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TENANT_TABLES = require('../src/config/tenantTables');

// Adds any of `columns` ({ name: definition }) that `table` does not have yet.
async function addColumns(db, dbName, table, columns) {
  for (const [col, def] of Object.entries(columns)) {
    const [exists] = await db.query(
      'SELECT 1 FROM information_schema.columns WHERE table_schema = ? AND table_name = ? AND column_name = ?',
      [dbName, table, col]
    );
    if (!exists.length) {
      await db.query(`ALTER TABLE \`${table}\` ADD COLUMN ${col} ${def}`);
      console.log(`${table}: added ${col}`);
    }
  }
}

async function main() {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  const dbName = process.env.DB_NAME;

  await db.query(`
    CREATE TABLE IF NOT EXISTS tenants (
      id INT NOT NULL AUTO_INCREMENT,
      name VARCHAR(255) NOT NULL,
      slug VARCHAR(30) NOT NULL,
      status ENUM('active','suspended') NOT NULL DEFAULT 'active',
      contact_email VARCHAR(255) DEFAULT NULL,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY slug (slug)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await db.query(`
    CREATE TABLE IF NOT EXISTS super_admins (
      id INT NOT NULL AUTO_INCREMENT,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      is_active TINYINT(1) DEFAULT 1,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Editable storefront pages (About, Privacy Policy, Terms), one row per tenant and page.
  await db.query(`
    CREATE TABLE IF NOT EXISTS tenant_pages (
      id INT NOT NULL AUTO_INCREMENT,
      tenant_id INT NOT NULL,
      page_key VARCHAR(50) NOT NULL,
      title VARCHAR(255) NOT NULL,
      subtitle TEXT,
      content LONGTEXT,
      updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY page_key (tenant_id, page_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const defaultSlug = process.env.DEFAULT_TENANT_SLUG || 'papas';
  await db.query(
    "INSERT IGNORE INTO tenants (name, slug, status) VALUES (?, ?, 'active')",
    [process.env.DEFAULT_TENANT_NAME || 'Papas Willow', defaultSlug]
  );
  const [[defaultTenant]] = await db.query('SELECT id FROM tenants WHERE slug = ?', [defaultSlug]);
  console.log(`Default tenant "${defaultSlug}" has id ${defaultTenant.id}`);
  // The storefront shows this as the store's support address.
  await db.query(
    'UPDATE tenants SET contact_email = ? WHERE id = ? AND contact_email IS NULL',
    [process.env.DEFAULT_TENANT_EMAIL || 'support@papaswillow.com.au', defaultTenant.id]
  );

  for (const table of TENANT_TABLES) {
    const [cols] = await db.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = ? AND table_name = ? AND column_name = 'tenant_id'",
      [dbName, table]
    );
    if (!cols.length) {
      // The default back-fills existing rows; dropping it afterwards makes any INSERT
      // that forgets tenant_id fail under strict mode instead of silently picking a tenant.
      await db.query(`ALTER TABLE \`${table}\` ADD COLUMN tenant_id INT NOT NULL DEFAULT ${defaultTenant.id}`);
      await db.query(`ALTER TABLE \`${table}\` ALTER COLUMN tenant_id DROP DEFAULT`);
      console.log(`${table}: added tenant_id`);
    }

    // Unique keys that are global today (slug, email, code...) become unique per tenant.
    const [idx] = await db.query(
      `SELECT index_name, column_name, sub_part, seq_in_index
         FROM information_schema.statistics
        WHERE table_schema = ? AND table_name = ? AND non_unique = 0 AND index_name <> 'PRIMARY'
        ORDER BY index_name, seq_in_index`,
      [dbName, table]
    );
    const uniques = {};
    for (const row of idx) {
      const name = row.INDEX_NAME || row.index_name;
      (uniques[name] = uniques[name] || []).push(row);
    }
    for (const [name, parts] of Object.entries(uniques)) {
      const first = parts[0].COLUMN_NAME || parts[0].column_name;
      if (first === 'tenant_id') continue;
      const cols = parts.map(p => {
        const col = p.COLUMN_NAME || p.column_name;
        const sub = p.SUB_PART || p.sub_part;
        return sub ? `\`${col}\`(${sub})` : `\`${col}\``;
      });
      await db.query(
        `ALTER TABLE \`${table}\` DROP INDEX \`${name}\`, ADD UNIQUE KEY \`${name}\` (tenant_id, ${cols.join(', ')})`
      );
      console.log(`${table}: unique key ${name} is now per tenant`);
    }

    const [leading] = await db.query(
      `SELECT 1 FROM information_schema.statistics
        WHERE table_schema = ? AND table_name = ? AND column_name = 'tenant_id' AND seq_in_index = 1`,
      [dbName, table]
    );
    if (!leading.length) {
      await db.query(`ALTER TABLE \`${table}\` ADD KEY idx_tenant (tenant_id)`);
      console.log(`${table}: added idx_tenant`);
    }
  }

  // Per-tenant integrations and branding, all edited in the tenant's admin Settings.
  // Secret values are encrypted, see src/config/secrets.js.
  await addColumns(db, dbName, 'settings', {
    stripe_publishable_key: 'VARCHAR(255) DEFAULT NULL',
    stripe_secret_key: 'TEXT DEFAULT NULL',
    stripe_currency: "VARCHAR(3) NOT NULL DEFAULT 'gbp'",
    easyship_api_key: 'TEXT DEFAULT NULL',
    easyship_webhook_secret: 'TEXT DEFAULT NULL',
    logo: 'VARCHAR(500) DEFAULT NULL',
    primary_color: 'VARCHAR(7) DEFAULT NULL',
    secondary_color: 'VARCHAR(7) DEFAULT NULL',
    primary_text_color: 'VARCHAR(7) DEFAULT NULL',
    secondary_text_color: 'VARCHAR(7) DEFAULT NULL',
    accent_color: 'VARCHAR(7) DEFAULT NULL',
  });

  // The storefront's category bar is built from each tenant's mega_menu rows: `link` is where
  // the label goes, `highlight` shows it in the store's highlight colour (e.g. "Sale").
  const [hadLink] = await db.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema = ? AND table_name = 'mega_menu' AND column_name = 'link'",
    [dbName]
  );
  await addColumns(db, dbName, 'mega_menu', {
    link: 'VARCHAR(500) DEFAULT NULL',
    highlight: 'TINYINT(1) NOT NULL DEFAULT 0',
  });
  // First run only: give the default tenant the bar its storefront had hard-coded, keeping
  // any dropdown it already built. Later runs leave the tenant's own edits alone.
  if (!hadLink.length) {
    const bar = [
      ['Bats', '/cricket/bats'], ['Shoes', '/cricket/shoes'], ['Batting Equipment', '/cricket/batting-equipment'],
      ['Wicket Keeping', '/cricket/wicket-keeping'], ['Helmets', '/cricket/helmets'], ['Protection', '/cricket/protection'],
      ['Equipment', '/cricket/equipment'], ['Clothing', '/cricket/clothing'], ['Sale', '/cricket/sale', 1],
      ['Cricket Blogs', '/blogs/cricket'],
    ];
    for (const [i, [title, link, highlight = 0]] of bar.entries()) {
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const [[row]] = await db.query('SELECT id FROM mega_menu WHERE tenant_id = ? AND (title = ? OR slug = ?) LIMIT 1', [defaultTenant.id, title, slug]);
      if (row) {
        await db.query('UPDATE mega_menu SET link = ?, highlight = ?, sort_order = ? WHERE id = ? AND tenant_id = ?', [link, highlight, i + 1, row.id, defaultTenant.id]);
      } else {
        await db.query(
          'INSERT INTO mega_menu (tenant_id, title, slug, link, highlight, data, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [defaultTenant.id, title, slug, link, highlight, JSON.stringify({ version: 2, items: [] }), i + 1]
        );
      }
    }
    console.log(`Set up the category bar for "${defaultSlug}"`);
  }

  // Gift cards are only usable once paid for. Existing cards default to paid.
  await addColumns(db, dbName, 'gift_cards', {
    payment_status: "ENUM('pending','paid') NOT NULL DEFAULT 'paid'",
    stripe_payment_intent: 'VARCHAR(255) DEFAULT NULL',
  });

  // The default tenant keeps the About/Privacy/Terms wording its storefront had hard-coded.
  const [[{ pages }]] = await db.query('SELECT COUNT(*) AS pages FROM tenant_pages WHERE tenant_id = ?', [defaultTenant.id]);
  if (pages === 0) {
    const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed', 'default-tenant-pages.json'), 'utf8'));
    for (const p of seed) {
      await db.query(
        'INSERT INTO tenant_pages (tenant_id, page_key, title, subtitle, content, updated_at) VALUES (?, ?, ?, ?, ?, COALESCE(?, NOW()))',
        [defaultTenant.id, p.page_key, p.title, p.subtitle, p.content, p.updated_at || null]
      );
    }
    console.log(`Seeded ${seed.length} pages for "${defaultSlug}"`);
  }

  // ...and its logo, copied from the storefront project when it sits alongside this one.
  const [settingRows] = await db.query('SELECT logo FROM settings WHERE tenant_id = ? LIMIT 1', [defaultTenant.id]);
  if (!settingRows.length) await db.query('INSERT INTO settings (tenant_id) VALUES (?)', [defaultTenant.id]);
  const logo = settingRows[0]?.logo;
  const storefrontLogo = path.join(__dirname, '..', '..', 'papas_design', 'public', 'assets', 'logo.png');
  if (!logo && fs.existsSync(storefrontLogo)) {
    const dir = path.join(__dirname, '..', 'src', 'uploads', String(defaultTenant.id), 'branding');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(storefrontLogo, path.join(dir, 'logo.png'));
    await db.query('UPDATE settings SET logo = ? WHERE tenant_id = ?', [`/uploads/${defaultTenant.id}/branding/logo.png`, defaultTenant.id]);
    console.log(`Set the logo for "${defaultSlug}"`);
  } else if (!logo) {
    console.log(`No logo set for "${defaultSlug}": upload it in the admin panel under Settings > Branding`);
  }

  const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM super_admins');
  if (n === 0) {
    const email = process.env.SUPER_ADMIN_EMAIL || 'superadmin@papas.com';
    const password = process.env.SUPER_ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
    await db.query(
      'INSERT INTO super_admins (name, email, password_hash) VALUES (?, ?, ?)',
      ['Super Admin', email, await bcrypt.hash(password, 10)]
    );
    console.log(`Created super admin ${email}${process.env.SUPER_ADMIN_PASSWORD ? '' : ` with password: ${password}`}`);
  }

  await db.end();
  console.log('Multi-tenant migration complete');
}

main().catch(err => { console.error(err); process.exit(1); });
