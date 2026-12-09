// QR Restaurant SaaS backend: Express + SQLite, multi-tenant (one DB, many restaurants)
const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || './restaurant.db';
const SIGNUP_CODE = process.env.SIGNUP_CODE || ''; // optional: restrict who can create restaurants
const ORIGIN = process.env.FRONTEND_ORIGIN || '*'; // e.g. https://yourname.github.io

const app = express();
app.use(cors({ origin: ORIGIN }));
app.use(express.json({ limit: '50kb' }));

const db = new sqlite3.Database(DB_PATH);
const run = (s, p = []) => new Promise((ok, no) => db.run(s, p, function (e) { e ? no(e) : ok(this); }));
const all = (s, p = []) => new Promise((ok, no) => db.all(s, p, (e, r) => (e ? no(e) : ok(r))));
const get = (s, p = []) => new Promise((ok, no) => db.get(s, p, (e, r) => (e ? no(e) : ok(r))));
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: 'Server error' }); });

// ---------- password + session helpers ----------
const hash = (pw) => { const s = crypto.randomBytes(16).toString('hex'); return s + ':' + crypto.scryptSync(pw, s, 32).toString('hex'); };
const verify = (pw, stored) => {
  const [s, h] = stored.split(':');
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, s, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// ---------- schema + seed ----------
async function init() {
  await run(`CREATE TABLE IF NOT EXISTS restaurants (
    id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    password TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  await run(`CREATE TABLE IF NOT EXISTS menu_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, restaurant_id INTEGER NOT NULL, name TEXT NOT NULL,
    price REAL NOT NULL, category TEXT NOT NULL, available INTEGER DEFAULT 1)`);
  await run(`CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, restaurant_id INTEGER NOT NULL, table_no INTEGER NOT NULL,
    items TEXT NOT NULL, total REAL NOT NULL, note TEXT DEFAULT '', status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  await run(`CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, restaurant_id INTEGER NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);

  if (!(await get('SELECT id FROM restaurants LIMIT 1'))) {
    const r = await createRestaurant('demo', 'ডেমো রেস্টুরেন্ট', 'demo123');
    console.log('Seeded demo restaurant -> slug: demo / password: demo123 (change it!)', r);
  }
}

const SEED = [
  ['কাচ্চি বিরিয়ানি', 280, 'বিরিয়ানি'], ['চিকেন বিরিয়ানি', 220, 'বিরিয়ানি'], ['মোরগ পোলাও', 180, 'বিরিয়ানি'],
  ['বিফ বার্গার', 250, 'বার্গার'], ['চিকেন বার্গার', 200, 'বার্গার'], ['চিজ বার্গার', 180, 'বার্গার'],
  ['কোকা-কোলা', 40, 'পানীয়'], ['বোরহানি', 50, 'পানীয়'], ['ম্যাঙ্গো লাচ্ছি', 90, 'পানীয়'], ['পানি', 20, 'পানীয়'],
];
async function createRestaurant(slug, name, password) {
  const r = await run('INSERT INTO restaurants(slug,name,password) VALUES(?,?,?)', [slug, name, hash(password)]);
  for (const [n, p, c] of SEED) await run('INSERT INTO menu_items(restaurant_id,name,price,category) VALUES(?,?,?,?)', [r.lastID, n, p, c]);
  return r.lastID;
}
const getRest = (slug) => get('SELECT * FROM restaurants WHERE slug=?', [String(slug || '').toLowerCase()]);
const newSession = async (rid) => {
  const token = crypto.randomBytes(32).toString('hex');
  await run('INSERT INTO sessions(token,restaurant_id) VALUES(?,?)', [token, rid]);
  return token;
};

// ---------- auth middleware (restaurant owner) ----------
const auth = async (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const s = token && await get("SELECT restaurant_id FROM sessions WHERE token=? AND created_at > datetime('now','-30 days')", [token]);
    if (!s) return res.status(401).json({ error: 'Please log in again' });
    req.rid = s.restaurant_id;
    next();
  } catch (e) { res.status(500).json({ error: 'Server error' }); }
};

// ---------- account ----------
app.post('/api/signup', wrap(async (req, res) => {
  const { slug, name, password, code } = req.body;
  if (SIGNUP_CODE && code !== SIGNUP_CODE) return res.status(403).json({ error: 'Invalid signup code' });
  if (!/^[a-z0-9-]{3,30}$/.test(slug || '')) return res.status(400).json({ error: 'ID: 3-30 chars, a-z 0-9 and -' });
  if (!name || name.length > 60 || !password || password.length < 6) return res.status(400).json({ error: 'Name required, password min 6 chars' });
  if (await getRest(slug)) return res.status(409).json({ error: 'This ID is already taken' });
  const id = await createRestaurant(slug, name.trim(), password);
  res.json({ token: await newSession(id), restaurant: { slug, name: name.trim() } });
}));

app.post('/api/login', wrap(async (req, res) => {
  const r = await getRest(req.body.slug);
  if (!r || !verify(String(req.body.password || ''), r.password)) return res.status(401).json({ error: 'Wrong ID or password' });
  res.json({ token: await newSession(r.id), restaurant: { slug: r.slug, name: r.name } });
}));

// ---------- public: menu + place order ----------
app.get('/api/menu', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const items = await all('SELECT id,name,price,category FROM menu_items WHERE restaurant_id=? AND available=1 ORDER BY category,id', [r.id]);
  res.json({ restaurant: r.name, items });
}));

app.post('/api/order', wrap(async (req, res) => {
  const { restaurant, table, items, note } = req.body;
  const r = await getRest(restaurant);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const t = parseInt(table, 10);
  if (!(t >= 1 && t <= 999)) return res.status(400).json({ error: 'Invalid table number' });
  if (!Array.isArray(items) || !items.length || items.length > 50) return res.status(400).json({ error: 'Cart is empty' });
  const lines = []; let total = 0;
  for (const it of items) { // prices come from the DB, never from the client
    const qty = parseInt(it.qty, 10);
    const m = await get('SELECT * FROM menu_items WHERE id=? AND restaurant_id=? AND available=1', [it.id, r.id]);
    if (!m || !(qty >= 1 && qty <= 50)) return res.status(400).json({ error: 'An item is no longer available' });
    lines.push({ id: m.id, name: m.name, price: m.price, qty });
    total += m.price * qty;
  }
  const o = await run('INSERT INTO orders(restaurant_id,table_no,items,total,note) VALUES(?,?,?,?,?)',
    [r.id, t, JSON.stringify(lines), total, String(note || '').slice(0, 200)]);
  res.json({ id: o.lastID, total });
}));

// ---------- admin: orders ----------
app.get('/api/orders', auth, wrap(async (req, res) => {
  const rows = await all('SELECT * FROM orders WHERE restaurant_id=? ORDER BY (status="done"), id DESC LIMIT 200', [req.rid]);
  res.json(rows.map((o) => ({ ...o, items: JSON.parse(o.items) })));
}));

app.patch('/api/order/:id', auth, wrap(async (req, res) => {
  const status = req.body.status || 'done';
  if (!['pending', 'done'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const r = await run('UPDATE orders SET status=? WHERE id=? AND restaurant_id=?', [status, req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Order not found' });
}));

// ---------- admin: menu management (add / edit / remove) ----------
app.get('/api/admin/menu', auth, wrap(async (req, res) => {
  res.json(await all('SELECT * FROM menu_items WHERE restaurant_id=? ORDER BY category,id', [req.rid]));
}));

const cleanItem = (b) => {
  const name = String(b.name || '').trim(), category = String(b.category || '').trim(), price = Number(b.price);
  if (!name || !category || name.length > 80 || category.length > 40 || !(price >= 0 && price < 1e6)) return null;
  return { name, category, price, available: b.available === false || b.available === 0 ? 0 : 1 };
};
app.post('/api/admin/menu', auth, wrap(async (req, res) => {
  const i = cleanItem(req.body);
  if (!i) return res.status(400).json({ error: 'Name, category and a valid price are required' });
  const r = await run('INSERT INTO menu_items(restaurant_id,name,price,category,available) VALUES(?,?,?,?,?)', [req.rid, i.name, i.price, i.category, i.available]);
  res.json({ id: r.lastID });
}));
app.put('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const i = cleanItem(req.body);
  if (!i) return res.status(400).json({ error: 'Name, category and a valid price are required' });
  const r = await run('UPDATE menu_items SET name=?,price=?,category=?,available=? WHERE id=? AND restaurant_id=?', [i.name, i.price, i.category, i.available, req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Item not found' });
}));
app.delete('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const r = await run('DELETE FROM menu_items WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Item not found' });
}));

app.get('/', (_, res) => res.send('QR Restaurant API is running'));

init().then(() => app.listen(PORT, () => console.log('API on port ' + PORT))).catch((e) => { console.error(e); process.exit(1); });
