// QR Shop/Restaurant SaaS v3 - Express + SQLite
// Multi-shop, categories, parcel/dine-in, booking, tracking, payments, image hosting, optional Google login
const express = require('express'), cors = require('cors'), sqlite3 = require('sqlite3').verbose(), crypto = require('crypto');
const PORT = process.env.PORT || 3000, DB_PATH = process.env.DB_PATH || './restaurant.db';
const SIGNUP_CODE = process.env.SIGNUP_CODE || '', ORIGIN = process.env.FRONTEND_ORIGIN || '*', GOOGLE_ID = process.env.GOOGLE_CLIENT_ID || '';
const app = express();
app.set('trust proxy', 1);
app.use(cors({ origin: ORIGIN }));
app.use(express.json({ limit: '3mb' }));
const db = new sqlite3.Database(DB_PATH);
const run = (s, p = []) => new Promise((ok, no) => db.run(s, p, function (e) { e ? no(e) : ok(this); }));
const all = (s, p = []) => new Promise((ok, no) => db.all(s, p, (e, r) => (e ? no(e) : ok(r))));
const get = (s, p = []) => new Promise((ok, no) => db.get(s, p, (e, r) => (e ? no(e) : ok(r))));
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: 'Server error' }); });
const hits = new Map(); setInterval(() => hits.clear(), 3600000);
const limit = (max, ms) => (req, res, next) => {
  const k = req.ip + req.path, n = Date.now(), a = (hits.get(k) || []).filter((t) => n - t < ms);
  if (a.length >= max) return res.status(429).json({ error: 'Too many requests, try later' });
  a.push(n); hits.set(k, a); next();
};

// ---------- validators ----------
const str = (v, n) => String(v || '').slice(0, n);
const iref = (v) => (/^\/api\/img\/\d+$/.test(v || '') ? v : ''); // images are uploaded once, then referenced by URL
const url = (v) => (/^https:\/\/[^\s"'<>]+$/.test(v || '') ? String(v).slice(0, 300) : '');
const hex = (v) => (/^#[0-9a-fA-F]{6}$/.test(v || '') ? v : '#14532d');
const phoneOf = (v) => { const p = String(v || '').replace(/[\s-]/g, '').replace(/^\+?88/, ''); return /^01[3-9]\d{8}$/.test(p) ? p : ''; };
const hash = (pw) => { const s = crypto.randomBytes(16).toString('hex'); return s + ':' + crypto.scryptSync(pw, s, 32).toString('hex'); };
const verify = (pw, st) => { const [s, h] = st.split(':'), a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, s, 32); return a.length === b.length && crypto.timingSafeEqual(a, b); };

// ---------- settings (live-editable by the shop owner) ----------
const DEFM = [{ id: 'bkash', name: 'bKash', account: '', note: '' }, { id: 'nagad', name: 'Nagad', account: '', note: '' }, { id: 'rocket', name: 'Rocket', account: '', note: '' }, { id: 'upay', name: 'Upay', account: '', note: '' }, { id: 'bank', name: 'Bank / Card', account: '', note: '' }];
const DEF = {
  shop_type: 'restaurant', welcome: '', tagline: '', about: '', phone: '', whatsapp: '', address: '', hours: '', facebook: '', instagram: '', color: '#e8590c', logo: '', hero: '',
  pay: { cod: true, methods: DEFM },
  features: { search: true, reviews: true, banners: true, ads: true, video: true, pay: true, welcome: true, dinein: true, parcel: true, booking: true, tracking: true },
};
const settingsOf = (r) => {
  let s = {}; try { s = JSON.parse(r.settings || '{}'); } catch (e) {}
  return { ...DEF, ...s, pay: { cod: !s.pay || s.pay.cod !== false, methods: s.pay && Array.isArray(s.pay.methods) ? s.pay.methods : DEFM }, features: { ...DEF.features, ...s.features } };
};

// ---------- schema ----------
async function addCol(t, c, d) { if (!(await all(`PRAGMA table_info(${t})`)).some((x) => x.name === c)) await run(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`); }
const ensureCat = async (rid, name) => {
  if (!(await get('SELECT id FROM categories WHERE restaurant_id=? AND name=?', [rid, name])))
    await run('INSERT INTO categories(restaurant_id,name,position) VALUES(?,?,(SELECT COALESCE(MAX(position),0)+1 FROM categories WHERE restaurant_id=?))', [rid, name, rid]);
};
async function init() {
  for (const s of [
    `CREATE TABLE IF NOT EXISTS restaurants(id INTEGER PRIMARY KEY AUTOINCREMENT,slug TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password TEXT NOT NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS menu_items(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,name TEXT NOT NULL,price REAL NOT NULL,category TEXT NOT NULL,available INTEGER DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,table_no INTEGER NOT NULL,items TEXT NOT NULL,total REAL NOT NULL,note TEXT DEFAULT '',status TEXT DEFAULT 'pending',created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,restaurant_id INTEGER NOT NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,kind TEXT,title TEXT,body TEXT,image TEXT,link TEXT,pinned INTEGER DEFAULT 0,clicks INTEGER DEFAULT 0,expires_at TEXT,created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,name TEXT,rating INTEGER,comment TEXT,status TEXT DEFAULT 'visible',created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,name TEXT NOT NULL,position INTEGER DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS images(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,data TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,name TEXT,phone TEXT,guests INTEGER,date TEXT,time TEXT,note TEXT DEFAULT '',status TEXT DEFAULT 'pending',customer_id INTEGER DEFAULT 0,created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS customers(id INTEGER PRIMARY KEY AUTOINCREMENT,provider TEXT,ext_id TEXT,name TEXT,email TEXT)`,
    `CREATE TABLE IF NOT EXISTS csessions(token TEXT PRIMARY KEY,customer_id INTEGER NOT NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
  ]) await run(s);
  for (const [t, c, d] of [
    ['restaurants', 'settings', "TEXT DEFAULT '{}'"], ['menu_items', 'description', "TEXT DEFAULT ''"], ['menu_items', 'image', "TEXT DEFAULT ''"], ['menu_items', 'video', "TEXT DEFAULT ''"],
    ['menu_items', 'name_en', "TEXT DEFAULT ''"], ['menu_items', 'unit', "TEXT DEFAULT ''"],
    ['orders', 'payment', "TEXT DEFAULT 'cod'"], ['orders', 'trx', "TEXT DEFAULT ''"], ['orders', 'pay_status', "TEXT DEFAULT 'unpaid'"], ['orders', 'order_type', "TEXT DEFAULT 'dine-in'"],
    ['orders', 'cust_name', "TEXT DEFAULT ''"], ['orders', 'phone', "TEXT DEFAULT ''"], ['orders', 'district', "TEXT DEFAULT ''"], ['orders', 'upazila', "TEXT DEFAULT ''"],
    ['orders', 'village', "TEXT DEFAULT ''"], ['orders', 'road', "TEXT DEFAULT ''"], ['orders', 'house', "TEXT DEFAULT ''"], ['orders', 'when_at', "TEXT DEFAULT ''"], ['orders', 'customer_id', 'INTEGER DEFAULT 0'],
  ]) await addCol(t, c, d);
  if (!(await get('SELECT id FROM restaurants LIMIT 1'))) {
    const id = await createRestaurant('demo', 'ডেমো রেস্টুরেন্ট', 'demo123');
    await run('INSERT INTO posts(restaurant_id,kind,title,body,pinned) VALUES(?,?,?,?,0)', [id, 'banner', 'আজকের স্পেশাল', 'কাচ্চি বিরিয়ানি এখন সেরা স্বাদে']);
    await run('INSERT INTO posts(restaurant_id,kind,title,body,pinned) VALUES(?,?,?,?,1)', [id, 'offer', 'দুইটা বার্গারে ১টা কোক ফ্রি!', 'শুধু এই সপ্তাহে']);
    console.log('Seeded demo shop: demo / demo123 (change it!)');
  }
}
const SEED = [['কাচ্চি বিরিয়ানি', 'Kacchi Biryani', 280, 'বিরিয়ানি'], ['চিকেন বিরিয়ানি', 'Chicken Biryani', 220, 'বিরিয়ানি'], ['মোরগ পোলাও', 'Morog Polao', 180, 'বিরিয়ানি'], ['বিফ বার্গার', 'Beef Burger', 250, 'বার্গার'], ['চিকেন বার্গার', 'Chicken Burger', 200, 'বার্গার'], ['চিজ বার্গার', 'Cheese Burger', 180, 'বার্গার'], ['কোকাকোলা', 'Coca-Cola', 40, 'পানীয়'], ['বোরহানি', 'Borhani', 50, 'পানীয়'], ['ম্যাঙ্গো লাচ্ছি', 'Mango Lassi', 90, 'পানীয়'], ['পানি', 'Water', 20, 'পানীয়']];
async function createRestaurant(slug, name, password) {
  const r = await run('INSERT INTO restaurants(slug,name,password) VALUES(?,?,?)', [slug, name, hash(password)]);
  for (const [n, e, p, c] of SEED) { await ensureCat(r.lastID, c); await run('INSERT INTO menu_items(restaurant_id,name,name_en,price,category) VALUES(?,?,?,?,?)', [r.lastID, n, e, p, c]); }
  return r.lastID;
}
const getRest = (slug) => get('SELECT * FROM restaurants WHERE slug=?', [String(slug || '').toLowerCase()]);
const newSession = async (rid) => { const t = crypto.randomBytes(32).toString('hex'); await run('INSERT INTO sessions(token,restaurant_id) VALUES(?,?)', [t, rid]); return t; };
const auth = async (req, res, next) => {
  try {
    const t = (req.headers.authorization || '').replace('Bearer ', '');
    const s = t && await get("SELECT restaurant_id FROM sessions WHERE token=? AND created_at>datetime('now','-30 days')", [t]);
    if (!s) return res.status(401).json({ error: 'Please log in again' });
    req.rid = s.restaurant_id; next();
  } catch (e) { res.status(500).json({ error: 'Server error' }); }
};
const custId = async (req) => { const t = req.headers['x-customer']; const s = t && await get("SELECT customer_id FROM csessions WHERE token=? AND created_at>datetime('now','-90 days')", [t]); return s ? s.customer_id : 0; };

// ---------- account ----------
app.post('/api/signup', limit(5, 3600000), wrap(async (req, res) => {
  const { slug, name, password, code } = req.body;
  if (SIGNUP_CODE && code !== SIGNUP_CODE) return res.status(403).json({ error: 'Invalid signup code' });
  if (!/^[a-z0-9-]{3,30}$/.test(slug || '')) return res.status(400).json({ error: 'ID: 3-30 chars, a-z 0-9 and -' });
  if (!name || name.length > 60 || !password || password.length < 6) return res.status(400).json({ error: 'Name required, password min 6 chars' });
  if (await getRest(slug)) return res.status(409).json({ error: 'This ID is already taken' });
  const id = await createRestaurant(slug, name.trim(), password);
  res.json({ token: await newSession(id), restaurant: { slug, name: name.trim() } });
}));
app.post('/api/login', limit(15, 600000), wrap(async (req, res) => {
  const r = await getRest(req.body.slug);
  if (!r || !verify(String(req.body.password || ''), r.password)) return res.status(401).json({ error: 'Wrong ID or password' });
  res.json({ token: await newSession(r.id), restaurant: { slug: r.slug, name: r.name } });
}));

// ---------- optional customer login (Google). Works only if GOOGLE_CLIENT_ID is set on Render ----------
app.get('/api/config', (_, res) => res.json({ google: GOOGLE_ID }));
app.post('/api/auth/google', limit(20, 600000), wrap(async (req, res) => {
  if (!GOOGLE_ID) return res.status(400).json({ error: 'Google login is not configured' });
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(String(req.body.credential || ''))), d = await r.json();
  if (!r.ok || d.aud !== GOOGLE_ID) return res.status(401).json({ error: 'Invalid Google login' });
  let c = await get("SELECT * FROM customers WHERE provider='google' AND ext_id=?", [d.sub]);
  if (!c) { const x = await run('INSERT INTO customers(provider,ext_id,name,email) VALUES(?,?,?,?)', ['google', d.sub, str(d.name, 60), str(d.email, 80)]); c = { id: x.lastID, name: str(d.name, 60), email: str(d.email, 80) }; }
  const t = crypto.randomBytes(32).toString('hex'); await run('INSERT INTO csessions(token,customer_id) VALUES(?,?)', [t, c.id]);
  res.json({ token: t, name: c.name, email: c.email });
}));
app.get('/api/me/orders', wrap(async (req, res) => {
  const c = await custId(req), r = await getRest(req.query.r);
  if (!c || !r) return res.json([]);
  res.json(await all('SELECT id,status,total,order_type,created_at FROM orders WHERE customer_id=? AND restaurant_id=? ORDER BY id DESC LIMIT 20', [c, r.id]));
}));

// ---------- images (uploaded once, cached by the browser) ----------
app.post('/api/admin/upload', auth, limit(60, 600000), wrap(async (req, res) => {
  const d = req.body.data;
  if (typeof d !== 'string' || d.length > 1500000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d)) return res.status(400).json({ error: 'Invalid image' });
  const r = await run('INSERT INTO images(restaurant_id,data) VALUES(?,?)', [req.rid, d]);
  res.json({ url: '/api/img/' + r.lastID });
}));
app.get('/api/img/:id', wrap(async (req, res) => {
  const r = await get('SELECT data FROM images WHERE id=?', [req.params.id]);
  const m = r && r.data.match(/^data:(image\/\w+);base64,([\s\S]*)$/);
  if (!m) return res.status(404).end();
  res.set({ 'Content-Type': m[1], 'Cache-Control': 'public,max-age=31536000,immutable', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  res.send(Buffer.from(m[2], 'base64'));
}));

// ---------- public: shop, menu, posts, reviews ----------
const ACTIVE = "SELECT id,kind,title,body,image,link,pinned FROM posts WHERE restaurant_id=? AND (expires_at IS NULL OR expires_at>datetime('now')) ORDER BY pinned DESC,id DESC";
app.get('/api/menu', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  if (!r) return res.status(404).json({ error: 'Shop not found' });
  const items = await all('SELECT id,name,name_en,price,unit,category,description,image,video FROM menu_items WHERE restaurant_id=? AND available=1 ORDER BY id', [r.id]);
  const cats = (await all('SELECT name FROM categories WHERE restaurant_id=? ORDER BY position,id', [r.id])).map((c) => c.name);
  items.forEach((i) => { if (!cats.includes(i.category)) cats.push(i.category); });
  const list = await all("SELECT name,rating,comment,created_at FROM reviews WHERE restaurant_id=? AND status='visible' ORDER BY id DESC LIMIT 30", [r.id]);
  const st = await get("SELECT COUNT(*) n,AVG(rating) a FROM reviews WHERE restaurant_id=? AND status='visible'", [r.id]);
  res.json({ restaurant: r.name, settings: settingsOf(r), categories: cats.filter((c) => items.some((i) => i.category === c)), items, posts: await all(ACTIVE, [r.id]), reviews: { count: st.n, avg: st.a ? +st.a.toFixed(1) : 0, list } });
}));
app.post('/api/click/:id', limit(60, 60000), wrap(async (req, res) => { await run('UPDATE posts SET clicks=clicks+1 WHERE id=?', [req.params.id]); res.json({ ok: true }); }));
app.post('/api/review', limit(5, 600000), wrap(async (req, res) => {
  const r = await getRest(req.body.restaurant);
  if (!r) return res.status(404).json({ error: 'Shop not found' });
  if (!settingsOf(r).features.reviews) return res.status(403).json({ error: 'Reviews are turned off' });
  const rating = parseInt(req.body.rating, 10);
  if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Please select a rating' });
  await run('INSERT INTO reviews(restaurant_id,name,rating,comment) VALUES(?,?,?,?)', [r.id, str(req.body.name, 40).trim() || 'Customer', rating, str(req.body.comment, 300).trim()]);
  res.json({ ok: true });
}));

// ---------- public: order (dine-in needs only table; parcel needs contact + address) ----------
app.post('/api/order', limit(20, 600000), wrap(async (req, res) => {
  const b = req.body, r = await getRest(b.restaurant);
  if (!r) return res.status(404).json({ error: 'Shop not found' });
  const set = settingsOf(r), ot = b.type === 'parcel' ? 'parcel' : 'dine-in', t = parseInt(b.table, 10) || 0;
  let c = { cust_name: '', phone: '', district: '', upazila: '', village: '', road: '', house: '', when_at: '' };
  if (ot === 'dine-in') {
    if (!set.features.dinein) return res.status(400).json({ error: 'Dine-in is not available' });
    if (!(t >= 1 && t <= 9999)) return res.status(400).json({ error: 'Invalid table number' });
  } else {
    if (!set.features.parcel) return res.status(400).json({ error: 'Parcel is not available' });
    c = { cust_name: str(b.name, 60).trim(), phone: phoneOf(b.phone), district: str(b.district, 30), upazila: str(b.upazila, 40).trim(), village: str(b.village, 60).trim(), road: str(b.road, 60).trim(), house: str(b.house, 40).trim(), when_at: str(b.when_at, 25) };
    if (!c.cust_name || !c.phone || !c.district || !c.upazila || !(c.village || c.road || c.house)) return res.status(400).json({ error: 'Please fill name, mobile, district, upazila and address' });
  }
  const pm = b.payment === 'cod' ? 'cod' : String(b.payment || ''), method = pm === 'cod' ? null : set.pay.methods.find((m) => m.id === pm && m.account);
  if (pm === 'cod' ? !set.pay.cod : !(set.features.pay && method)) return res.status(400).json({ error: 'This payment method is not available' });
  if (method && !/^[A-Za-z0-9]{4,30}$/.test(b.trx || '')) return res.status(400).json({ error: 'Enter a valid Transaction ID' });
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 80) return res.status(400).json({ error: 'Cart is empty' });
  const lines = []; let total = 0;
  for (const it of b.items) { // prices always come from the DB
    const qty = parseInt(it.qty, 10), m = await get('SELECT * FROM menu_items WHERE id=? AND restaurant_id=? AND available=1', [it.id, r.id]);
    if (!m || !(qty >= 1 && qty <= 99)) return res.status(400).json({ error: 'An item is no longer available' });
    lines.push({ id: m.id, name: m.name, price: m.price, qty, unit: m.unit }); total += m.price * qty;
  }
  const o = await run('INSERT INTO orders(restaurant_id,table_no,items,total,note,payment,trx,order_type,cust_name,phone,district,upazila,village,road,house,when_at,customer_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [r.id, ot === 'dine-in' ? t : 0, JSON.stringify(lines), total, str(b.note, 200), method ? method.name : 'cod', method ? b.trx : '', ot, c.cust_name, c.phone, c.district, c.upazila, c.village, c.road, c.house, c.when_at, await custId(req)]);
  res.json({ id: o.lastID, total });
}));
app.get('/api/track/:id', limit(120, 600000), wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  const o = r && await get('SELECT id,status,order_type,total,items,created_at,when_at FROM orders WHERE id=? AND restaurant_id=?', [req.params.id, r.id]);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json({ ...o, items: JSON.parse(o.items) });
}));

// ---------- public: table booking (no login needed) ----------
app.post('/api/booking', limit(10, 3600000), wrap(async (req, res) => {
  const b = req.body, r = await getRest(b.restaurant);
  if (!r) return res.status(404).json({ error: 'Shop not found' });
  if (!settingsOf(r).features.booking) return res.status(403).json({ error: 'Booking is turned off' });
  const name = str(b.name, 60).trim(), phone = phoneOf(b.phone), guests = parseInt(b.guests, 10);
  if (!name || !phone || !(guests >= 1 && guests <= 200) || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || !/^\d{2}:\d{2}$/.test(b.time || '')) return res.status(400).json({ error: 'Please fill all fields correctly' });
  const x = await run('INSERT INTO bookings(restaurant_id,name,phone,guests,date,time,note,customer_id) VALUES(?,?,?,?,?,?,?,?)', [r.id, name, phone, guests, b.date, b.time, str(b.note, 200), await custId(req)]);
  res.json({ id: x.lastID });
}));

// ---------- admin: orders, stats, bookings ----------
app.get('/api/orders', auth, wrap(async (req, res) => {
  const rows = await all("SELECT * FROM orders WHERE restaurant_id=? ORDER BY (status IN ('done','cancelled')),id DESC LIMIT 200", [req.rid]);
  res.json(rows.map((o) => ({ ...o, items: JSON.parse(o.items) })));
}));
app.patch('/api/order/:id', auth, wrap(async (req, res) => {
  const b = req.body, sets = [], v = [];
  if (b.pay_status) { if (!['paid', 'unpaid'].includes(b.pay_status)) return res.status(400).json({ error: 'Invalid' }); sets.push('pay_status=?'); v.push(b.pay_status); }
  if (b.status || !b.pay_status) { const s = b.status || 'done'; if (!['pending', 'preparing', 'ready', 'done', 'cancelled'].includes(s)) return res.status(400).json({ error: 'Invalid' }); sets.push('status=?'); v.push(s); }
  const r = await run(`UPDATE orders SET ${sets.join(',')} WHERE id=? AND restaurant_id=?`, [...v, req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Order not found' });
}));
app.get('/api/admin/bookings', auth, wrap(async (req, res) => res.json(await all("SELECT * FROM bookings WHERE restaurant_id=? ORDER BY (status IN ('done','cancelled')),date,time LIMIT 200", [req.rid]))));
app.patch('/api/admin/booking/:id', auth, wrap(async (req, res) => {
  if (!['pending', 'confirmed', 'cancelled', 'done'].includes(req.body.status)) return res.status(400).json({ error: 'Invalid' });
  await run('UPDATE bookings SET status=? WHERE id=? AND restaurant_id=?', [req.body.status, req.params.id, req.rid]); res.json({ ok: true });
}));
app.get('/api/admin/stats', auth, wrap(async (req, res) => {
  const rows = await all("SELECT items,total,status,created_at FROM orders WHERE restaurant_id=? AND created_at>datetime('now','-7 days') AND status!='cancelled'", [req.rid]);
  const day = (d) => new Date(d.getTime() + 216e5).toISOString().slice(0, 10); // Bangladesh time (UTC+6)
  const today = day(new Date()), t = { n: 0, s: 0 }, w = { n: 0, s: 0 }, top = {};
  rows.forEach((o) => {
    w.n++; w.s += o.total;
    if (day(new Date(o.created_at.replace(' ', 'T') + 'Z')) === today) { t.n++; t.s += o.total; }
    JSON.parse(o.items).forEach((i) => { top[i.name] = (top[i.name] || 0) + i.qty; });
  });
  const p = await get("SELECT (SELECT COUNT(*) FROM orders WHERE restaurant_id=? AND status='pending') o,(SELECT COUNT(*) FROM bookings WHERE restaurant_id=? AND status='pending') b", [req.rid, req.rid]);
  res.json({ today: t, week: w, pending: p.o, pendingBookings: p.b, top: Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 5) });
}));

// ---------- admin: categories (unlimited add / rename / remove) ----------
app.get('/api/admin/categories', auth, wrap(async (req, res) => res.json(await all('SELECT c.id,c.name,(SELECT COUNT(*) FROM menu_items m WHERE m.restaurant_id=c.restaurant_id AND m.category=c.name) n FROM categories c WHERE c.restaurant_id=? ORDER BY c.position,c.id', [req.rid]))));
app.post('/api/admin/categories', auth, wrap(async (req, res) => {
  const n = str(req.body.name, 40).trim(); if (!n) return res.status(400).json({ error: 'Name required' });
  await ensureCat(req.rid, n); res.json({ ok: true });
}));
app.put('/api/admin/categories/:id', auth, wrap(async (req, res) => {
  const n = str(req.body.name, 40).trim(), c = await get('SELECT * FROM categories WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  if (!n || !c) return res.status(400).json({ error: 'Invalid' });
  await run('UPDATE menu_items SET category=? WHERE restaurant_id=? AND category=?', [n, req.rid, c.name]);
  await run('UPDATE categories SET name=? WHERE id=?', [n, c.id]); res.json({ ok: true });
}));
app.delete('/api/admin/categories/:id', auth, wrap(async (req, res) => {
  const c = await get('SELECT * FROM categories WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const n = await get('SELECT COUNT(*) n FROM menu_items WHERE restaurant_id=? AND category=?', [req.rid, c.name]);
  if (n.n) { await ensureCat(req.rid, 'Others'); await run("UPDATE menu_items SET category='Others' WHERE restaurant_id=? AND category=?", [req.rid, c.name]); } // items move to "Others"
  await run('DELETE FROM categories WHERE id=?', [c.id]); res.json({ ok: true });
}));

// ---------- admin: items (unlimited) ----------
app.get('/api/admin/menu', auth, wrap(async (req, res) => res.json(await all('SELECT * FROM menu_items WHERE restaurant_id=? ORDER BY category,id', [req.rid]))));
const cleanItem = (b) => {
  const name = str(b.name, 80).trim(), category = str(b.category, 40).trim(), price = Number(b.price);
  if (!name || !category || !(price >= 0 && price < 1e7)) return null;
  return { name, name_en: str(b.name_en, 80).trim(), category, price, unit: str(b.unit, 15).trim(), available: b.available === false || b.available === 0 ? 0 : 1, description: str(b.description, 200), image: iref(b.image), video: url(b.video) };
};
app.post('/api/admin/menu', auth, wrap(async (req, res) => {
  const i = cleanItem(req.body); if (!i) return res.status(400).json({ error: 'Name, category and a valid price are required' });
  await ensureCat(req.rid, i.category);
  const r = await run('INSERT INTO menu_items(restaurant_id,name,name_en,price,unit,category,available,description,image,video) VALUES(?,?,?,?,?,?,?,?,?,?)', [req.rid, i.name, i.name_en, i.price, i.unit, i.category, i.available, i.description, i.image, i.video]);
  res.json({ id: r.lastID });
}));
app.put('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const i = cleanItem(req.body); if (!i) return res.status(400).json({ error: 'Name, category and a valid price are required' });
  await ensureCat(req.rid, i.category);
  const r = await run('UPDATE menu_items SET name=?,name_en=?,price=?,unit=?,category=?,available=?,description=?,image=?,video=? WHERE id=? AND restaurant_id=?', [i.name, i.name_en, i.price, i.unit, i.category, i.available, i.description, i.image, i.video, req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Item not found' });
}));
app.delete('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const r = await run('DELETE FROM menu_items WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Item not found' });
}));

// ---------- admin: banners / offers / ads (pin: unlimited or N days) ----------
app.get('/api/admin/posts', auth, wrap(async (req, res) => res.json(await all("SELECT id,kind,title,body,image,link,pinned,clicks,expires_at,(expires_at IS NOT NULL AND expires_at<=datetime('now')) expired FROM posts WHERE restaurant_id=? ORDER BY id DESC", [req.rid]))));
app.post('/api/admin/posts', auth, wrap(async (req, res) => {
  const b = req.body, kind = ['banner', 'offer', 'ad'].includes(b.kind) ? b.kind : 'offer', title = str(b.title, 80).trim(), image = iref(b.image);
  if (!title && !image) return res.status(400).json({ error: 'Title or image required' });
  const days = Math.max(0, Math.min(365, parseInt(b.days, 10) || 0));
  const exp = days ? new Date(Date.now() + days * 864e5).toISOString().slice(0, 19).replace('T', ' ') : null; // null = unlimited
  const r = await run('INSERT INTO posts(restaurant_id,kind,title,body,image,link,pinned,expires_at) VALUES(?,?,?,?,?,?,?,?)', [req.rid, kind, title, str(b.body, 300), image, url(b.link), b.pinned ? 1 : 0, exp]);
  res.json({ id: r.lastID });
}));
app.delete('/api/admin/posts/:id', auth, wrap(async (req, res) => { await run('DELETE FROM posts WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]); res.json({ ok: true }); }));

// ---------- admin: reviews ----------
app.get('/api/admin/reviews', auth, wrap(async (req, res) => res.json(await all('SELECT * FROM reviews WHERE restaurant_id=? ORDER BY id DESC LIMIT 200', [req.rid]))));
app.patch('/api/admin/review/:id', auth, wrap(async (req, res) => { await run('UPDATE reviews SET status=? WHERE id=? AND restaurant_id=?', [req.body.status === 'hidden' ? 'hidden' : 'visible', req.params.id, req.rid]); res.json({ ok: true }); }));
app.delete('/api/admin/review/:id', auth, wrap(async (req, res) => { await run('DELETE FROM reviews WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]); res.json({ ok: true }); }));

// ---------- admin: settings (brand, shop type, payment methods, live feature switches) ----------
app.get('/api/admin/settings', auth, wrap(async (req, res) => { const r = await get('SELECT * FROM restaurants WHERE id=?', [req.rid]); res.json({ name: r.name, slug: r.slug, ...settingsOf(r) }); }));
app.put('/api/admin/settings', auth, wrap(async (req, res) => {
  const b = req.body, f = b.features || {}, p = b.pay || {};
  const methods = (Array.isArray(p.methods) ? p.methods : []).slice(0, 12).map((m, i) => ({ id: /^[a-z0-9_-]{2,20}$/.test(m.id || '') && m.id !== 'cod' ? m.id : 'm' + Date.now().toString(36) + i, name: str(m.name, 30).trim(), account: str(m.account, 80).trim(), note: str(m.note, 120).trim() })).filter((m) => m.name);
  const s = {
    shop_type: ['restaurant', 'grocery', 'vegetable', 'pharmacy', 'bakery', 'other'].includes(b.shop_type) ? b.shop_type : 'restaurant', welcome: str(b.welcome, 60), tagline: str(b.tagline, 100), about: str(b.about, 800),
    phone: str(b.phone, 20), whatsapp: str(b.whatsapp, 20).replace(/\D/g, ''), address: str(b.address, 150), hours: str(b.hours, 80), facebook: url(b.facebook), instagram: url(b.instagram),
    color: hex(b.color), logo: iref(b.logo), hero: iref(b.hero), pay: { cod: p.cod !== false, methods },
    features: Object.fromEntries(Object.keys(DEF.features).map((k) => [k, f[k] !== false])),
  };
  await run("UPDATE restaurants SET settings=?,name=COALESCE(NULLIF(?,''),name) WHERE id=?", [JSON.stringify(s), str(b.name, 60).trim(), req.rid]);
  res.json({ ok: true });
}));

app.get('/', (_, res) => res.send('QR Shop API v3 is running'));
app.use((e, req, res, next) => res.status(e.status || 500).json({ error: e.type === 'entity.too.large' ? 'Image too large' : 'Bad request' }));
init().then(() => app.listen(PORT, () => console.log('API on port ' + PORT))).catch((e) => { console.error(e); process.exit(1); });
