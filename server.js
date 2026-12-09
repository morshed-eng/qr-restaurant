// QR Shop SaaS v3 (restaurants, grocery, vegetable shops...) - Express + SQLite (multi-restaurant, reviews, pinned posts/ads/banners, wallets, live feature toggles)
const express = require('express'), cors = require('cors'), sqlite3 = require('sqlite3').verbose(), crypto = require('crypto');
const PORT = process.env.PORT || 3000, DB_PATH = process.env.DB_PATH || './restaurant.db';
const SIGNUP_CODE = process.env.SIGNUP_CODE || '', ORIGIN = process.env.FRONTEND_ORIGIN || '*';
const app = express();
app.set('trust proxy', 1);
app.use(cors({ origin: ORIGIN }));
app.use(express.json({ limit: '2mb' }));
const db = new sqlite3.Database(DB_PATH);
const run = (s, p = []) => new Promise((ok, no) => db.run(s, p, function (e) { e ? no(e) : ok(this); }));
const all = (s, p = []) => new Promise((ok, no) => db.all(s, p, (e, r) => (e ? no(e) : ok(r))));
const get = (s, p = []) => new Promise((ok, no) => db.get(s, p, (e, r) => (e ? no(e) : ok(r))));
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: 'Server error' }); });

// simple in-memory rate limit (spam protection)
const hits = new Map();
setInterval(() => hits.clear(), 3600000);
const limit = (max, ms) => (req, res, next) => {
  const k = req.ip + req.path, n = Date.now(), a = (hits.get(k) || []).filter((t) => n - t < ms);
  if (a.length >= max) return res.status(429).json({ error: 'Too many requests, try later' });
  a.push(n); hits.set(k, a); next();
};

// ---------- validators ----------
const str = (v, n) => String(v || '').slice(0, n);
const img = (v, max = 350000) => (typeof v === 'string' && v.length < max && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : '');
const url = (v) => (/^https:\/\/[^\s"'<>]+$/.test(v || '') ? String(v).slice(0, 300) : '');
const hex = (v) => (/^#[0-9a-fA-F]{6}$/.test(v || '') ? v : '#e8590c');

// ---------- password helpers ----------
const hash = (pw) => { const s = crypto.randomBytes(16).toString('hex'); return s + ':' + crypto.scryptSync(pw, s, 32).toString('hex'); };
const verify = (pw, st) => { const [s, h] = st.split(':'), a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, s, 32); return a.length === b.length && crypto.timingSafeEqual(a, b); };

// ---------- restaurant settings (admin can change live) ----------
const DEF = {
  tagline: '', about: '', phone: '', whatsapp: '', address: '', hours: '', facebook: '', instagram: '', color: '#e8590c', logo: '', cover: '', shop: 'restaurant',
  pay: { cod: true, bkash: '', nagad: '', rocket: '', other: { label: '', info: '', link: '' } },
  features: { search: true, reviews: true, banners: true, ads: true, video: true, pay: true },
};
const settingsOf = (r) => {
  let s = {}; try { s = JSON.parse(r.settings || '{}'); } catch (e) {}
  return { ...DEF, ...s, pay: { ...DEF.pay, ...s.pay }, features: { ...DEF.features, ...s.features } };
};

// ---------- schema + seed ----------
async function addCol(t, c, d) { if (!(await all(`PRAGMA table_info(${t})`)).some((x) => x.name === c)) await run(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`); }
async function init() {
  for (const s of [
    `CREATE TABLE IF NOT EXISTS restaurants(id INTEGER PRIMARY KEY AUTOINCREMENT,slug TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password TEXT NOT NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS menu_items(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,name TEXT NOT NULL,price REAL NOT NULL,category TEXT NOT NULL,available INTEGER DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,table_no INTEGER NOT NULL,items TEXT NOT NULL,total REAL NOT NULL,note TEXT DEFAULT '',status TEXT DEFAULT 'pending',created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,restaurant_id INTEGER NOT NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,kind TEXT,title TEXT,body TEXT,image TEXT,link TEXT,pinned INTEGER DEFAULT 0,clicks INTEGER DEFAULT 0,expires_at TEXT,created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,name TEXT NOT NULL,sort INTEGER DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY AUTOINCREMENT,restaurant_id INTEGER NOT NULL,name TEXT,rating INTEGER,comment TEXT,status TEXT DEFAULT 'visible',created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
  ]) await run(s);
  await addCol('restaurants', 'settings', "TEXT DEFAULT '{}'");
  await addCol('menu_items', 'description', "TEXT DEFAULT ''");
  await addCol('menu_items', 'image', "TEXT DEFAULT ''");
  await addCol('menu_items', 'video', "TEXT DEFAULT ''");
  await addCol('menu_items', 'keywords', "TEXT DEFAULT ''");
  await addCol('menu_items', 'unit', "TEXT DEFAULT ''");
  await addCol('orders', 'cust_name', "TEXT DEFAULT ''");
  await addCol('orders', 'cust_phone', "TEXT DEFAULT ''");
  await addCol('orders', 'address', "TEXT DEFAULT ''");
  await addCol('orders', 'payment', "TEXT DEFAULT 'cod'");
  await addCol('orders', 'trx', "TEXT DEFAULT ''");
  await addCol('orders', 'pay_status', "TEXT DEFAULT 'unpaid'");
  await addCol('orders', 'order_type', "TEXT DEFAULT 'dine-in'");
  if (!(await get('SELECT id FROM restaurants LIMIT 1'))) {
    const id = await createRestaurant('demo', 'ডেমো রেস্টুরেন্ট', 'demo123');
    await run("INSERT INTO posts(restaurant_id,kind,title,body,pinned) VALUES(?,?,?,?,0)", [id, 'banner', 'আজকের স্পেশাল', 'কাচ্চি বিরিয়ানি এখন সেরা স্বাদে']);
    await run("INSERT INTO posts(restaurant_id,kind,title,body,pinned) VALUES(?,?,?,?,1)", [id, 'offer', 'দুইটা বার্গারে ১টা কোক ফ্রি!', 'শুধু এই সপ্তাহে']);
    console.log('Seeded demo restaurant: demo / demo123 (change it!)');
  }
}
const SEED = [['কাচ্চি বিরিয়ানি', 280, 'বিরিয়ানি'], ['চিকেন বিরিয়ানি', 220, 'বিরিয়ানি'], ['মোরগ পোলাও', 180, 'বিরিয়ানি'], ['বিফ বার্গার', 250, 'বার্গার'], ['চিকেন বার্গার', 200, 'বার্গার'], ['চিজ বার্গার', 180, 'বার্গার'], ['কোকা-কোলা', 40, 'পানীয়'], ['বোরহানি', 50, 'পানীয়'], ['ম্যাঙ্গো লাচ্ছি', 90, 'পানীয়'], ['পানি', 20, 'পানীয়']];
async function createRestaurant(slug, name, password) {
  const r = await run('INSERT INTO restaurants(slug,name,password) VALUES(?,?,?)', [slug, name, hash(password)]);
  const cats = [...new Set(SEED.map((x) => x[2]))];
  for (let i = 0; i < cats.length; i++) await run('INSERT INTO categories(restaurant_id,name,sort) VALUES(?,?,?)', [r.lastID, cats[i], i]);
  for (const [n, p, c] of SEED) await run('INSERT INTO menu_items(restaurant_id,name,price,category) VALUES(?,?,?,?)', [r.lastID, n, p, c]);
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

// ---------- public ----------
const ACTIVE = "SELECT id,kind,title,body,image,link,pinned FROM posts WHERE restaurant_id=? AND (expires_at IS NULL OR expires_at>datetime('now')) ORDER BY pinned DESC,id DESC";
app.get('/api/menu', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const items = await all('SELECT id,name,price,category,description,keywords,unit,video,length(image) iv FROM menu_items WHERE restaurant_id=? AND available=1 ORDER BY id', [r.id]);
  const cats = (await all('SELECT name FROM categories WHERE restaurant_id=? ORDER BY sort,id', [r.id])).map((c) => c.name);
  const posts = await all(ACTIVE, [r.id]);
  const list = await all("SELECT name,rating,comment,created_at FROM reviews WHERE restaurant_id=? AND status='visible' ORDER BY id DESC LIMIT 30", [r.id]);
  const st = await get("SELECT COUNT(*) n,AVG(rating) a FROM reviews WHERE restaurant_id=? AND status='visible'", [r.id]);
  res.json({ restaurant: r.name, settings: settingsOf(r), items, cats, posts, reviews: { count: st.n, avg: st.a ? +st.a.toFixed(1) : 0, list } });
}));
app.get('/api/img/item/:id', wrap(async (req, res) => { // item photo as a cacheable image (keeps menu JSON light)
  const m = await get('SELECT image FROM menu_items WHERE id=?', [req.params.id]);
  const mt = m && /^data:(image\/\w+);base64,(.+)$/.exec(m.image || '');
  if (!mt) return res.status(404).end();
  res.set({ 'Content-Type': mt[1], 'Cache-Control': 'public,max-age=31536000,immutable', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  res.send(Buffer.from(mt[2], 'base64'));
}));
app.post('/api/click/:id', limit(60, 60000), wrap(async (req, res) => { await run('UPDATE posts SET clicks=clicks+1 WHERE id=?', [req.params.id]); res.json({ ok: true }); }));

app.post('/api/review', limit(5, 600000), wrap(async (req, res) => {
  const r = await getRest(req.body.restaurant);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  if (!settingsOf(r).features.reviews) return res.status(403).json({ error: 'Reviews are turned off' });
  const rating = parseInt(req.body.rating, 10);
  if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Please select a rating' });
  await run('INSERT INTO reviews(restaurant_id,name,rating,comment) VALUES(?,?,?,?)', [r.id, str(req.body.name, 40).trim() || 'গ্রাহক', rating, str(req.body.comment, 300).trim()]);
  res.json({ ok: true });
}));

app.post('/api/order', limit(20, 600000), wrap(async (req, res) => {
  const { restaurant, table, items, note, payment, trx, type, name, phone, address } = req.body;
  const r = await getRest(restaurant);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const set = settingsOf(r), t = parseInt(table, 10) || 0, ot = ['takeaway', 'delivery'].includes(type) ? type : 'dine-in';
  const cp = String(phone || '').replace(/[^\d+]/g, '').slice(0, 16), ca = str(address, 200).trim();
  if (ot === 'delivery' && (cp.length < 6 || ca.length < 5)) return res.status(400).json({ error: 'Phone and address are required for delivery' });
  if (ot === 'dine-in' && !(t >= 1 && t <= 9999)) return res.status(400).json({ error: 'Invalid table number' });
  const pm = ['cod', 'bkash', 'nagad', 'rocket', 'other'].includes(payment) ? payment : 'cod';
  const okPay = pm === 'cod' ? set.pay.cod : set.features.pay && (pm === 'other' ? set.pay.other.label || set.pay.other.info || set.pay.other.link : set.pay[pm]);
  if (!okPay) return res.status(400).json({ error: 'This payment method is not available' });
  if (pm !== 'cod' && !/^[A-Za-z0-9-]{4,30}$/.test(trx || '')) return res.status(400).json({ error: 'Enter a valid Transaction ID' });
  if (!Array.isArray(items) || !items.length || items.length > 60) return res.status(400).json({ error: 'Cart is empty' });
  const lines = []; let total = 0;
  for (const it of items) { // prices always come from the DB
    const qty = parseInt(it.qty, 10);
    const m = await get('SELECT * FROM menu_items WHERE id=? AND restaurant_id=? AND available=1', [it.id, r.id]);
    if (!m || !(qty >= 1 && qty <= 50)) return res.status(400).json({ error: 'An item is no longer available' });
    lines.push({ id: m.id, name: m.name, price: m.price, qty }); total += m.price * qty;
  }
  const o = await run('INSERT INTO orders(restaurant_id,table_no,items,total,note,payment,trx,order_type,cust_name,cust_phone,address) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [r.id, t, JSON.stringify(lines), total, str(note, 200), pm, pm === 'cod' ? '' : trx, ot, str(name, 40), cp, ca]);
  res.json({ id: o.lastID, total });
}));

// ---------- admin: orders + stats ----------
app.get('/api/orders', auth, wrap(async (req, res) => {
  const rows = await all("SELECT * FROM orders WHERE restaurant_id=? ORDER BY (status='done'),id DESC LIMIT 200", [req.rid]);
  res.json(rows.map((o) => ({ ...o, items: JSON.parse(o.items) })));
}));
app.patch('/api/order/:id', auth, wrap(async (req, res) => {
  const b = req.body, sets = [], v = [];
  if (b.pay_status) { if (!['paid', 'unpaid'].includes(b.pay_status)) return res.status(400).json({ error: 'Invalid' }); sets.push('pay_status=?'); v.push(b.pay_status); }
  if (b.status || !b.pay_status) { const s = b.status || 'done'; if (!['pending', 'done'].includes(s)) return res.status(400).json({ error: 'Invalid' }); sets.push('status=?'); v.push(s); }
  const r = await run(`UPDATE orders SET ${sets.join(',')} WHERE id=? AND restaurant_id=?`, [...v, req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Order not found' });
}));
app.get('/api/admin/stats', auth, wrap(async (req, res) => {
  const rows = await all("SELECT items,total,status,created_at FROM orders WHERE restaurant_id=? AND created_at>datetime('now','-7 days')", [req.rid]);
  const day = (d) => new Date(d.getTime() + 216e5).toISOString().slice(0, 10); // Bangladesh time (UTC+6)
  const today = day(new Date()), t = { n: 0, s: 0 }, w = { n: 0, s: 0 }, top = {};
  rows.forEach((o) => {
    w.n++; w.s += o.total;
    if (day(new Date(o.created_at.replace(' ', 'T') + 'Z')) === today) { t.n++; t.s += o.total; }
    JSON.parse(o.items).forEach((i) => { top[i.name] = (top[i.name] || 0) + i.qty; });
  });
  res.json({ today: t, week: w, pending: rows.filter((o) => o.status === 'pending').length, top: Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 5) });
}));

// ---------- admin: menu (unlimited items) ----------
app.get('/api/admin/menu', auth, wrap(async (req, res) => res.json(await all('SELECT id,name,price,category,available,description,keywords,unit,video,length(image) iv FROM menu_items WHERE restaurant_id=? ORDER BY category,id', [req.rid]))));
const cleanItem = (b) => {
  const name = str(b.name, 80).trim(), category = str(b.category, 40).trim(), price = Number(b.price);
  if (!name || !category || !(price >= 0 && price < 1e6)) return null;
  return { name, category, price, available: b.available === false || b.available === 0 ? 0 : 1, description: str(b.description, 200), keywords: str(b.keywords, 150), unit: str(b.unit, 12), image: b.image === '__keep__' ? null : img(b.image, 400000), video: url(b.video) };
};
app.post('/api/admin/menu', auth, wrap(async (req, res) => {
  const i = cleanItem(req.body);
  if (!i) return res.status(400).json({ error: 'Name, category and a valid price are required' });
  const r = await run('INSERT INTO menu_items(restaurant_id,name,price,category,available,description,image,video,keywords,unit) VALUES(?,?,?,?,?,?,?,?,?,?)', [req.rid, i.name, i.price, i.category, i.available, i.description, i.image || '', i.video, i.keywords, i.unit]);
  if (!(await get('SELECT id FROM categories WHERE restaurant_id=? AND name=?', [req.rid, i.category]))) await run('INSERT INTO categories(restaurant_id,name,sort) VALUES(?,?,99)', [req.rid, i.category]);
  res.json({ id: r.lastID });
}));
app.put('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const i = cleanItem(req.body);
  if (!i) return res.status(400).json({ error: 'Name, category and a valid price are required' });
  const r = await run('UPDATE menu_items SET name=?,price=?,category=?,available=?,description=?,image=COALESCE(?,image),video=?,keywords=?,unit=? WHERE id=? AND restaurant_id=?', [i.name, i.price, i.category, i.available, i.description, i.image, i.video, i.keywords, i.unit, req.params.id, req.rid]);
  if (r.changes && !(await get('SELECT id FROM categories WHERE restaurant_id=? AND name=?', [req.rid, i.category]))) await run('INSERT INTO categories(restaurant_id,name,sort) VALUES(?,?,99)', [req.rid, i.category]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Item not found' });
}));
app.delete('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const r = await run('DELETE FROM menu_items WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Item not found' });
}));

// ---------- admin: categories (unlimited add / rename / remove / reorder) ----------
app.get('/api/admin/cats', auth, wrap(async (req, res) => {
  for (const x of await all('SELECT DISTINCT category c FROM menu_items WHERE restaurant_id=?', [req.rid]))
    if (!(await get('SELECT id FROM categories WHERE restaurant_id=? AND name=?', [req.rid, x.c]))) await run('INSERT INTO categories(restaurant_id,name,sort) VALUES(?,?,99)', [req.rid, x.c]);
  res.json(await all('SELECT c.id,c.name,c.sort,(SELECT COUNT(*) FROM menu_items m WHERE m.restaurant_id=c.restaurant_id AND m.category=c.name) n FROM categories c WHERE c.restaurant_id=? ORDER BY c.sort,c.id', [req.rid]));
}));
app.post('/api/admin/cats', auth, wrap(async (req, res) => {
  const n = str(req.body.name, 40).trim();
  if (!n) return res.status(400).json({ error: 'Name required' });
  if (await get('SELECT id FROM categories WHERE restaurant_id=? AND name=?', [req.rid, n])) return res.status(409).json({ error: 'Already exists' });
  const m = await get('SELECT COALESCE(MAX(sort),0)+1 s FROM categories WHERE restaurant_id=?', [req.rid]);
  res.json({ id: (await run('INSERT INTO categories(restaurant_id,name,sort) VALUES(?,?,?)', [req.rid, n, m.s])).lastID });
}));
app.put('/api/admin/cats/:id', auth, wrap(async (req, res) => { // rename and/or move
  const c = await get('SELECT * FROM categories WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const n = str(req.body.name, 40).trim() || c.name;
  if (n !== c.name) {
    if (await get('SELECT id FROM categories WHERE restaurant_id=? AND name=?', [req.rid, n])) return res.status(409).json({ error: 'Already exists' });
    await run('UPDATE menu_items SET category=? WHERE restaurant_id=? AND category=?', [n, req.rid, c.name]);
  }
  await run('UPDATE categories SET name=?,sort=? WHERE id=?', [n, Number.isFinite(+req.body.sort) ? +req.body.sort : c.sort, c.id]);
  res.json({ ok: true });
}));
app.delete('/api/admin/cats/:id', auth, wrap(async (req, res) => { // items inside move to "অন্যান্য"
  const c = await get('SELECT * FROM categories WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const o = 'অন্যান্য';
  if (c.name !== o && (await get('SELECT id FROM menu_items WHERE restaurant_id=? AND category=?', [req.rid, c.name]))) {
    await run('UPDATE menu_items SET category=? WHERE restaurant_id=? AND category=?', [o, req.rid, c.name]);
    if (!(await get('SELECT id FROM categories WHERE restaurant_id=? AND name=?', [req.rid, o]))) await run('INSERT INTO categories(restaurant_id,name,sort) VALUES(?,?,999)', [req.rid, o]);
  }
  await run('DELETE FROM categories WHERE id=?', [c.id]); res.json({ ok: true });
}));

// ---------- admin: banners / offers / ads (pin: unlimited or N days) ----------
app.get('/api/admin/posts', auth, wrap(async (req, res) => res.json(await all("SELECT id,kind,title,body,image,link,pinned,clicks,expires_at,(expires_at IS NOT NULL AND expires_at<=datetime('now')) expired FROM posts WHERE restaurant_id=? ORDER BY id DESC", [req.rid]))));
app.post('/api/admin/posts', auth, wrap(async (req, res) => {
  const b = req.body, kind = ['banner', 'offer', 'ad'].includes(b.kind) ? b.kind : 'offer', title = str(b.title, 80).trim(), image = img(b.image, 500000);
  if (!title && !image) return res.status(400).json({ error: 'Title or image required' });
  const days = Math.max(0, Math.min(365, parseInt(b.days, 10) || 0));
  const exp = days ? new Date(Date.now() + days * 864e5).toISOString().slice(0, 19).replace('T', ' ') : null; // null = unlimited
  const r = await run('INSERT INTO posts(restaurant_id,kind,title,body,image,link,pinned,expires_at) VALUES(?,?,?,?,?,?,?,?)', [req.rid, kind, title, str(b.body, 300), image, url(b.link), b.pinned ? 1 : 0, exp]);
  res.json({ id: r.lastID });
}));
app.delete('/api/admin/posts/:id', auth, wrap(async (req, res) => { await run('DELETE FROM posts WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]); res.json({ ok: true }); }));

// ---------- admin: reviews moderation ----------
app.get('/api/admin/reviews', auth, wrap(async (req, res) => res.json(await all('SELECT * FROM reviews WHERE restaurant_id=? ORDER BY id DESC LIMIT 200', [req.rid]))));
app.patch('/api/admin/review/:id', auth, wrap(async (req, res) => {
  await run('UPDATE reviews SET status=? WHERE id=? AND restaurant_id=?', [req.body.status === 'hidden' ? 'hidden' : 'visible', req.params.id, req.rid]); res.json({ ok: true });
}));
app.delete('/api/admin/review/:id', auth, wrap(async (req, res) => { await run('DELETE FROM reviews WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]); res.json({ ok: true }); }));

// ---------- admin: settings / branding / live feature switches ----------
app.get('/api/admin/settings', auth, wrap(async (req, res) => {
  const r = await get('SELECT * FROM restaurants WHERE id=?', [req.rid]);
  res.json({ name: r.name, slug: r.slug, ...settingsOf(r) });
}));
app.put('/api/admin/settings', auth, wrap(async (req, res) => {
  const b = req.body, f = b.features || {}, p = b.pay || {};
  const s = {
    tagline: str(b.tagline, 100), about: str(b.about, 600), phone: str(b.phone, 20), whatsapp: str(b.whatsapp, 20).replace(/\D/g, ''),
    address: str(b.address, 150), hours: str(b.hours, 80), facebook: url(b.facebook), instagram: url(b.instagram), color: hex(b.color), logo: img(b.logo, 120000), cover: img(b.cover, 350000), shop: ['restaurant', 'grocery', 'vegetable', 'pharmacy', 'bakery', 'other'].includes(b.shop) ? b.shop : 'restaurant',
    pay: { cod: p.cod !== false, bkash: str(p.bkash, 20), nagad: str(p.nagad, 20), rocket: str(p.rocket, 20), other: { label: str((p.other || {}).label, 30), info: str((p.other || {}).info, 200), link: url((p.other || {}).link) } },
    features: Object.fromEntries(Object.keys(DEF.features).map((k) => [k, f[k] !== false])),
  };
  await run("UPDATE restaurants SET settings=?,name=COALESCE(NULLIF(?,''),name) WHERE id=?", [JSON.stringify(s), str(b.name, 60).trim(), req.rid]);
  res.json({ ok: true });
}));

app.get('/', (_, res) => res.send('QR Restaurant API v3 is running'));
app.use((e, req, res, next) => res.status(e.status || 500).json({ error: e.type === 'entity.too.large' ? 'Image too large' : 'Bad request' }));
init().then(() => app.listen(PORT, () => console.log('API on port ' + PORT))).catch((e) => { console.error(e); process.exit(1); });
