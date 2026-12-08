const mysql = require('mysql2/promise');
require('dotenv').config();
const TENANT_TABLES = require('./tenantTables');

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  timezone: '+00:00',
});

// Safety net for tenant isolation: a query that touches a tenant table without
// mentioning tenant_id is rejected, so a forgotten filter fails loudly instead of
// returning or changing another tenant's rows.
const TENANT_TABLE_RE = new RegExp(`\\b(${TENANT_TABLES.join('|')})\\b`, 'i');

function assertScoped(sql) {
  const text = typeof sql === 'string' ? sql : sql.sql;
  if (TENANT_TABLE_RE.test(text) && !/\btenant_id\b/.test(text)) {
    throw new Error(`Query on a tenant table is missing tenant_id: ${text.replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  }
}

module.exports = {
  query(sql, params) {
    assertScoped(sql);
    return pool.query(sql, params);
  },
  async getConnection() {
    const conn = await pool.getConnection();
    return {
      query(sql, params) {
        assertScoped(sql);
        return conn.query(sql, params);
      },
      beginTransaction: () => conn.beginTransaction(),
      commit: () => conn.commit(),
      rollback: () => conn.rollback(),
      release: () => conn.release(),
    };
  },
  // Raw pool for deliberate cross-tenant work only (platform console, webhooks, tenant lookup).
  unscoped: pool,
};
