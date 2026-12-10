// QR Restaurant SaaS Pro v2.0: Express + SQLite
const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || './restaurant.db';
const SIGNUP_CODE = process.env.SIGNUP_CODE || '';
const ORIGIN = process.env.FRONTEND_ORIGIN || '*';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const FACEBOOK_APP_ID = process.env.FACEBOOK_APP_ID || '';

const app = express();
app.use(cors({ origin: ORIGIN }));
app.use(express.json({ limit: '100kb' }));

const db = new sqlite3.Database(DB_PATH);
const run = (s, p = []) => new Promise((ok, no) => db.run(s, p, function (e) { e ? no(e) : ok(this); }));
const all = (s, p = []) => new Promise((ok, no) => db.all(s, p, (e, r) => (e ? no(e) : ok(r))));
const get = (s, p = []) => new Promise((ok, no) => db.get(s, p, (e, r) => (e ? no(e) : ok(r))));
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: 'সার্ভারে সমস্যা হয়েছে' }); });

const hash = (pw) => {
  const s = crypto.randomBytes(16).toString('hex');
  return s + ':' + crypto.scryptSync(pw, s, 32).toString('hex');
};
const verify = (pw, stored) => {
  if (!stored || !stored.includes(':')) return false;
  const [s, h] = stored.split(':');
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, s, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

async function init() {
  await run(`CREATE TABLE IF NOT EXISTS restaurants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    email TEXT UNIQUE,
    oauth_provider TEXT DEFAULT 'local',
    oauth_id TEXT,
    address TEXT DEFAULT 'ঢাকা, বাংলাদেশ',
    phone TEXT DEFAULT '01700-000000',
    tagline TEXT DEFAULT 'টাটকা ও সুস্বাদু খাবারের বিশ্বস্ত ঠিকানা',
    password TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  await run(`CREATE TABLE IF NOT EXISTS menu_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    category TEXT NOT NULL,
    available INTEGER DEFAULT 1
  )`);

  await run(`CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    order_type TEXT DEFAULT 'dine-in',
    table_no INTEGER DEFAULT 0,
    customer_name TEXT DEFAULT '',
    customer_phone TEXT DEFAULT '',
    delivery_address TEXT DEFAULT '',
    booking_date TEXT DEFAULT '',
    booking_time TEXT DEFAULT '',
    guests INTEGER DEFAULT 1,
    session_key TEXT NOT NULL,
    items TEXT NOT NULL,
    total REAL NOT NULL,
    note TEXT DEFAULT '',
    status TEXT DEFAULT 'pending',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  await run(`CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    session_key TEXT NOT NULL,
    sender TEXT NOT NULL,
    customer_label TEXT DEFAULT 'কাস্টমার',
    text TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  await run(`CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    customer_name TEXT NOT NULL,
    rating INTEGER NOT NULL,
    comment TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  await run(`CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    restaurant_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  if (!(await get('SELECT id FROM restaurants LIMIT 1'))) {
    const r = await createRestaurant('demo', 'ডেমো রেস্টুরেন্ট', 'demo123', 'demo@restaurant.com', 'local', null, 'ধানমন্ডি, ঢাকা', '01711-000000');
    await run('INSERT INTO reviews(restaurant_id,customer_name,rating,comment) VALUES(?,?,?,?)',
      [r, 'তানভীর আহমেদ', 5, 'কাচ্চি বিরিয়ানি এবং সার্ভিস অসাধারণ ছিল!']);
    console.log('Seeded demo restaurant -> slug: demo / email: demo@restaurant.com / password: demo123');
  }
}

const SEED = [
  ['কাচ্চি বিরিয়ানি', 280, 'বিরিয়ানি'], ['চিকেন বিরিয়ানি', 220, 'বিরিয়ানি'], ['মোরগ পোলাও', 180, 'বিরিয়ানি'],
  ['বিফ বার্গার', 250, 'বার্গার'], ['চিকেন বার্গার', 200, 'বার্গার'], ['চিজ বার্গার', 180, 'বার্গার'],
  ['কোকা-কোলা', 40, 'পানীয়'], ['বোরহানি', 50, 'পানীয়'], ['ম্যাঙ্গো লাচ্ছি', 90, 'পানীয়'], ['পানি', 20, 'পানীয়'],
];

async function createRestaurant(slug, name, password, email = null, provider = 'local', oauthId = null, address = 'ঢাকা, বাংলাদেশ', phone = '01700-000000') {
  const r = await run(
    'INSERT INTO restaurants(slug,name,password,email,oauth_provider,oauth_id,address,phone) VALUES(?,?,?,?,?,?,?,?)',
    [slug, name, hash(password), email, provider, oauthId, address, phone]
  );
  for (const [n, p, c] of SEED) {
    await run('INSERT INTO menu_items(restaurant_id,name,price,category) VALUES(?,?,?,?)', [r.lastID, n, p, c]);
  }
  return r.lastID;
}

const getRest = (slug) => get('SELECT * FROM restaurants WHERE slug=?', [String(slug || '').toLowerCase()]);
const newSession = async (rid) => {
  const token = crypto.randomBytes(32).toString('hex');
  await run('INSERT INTO sessions(token,restaurant_id) VALUES(?,?)', [token, rid]);
  return token;
};

const auth = async (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const s = token && await get("SELECT restaurant_id FROM sessions WHERE token=? AND created_at > datetime('now','-30 days')", [token]);
    if (!s) return res.status(401).json({ error: 'দয়া করে আবার লগইন করুন' });
    req.rid = s.restaurant_id;
    req.token = token;
    next();
  } catch (e) {
    res.status(500).json({ error: 'সার্ভারে সমস্যা হয়েছে' });
  }
};

// ---------- OAuth config endpoint ----------
app.get('/api/auth/config', (_, res) => {
  res.json({ googleClientId: GOOGLE_CLIENT_ID, facebookAppId: FACEBOOK_APP_ID });
});

// ---------- Standard Signup / Login ----------
app.post('/api/signup', wrap(async (req, res) => {
  const { slug, name, email, password, address, phone, code } = req.body;
  if (SIGNUP_CODE && code !== SIGNUP_CODE) return res.status(403).json({ error: 'সাইনআপ কোড সঠিক নয়' });
  if (!/^[a-z0-9-]{3,30}$/.test(slug || '')) return res.status(400).json({ error: 'আইডি ৩-৩০ অক্ষরের (a-z, 0-9, -) হতে হবে' });
  if (!name || name.length > 80 || !password || password.length < 6) return res.status(400).json({ error: 'নাম এবং কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন' });
  if (await getRest(slug)) return res.status(409).json({ error: 'এই রেস্টুরেন্ট আইডিটি আগেই নেওয়া হয়েছে' });
  if (email && await get('SELECT id FROM restaurants WHERE email=?', [email.trim().toLowerCase()])) {
    return res.status(409).json({ error: 'এই ইমেইল দিয়ে আগেই অ্যাকাউন্ট খোলা হয়েছে' });
  }
  const cleanEmail = email ? email.trim().toLowerCase() : null;
  const id = await createRestaurant(slug, name.trim(), password, cleanEmail, 'local', null, (address || 'ঢাকা, বাংলাদেশ').trim(), (phone || '').trim());
  const r = await get('SELECT id,slug,name,email,address,phone,tagline FROM restaurants WHERE id=?', [id]);
  res.json({ token: await newSession(id), restaurant: r });
}));

app.post('/api/login', wrap(async (req, res) => {
  const identifier = String(req.body.slug || '').trim().toLowerCase();
  const r = await get('SELECT * FROM restaurants WHERE slug=? OR email=?', [identifier, identifier]);
  if (!r || !verify(String(req.body.password || ''), r.password)) {
    return res.status(401).json({ error: 'ভুল আইডি/ইমেইল বা পাসওয়ার্ড' });
  }
  res.json({
    token: await newSession(r.id),
    restaurant: { id: r.id, slug: r.slug, name: r.name, email: r.email, address: r.address, phone: r.phone, tagline: r.tagline }
  });
}));

// ---------- Social OAuth Login (Google / Facebook / etc.) ----------
app.post('/api/oauth-login', wrap(async (req, res) => {
  const { provider, email, name, oauthId, slug } = req.body;
  if (!['google', 'facebook', 'apple'].includes(provider)) return res.status(400).json({ error: 'অসমর্থিত লগইন মাধ্যম' });
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return res.status(400).json({ error: 'সঠিক ইমেইল প্রয়োজন' });

  let r = await get('SELECT * FROM restaurants WHERE email=?', [cleanEmail]);
  if (!r) {
    const baseSlug = (slug || cleanEmail.split('@')[0]).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'rest';
    let finalSlug = baseSlug;
    let counter = 1;
    while (await getRest(finalSlug)) {
      finalSlug = `${baseSlug}-${counter++}`;
    }
    const restName = (name || cleanEmail.split('@')[0]).trim() + ' রেস্টুরেন্ট';
    const randPass = crypto.randomBytes(16).toString('hex');
    const newId = await createRestaurant(finalSlug, restName, randPass, cleanEmail, provider, oauthId || cleanEmail);
    r = await get('SELECT * FROM restaurants WHERE id=?', [newId]);
  }
  res.json({
    token: await newSession(r.id),
    restaurant: { id: r.id, slug: r.slug, name: r.name, email: r.email, address: r.address, phone: r.phone, tagline: r.tagline }
  });
}));

app.post('/api/logout', auth, wrap(async (req, res) => {
  await run('DELETE FROM sessions WHERE token=?', [req.token]);
  res.json({ ok: true });
}));

// ---------- Admin Profile / Restaurant Settings (Multi-vendor) ----------
app.get('/api/admin/profile', auth, wrap(async (req, res) => {
  const r = await get('SELECT id,slug,name,email,address,phone,tagline FROM restaurants WHERE id=?', [req.rid]);
  res.json(r);
}));

app.put('/api/admin/profile', auth, wrap(async (req, res) => {
  const { name, address, phone, tagline, newPassword } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'রেস্টুরেন্টের নাম আবশ্যক' });
  await run(
    'UPDATE restaurants SET name=?, address=?, phone=?, tagline=? WHERE id=?',
    [name.trim().slice(0, 80), String(address || '').trim().slice(0, 150), String(phone || '').trim().slice(0, 40), String(tagline || '').trim().slice(0, 140), req.rid]
  );
  if (newPassword && String(newPassword).length >= 6) {
    await run('UPDATE restaurants SET password=? WHERE id=?', [hash(String(newPassword)), req.rid]);
  }
  const updated = await get('SELECT id,slug,name,email,address,phone,tagline FROM restaurants WHERE id=?', [req.rid]);
  res.json({ ok: true, restaurant: updated });
}));

// ---------- Public: Restaurant Info, Menu & Reviews ----------
app.get('/api/menu', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  if (!r) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });
  const items = await all('SELECT id,name,price,category FROM menu_items WHERE restaurant_id=? AND available=1 ORDER BY category,id', [r.id]);
  const reviews = await all('SELECT id,customer_name,rating,comment,created_at FROM reviews WHERE restaurant_id=? ORDER BY id DESC LIMIT 30', [r.id]);
  res.json({
    restaurant: { slug: r.slug, name: r.name, address: r.address, phone: r.phone, tagline: r.tagline },
    items,
    reviews
  });
}));

// ---------- Public: Place Order (Dine-in, Parcel, Table Booking + Pre-order) ----------
app.post('/api/order', wrap(async (req, res) => {
  const {
    restaurant, order_type = 'dine-in', table, customer_name = '', customer_phone = '',
    delivery_address = '', booking_date = '', booking_time = '', guests = 1,
    items = [], note = '', session_key
  } = req.body;

  const r = await getRest(restaurant);
  if (!r) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });
  if (!session_key || String(session_key).length < 8) return res.status(400).json({ error: 'সেশন কী সঠিক নয়' });

  let t = 0;
  if (order_type === 'dine-in') {
    t = parseInt(table, 10);
    if (!(t >= 1 && t <= 999)) return res.status(400).json({ error: 'সঠিক টেবিল নম্বর দিন' });
  } else if (order_type === 'parcel') {
    if (!String(customer_name).trim() || !String(customer_phone).trim()) {
      return res.status(400).json({ error: 'পার্সেলের জন্য নাম ও মোবাইল নম্বর দিন' });
    }
  } else if (order_type === 'booking') {
    if (!String(customer_name).trim() || !String(customer_phone).trim() || !String(booking_date).trim() || !String(booking_time).trim()) {
      return res.status(400).json({ error: 'টেবিল বুকিংয়ের জন্য নাম, ফোন, তারিখ ও সময় দিন' });
    }
  } else {
    return res.status(400).json({ error: 'ভুল অর্ডার টাইপ' });
  }

  if (order_type !== 'booking' && (!Array.isArray(items) || !items.length)) {
    return res.status(400).json({ error: 'অন্তত একটি খাবার নির্বাচন করুন' });
  }
  if (items.length > 50) return res.status(400).json({ error: 'একসাথে সর্বোচ্চ ৫০টি আইটেম অর্ডার করা যাবে' });

  const lines = [];
  let total = 0;
  for (const it of items) {
    const qty = parseInt(it.qty, 10);
    const m = await get('SELECT * FROM menu_items WHERE id=? AND restaurant_id=? AND available=1', [it.id, r.id]);
    if (!m || !(qty >= 1 && qty <= 50)) return res.status(400).json({ error: 'নির্বাচিত কোনো একটি খাবার বর্তমানে পাওয়া যাচ্ছে না' });
    lines.push({ id: m.id, name: m.name, price: m.price, qty });
    total += m.price * qty;
  }

  const o = await run(
    `INSERT INTO orders(restaurant_id,order_type,table_no,customer_name,customer_phone,delivery_address,booking_date,booking_time,guests,session_key,items,total,note)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      r.id, order_type, t,
      String(customer_name).trim().slice(0, 60),
      String(customer_phone).trim().slice(0, 30),
      String(delivery_address).trim().slice(0, 200),
      String(booking_date).trim().slice(0, 30),
      String(booking_time).trim().slice(0, 30),
      Math.max(1, parseInt(guests, 10) || 1),
      String(session_key).slice(0, 80),
      JSON.stringify(lines),
      total,
      String(note || '').slice(0, 250)
    ]
  );
  res.json({ id: o.lastID, total });
}));

// ---------- Customer Privacy-Protected "My Orders" ----------
// Only returns orders matching the customer's private session_key (no other table/customer info exposed)
app.get('/api/my-orders', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  const sk = String(req.query.sk || '');
  if (!r || sk.length < 8) return res.json([]);
  const rows = await all(
    `SELECT id, order_type, table_no, customer_name, booking_date, booking_time, guests, items, total, note, status, updated_at, created_at
     FROM orders WHERE restaurant_id=? AND session_key=? ORDER BY id DESC LIMIT 30`,
    [r.id, sk]
  );
  res.json(rows.map((o) => ({ ...o, items: JSON.parse(o.items) })));
}));

// ---------- Customer & Admin Messaging ----------
app.get('/api/messages', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  const sk = String(req.query.sk || '');
  if (!r || sk.length < 8) return res.json([]);
  const msgs = await all(
    'SELECT id, sender, customer_label, text, created_at FROM messages WHERE restaurant_id=? AND session_key=? ORDER BY id ASC LIMIT 100',
    [r.id, sk]
  );
  res.json(msgs);
}));

app.post('/api/messages', wrap(async (req, res) => {
  const { restaurant, session_key, label, text } = req.body;
  const r = await getRest(restaurant);
  if (!r || !session_key || String(session_key).length < 8 || !String(text || '').trim()) {
    return res.status(400).json({ error: 'মেসেজ পাঠানো যায়নি' });
  }
  await run(
    'INSERT INTO messages(restaurant_id,session_key,sender,customer_label,text) VALUES(?,?,?,?,?)',
    [r.id, String(session_key).slice(0, 80), 'customer', String(label || 'কাস্টমার').slice(0, 50), String(text).trim().slice(0, 400)]
  );
  res.json({ ok: true });
}));

// ---------- Reviews (Auto-refresh every 10s on client) ----------
app.get('/api/reviews', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  if (!r) return res.json([]);
  res.json(await all('SELECT id,customer_name,rating,comment,created_at FROM reviews WHERE restaurant_id=? ORDER BY id DESC LIMIT 30', [r.id]));
}));

app.post('/api/reviews', wrap(async (req, res) => {
  const { restaurant, customer_name, rating, comment } = req.body;
  const r = await getRest(restaurant);
  const rt = parseInt(rating, 10);
  if (!r || !String(customer_name || '').trim() || !(rt >= 1 && rt <= 5) || !String(comment || '').trim()) {
    return res.status(400).json({ error: 'নাম, রেটিং (১-৫) এবং মন্তব্য দিন' });
  }
  await run(
    'INSERT INTO reviews(restaurant_id,customer_name,rating,comment) VALUES(?,?,?,?)',
    [r.id, String(customer_name).trim().slice(0, 50), rt, String(comment).trim().slice(0, 300)]
  );
  res.json({ ok: true });
}));

// ---------- Admin: Orders, Messages & Menu ----------
app.get('/api/orders', auth, wrap(async (req, res) => {
  const rows = await all('SELECT * FROM orders WHERE restaurant_id=? ORDER BY (status="done" OR status="cancelled"), id DESC LIMIT 200', [req.rid]);
  res.json(rows.map((o) => ({ ...o, items: JSON.parse(o.items) })));
}));

app.patch('/api/order/:id', auth, wrap(async (req, res) => {
  const status = req.body.status || 'done';
  if (!['pending', 'preparing', 'ready', 'done', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'ভুল স্ট্যাটাস' });
  }
  const r = await run('UPDATE orders SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?', [status, req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি' });
}));

app.get('/api/admin/messages', auth, wrap(async (req, res) => {
  const msgs = await all('SELECT * FROM messages WHERE restaurant_id=? ORDER BY id DESC LIMIT 200', [req.rid]);
  res.json(msgs);
}));

app.post('/api/admin/messages/reply', auth, wrap(async (req, res) => {
  const { session_key, text } = req.body;
  if (!session_key || !String(text || '').trim()) return res.status(400).json({ error: 'উত্তর লিখুন' });
  await run(
    'INSERT INTO messages(restaurant_id,session_key,sender,customer_label,text) VALUES(?,?,?,?,?)',
    [req.rid, String(session_key), 'admin', 'রেস্টুরেন্ট', String(text).trim().slice(0, 400)]
  );
  res.json({ ok: true });
}));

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
  if (!i) return res.status(400).json({ error: 'নাম, ক্যাটাগরি এবং সঠিক দাম দিন' });
  const r = await run('INSERT INTO menu_items(restaurant_id,name,price,category,available) VALUES(?,?,?,?,?)', [req.rid, i.name, i.price, i.category, i.available]);
  res.json({ id: r.lastID });
}));

app.put('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const i = cleanItem(req.body);
  if (!i) return res.status(400).json({ error: 'নাম, ক্যাটাগরি এবং সঠিক দাম দিন' });
  const r = await run('UPDATE menu_items SET name=?,price=?,category=?,available=? WHERE id=? AND restaurant_id=?', [i.name, i.price, i.category, i.available, req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'আইটেম পাওয়া যায়নি' });
}));

app.delete('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const r = await run('DELETE FROM menu_items WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'আইটেম পাওয়া যায়নি' });
}));

app.get('/', (_, res) => res.send('QR Restaurant Pro v2.0 API is running'));

init().then(() => app.listen(PORT, () => console.log('API running on port ' + PORT))).catch((e) => { console.error(e); process.exit(1); });
```[cite: 12]

আপনি কি `index.html` এবং `admin.html`-এর কোডও আলাদাভাবে দেখতে বা কপি করতে চান?
