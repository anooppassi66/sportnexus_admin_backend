const router = require('express').Router();
const db = require('../config/db');
const auth = require('../middleware/auth');

// Get P&L for a month/year
router.get('/', auth, async (req, res) => {
  try {
    const { month, year } = req.query;
    const [rows] = await db.query('SELECT * FROM profit_loss WHERE tenant_id = ? ORDER BY date DESC', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Generate P&L for a specific month (preview before saving)
router.get('/preview', auth, async (req, res) => {
  try {
    const { month, year } = req.query;
    if (!month || !year) return res.status(400).json({ error: 'Month and year required' });

    // Repairs = sum of pending_amount from product_service
    const [repairRows] = await db.query(
      'SELECT COALESCE(SUM(pending_amount), 0) as total FROM product_service WHERE tenant_id=? AND MONTH(date)=? AND YEAR(date)=?',
      [req.tenantId, month, year]
    );
    const repairs_amount = parseFloat(repairRows[0]?.total) || 0;

    // Online sales profit from product_sale
    const [saleRows] = await db.query(
      'SELECT COALESCE(SUM(profit_amount), 0) as total FROM product_sale WHERE tenant_id=? AND MONTH(date)=? AND YEAR(date)=?',
      [req.tenantId, month, year]
    );
    const online_sales_profit = parseFloat(saleRows[0]?.total) || 0;

    // Offline POS sales profit
    const [posRows] = await db.query(
      'SELECT COALESCE(SUM(profit_amount), 0) as total FROM pos_sales WHERE tenant_id=? AND MONTH(created_at)=? AND YEAR(created_at)=?',
      [req.tenantId, month, year]
    );
    const pos_sales_profit = parseFloat(posRows[0]?.total) || 0;
    const product_sales_profit_amount = online_sales_profit + pos_sales_profit;

    // Service profit from product_service
    const [svcRows] = await db.query(
      'SELECT COALESCE(SUM(profit_amount), 0) as total FROM product_service WHERE tenant_id=? AND MONTH(date)=? AND YEAR(date)=?',
      [req.tenantId, month, year]
    );
    const product_service_profit_amount = parseFloat(svcRows[0]?.total) || 0;

    res.json({ repairs_amount, product_sales_profit_amount, product_service_profit_amount });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Save P&L statement
router.post('/', auth, async (req, res) => {
  try {
    const { salary, rent, month, year } = req.body;
    if (!month || !year) return res.status(400).json({ error: 'Month and year required' });

    const date = `${year}-${String(month).padStart(2, '0')}-01`;

    // Auto-calculate from DB
    const [repairRows] = await db.query(
      'SELECT COALESCE(SUM(pending_amount), 0) as total FROM product_service WHERE tenant_id=? AND MONTH(date)=? AND YEAR(date)=?',
      [req.tenantId, month, year]
    );
    const repairs_amount = parseFloat(repairRows[0]?.total) || 0;

    const [saleRows] = await db.query(
      'SELECT COALESCE(SUM(profit_amount), 0) as total FROM product_sale WHERE tenant_id=? AND MONTH(date)=? AND YEAR(date)=?',
      [req.tenantId, month, year]
    );
    const [posSaleRows] = await db.query(
      'SELECT COALESCE(SUM(profit_amount), 0) as total FROM pos_sales WHERE tenant_id=? AND MONTH(created_at)=? AND YEAR(created_at)=?',
      [req.tenantId, month, year]
    );
    const product_sales_profit_amount = (parseFloat(saleRows[0]?.total) || 0) + (parseFloat(posSaleRows[0]?.total) || 0);

    const [svcRows] = await db.query(
      'SELECT COALESCE(SUM(profit_amount), 0) as total FROM product_service WHERE tenant_id=? AND MONTH(date)=? AND YEAR(date)=?',
      [req.tenantId, month, year]
    );
    const product_service_profit_amount = parseFloat(svcRows[0]?.total) || 0;

    const total_expense = parseFloat(salary || 0) + parseFloat(rent || 0) + repairs_amount;
    const total_profit_amount = product_sales_profit_amount + product_service_profit_amount;
    const total = total_profit_amount - total_expense;

    const [result] = await db.query(
      `INSERT INTO profit_loss (tenant_id, salary, rent, repairs_amount, total_expense,
        product_sales_profit_amount, product_service_profit_amount, total_profit_amount, total, date)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [req.tenantId, salary || 0, rent || 0, repairs_amount, total_expense,
        product_sales_profit_amount, product_service_profit_amount, total_profit_amount, total, date]
    );

    res.status(201).json({
      id: result.insertId,
      salary: salary || 0, rent: rent || 0, repairs_amount,
      total_expense, product_sales_profit_amount, product_service_profit_amount,
      total_profit_amount, total, date,
      message: 'P&L statement saved'
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
