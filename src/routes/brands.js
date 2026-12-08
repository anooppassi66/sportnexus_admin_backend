const router = require('express').Router();
const path = require('path');
const db = require('../config/db');
const auth = require('../middleware/auth');
const makeUploader = require('../middleware/upload');
const { fileUrl } = makeUploader;

const upload = makeUploader('brands');

router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM brands WHERE tenant_id = ? ORDER BY brand_name ASC', [req.tenantId]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM brands WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Brand not found' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/', auth, upload.single('brand_image'), async (req, res) => {
  try {
    const { brand_name, brand_description } = req.body;
    if (!brand_name) return res.status(400).json({ error: 'Brand name required' });
    const brand_image = req.file ? fileUrl(req.file) : null;
    const [result] = await db.query(
      'INSERT INTO brands (tenant_id, brand_name, brand_description, brand_image) VALUES (?, ?, ?, ?)',
      [req.tenantId, brand_name, brand_description, brand_image]
    );
    res.status(201).json({ id: result.insertId, message: 'Brand created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', auth, upload.single('brand_image'), async (req, res) => {
  try {
    const { brand_name, brand_description } = req.body;
    let query = 'UPDATE brands SET brand_name=?, brand_description=?';
    const params = [brand_name, brand_description];
    if (req.file) { query += ', brand_image=?'; params.push(fileUrl(req.file)); }
    query += ' WHERE id=? AND tenant_id=?';
    params.push(req.params.id, req.tenantId);
    await db.query(query, params);
    res.json({ message: 'Brand updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/:id/toggle', auth, async (req, res) => {
  try {
    await db.query('UPDATE brands SET is_active = NOT is_active WHERE id = ? AND tenant_id = ?', [req.params.id, req.tenantId]);
    res.json({ message: 'Status updated' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
