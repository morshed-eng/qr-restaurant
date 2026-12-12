// QR Restaurant SaaS Ultra v8.0 - Express + SQLite
const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || './restaurant.db';
const SIGNUP_CODE = process.env.SIGNUP_CODE || '';
const ORIGIN = process.env.FRONTEND_ORIGIN || '*';
const OTP_WEBHOOK_URL = (process.env.OTP_WEBHOOK_URL || '').trim();
const OTP_WEBHOOK_TOKEN = (process.env.OTP_WEBHOOK_TOKEN || '').trim();

const app = express();
app.use(cors({ origin: ORIGIN }));
app.use(express.json({ limit: '50mb' }));

const db = new sqlite3.Database(DB_PATH);
const run = (s, p = []) => new Promise((ok, no) => db.run(s, p, function (e) { e ? no(e) : ok(this); }));
const all = (s, p = []) => new Promise((ok, no) => db.all(s, p, (e, r) => (e ? no(e) : ok(r))));
const get = (s, p = []) => new Promise((ok, no) => db.get(s, p, (e, r) => (e ? no(e) : ok(r))));
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error(e);
  res.status(500).json({ error: 'সার্ভারে সমস্যা হয়েছে' });
});

const hash = (pw) => {
  const s = crypto.randomBytes(16).toString('hex');
  return s + ':' + crypto.scryptSync(pw, s, 32).toString('hex');
};

const verify = (pw, stored) => {
  if (!stored || !stored.includes(':')) return false;
  const [s, h] = stored.split(':');
  const a = Buffer.from(h, 'hex');
  const b = crypto.scryptSync(pw, s, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const safeUrl = (u) => {
  const s = String(u || '').trim();
  if (!s) return '';
  if (/^(https?:\/\/|mailto:|data:image\/(png|jpeg|jpg|webp|gif);base64,|data:video\/(mp4|webm|quicktime);base64,)/i.test(s)) {
    return s;
  }
  return '';
};

const otpStore = new Map();

const DEFAULT_HELP = {
  enabled: true,
  title: 'রেস্টুরেন্ট মালিক ও ব্যবহার নির্দেশিকা',
  text: '১. অ্যাডমিন প্যানেলে লগইন করে মেনু ও ক্যাটাগরি সাজান।\n২. QR সেকশনে শুরুর টেবিল (x) ও শেষ টেবিল (xxx) লিখে QR জেনারেট ও প্রিন্ট করুন।\n৩. পার্সেল অর্ডারে ডেলিভারি টাইম সেট করুন।',
  media_url: '',
  media_type: 'image'
};

const DEFAULT_SETTINGS = {
  theme: 'dark',
  language: 'bn',
  currency: '৳',
  delivery_charge: 0,
  accept_orders: true,
  menu_img_size: '1 / 1',
  banner_size: 'medium',
  qr_size: 240,
  whatsapp_phone: '8801700000000',
  whatsapp_name: 'রেস্টুরেন্ট সাপোর্ট',
  google_url: 'https://accounts.google.com',
  facebook_url: 'https://www.facebook.com',
  gmail_url: 'https://mail.google.com',
  ad_active: true,
  ad_title: 'স্পেশাল অফার! আজকের খাবারে দারুণ ডিল',
  ad_badge: 'HOT DEAL',
  ad_media: '',
  ad_link: '',
  help_guide: DEFAULT_HELP
};

function parseHelp(rawHelp) {
  if (!rawHelp || typeof rawHelp !== 'object') return { ...DEFAULT_HELP };
  return {
    enabled: rawHelp.enabled !== false,
    title: String(rawHelp.title !== undefined ? rawHelp.title : DEFAULT_HELP.title).trim().slice(0, 120),
    text: String(rawHelp.text !== undefined ? rawHelp.text : DEFAULT_HELP.text).trim().slice(0, 3000),
    media_url: safeUrl(rawHelp.media_url) || '',
    media_type: rawHelp.media_type === 'video' ? 'video' : 'image'
  };
}

function parseSettings(raw) {
  let obj = {};
  try { obj = JSON.parse(raw || '{}'); } catch (e) { obj = {}; }
  const charge = obj.delivery_charge !== undefined ? Number(obj.delivery_charge) : Number(obj.service_charge || 0);
  const qrSize = Math.min(420, Math.max(140, parseInt(obj.qr_size, 10) || 240));
  const allowedRatio = ['1 / 1', '4 / 3', '16 / 10', '3 / 4'];
  const allowedBanner = ['compact', 'medium', 'large'];
  return {
    ...DEFAULT_SETTINGS,
    ...obj,
    theme: obj.theme === 'light' ? 'light' : 'dark',
    language: String(obj.language || 'bn').slice(0, 16),
    delivery_charge: Number.isFinite(charge) && charge >= 0 ? charge : 0,
    qr_size: qrSize,
    menu_img_size: allowedRatio.includes(obj.menu_img_size) ? obj.menu_img_size : '1 / 1',
    banner_size: allowedBanner.includes(obj.banner_size) ? obj.banner_size : 'medium',
    whatsapp_phone: String(obj.whatsapp_phone || DEFAULT_SETTINGS.whatsapp_phone).replace(/[^\d+]/g, '').slice(0, 25),
    whatsapp_name: String(obj.whatsapp_name || DEFAULT_SETTINGS.whatsapp_name).trim().slice(0, 80),
    google_url: safeUrl(obj.google_url) || DEFAULT_SETTINGS.google_url,
    facebook_url: safeUrl(obj.facebook_url) || DEFAULT_SETTINGS.facebook_url,
    gmail_url: safeUrl(obj.gmail_url) || DEFAULT_SETTINGS.gmail_url,
    ad_media: safeUrl(obj.ad_media) || '',
    ad_link: safeUrl(obj.ad_link) || '',
    help_guide: parseHelp(obj.help_guide)
  };
}

async function ensureColumn(table, col, defSql) {
  const cols = await all(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === col)) {
    await run(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql}`);
  }
}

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
    tagline TEXT DEFAULT 'প্রিমিয়াম স্বাদ ও দ্রুত সার্ভিস',
    settings_json TEXT DEFAULT '{}',
    password TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  await run(`CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    position INTEGER DEFAULT 0
  )`);

  await run(`CREATE TABLE IF NOT EXISTS menu_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    category TEXT NOT NULL,
    media_url TEXT DEFAULT '',
    media_type TEXT DEFAULT 'image',
    description TEXT DEFAULT '',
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
    delivery_eta TEXT DEFAULT '',
    booking_date TEXT DEFAULT '',
    booking_time TEXT DEFAULT '',
    guests INTEGER DEFAULT 1,
    session_key TEXT NOT NULL,
    items TEXT NOT NULL,
    subtotal REAL DEFAULT 0,
    delivery_charge REAL DEFAULT 0,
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

  await ensureColumn('restaurants', 'settings_json', "TEXT DEFAULT '{}'");
  await ensureColumn('menu_items', 'media_url', "TEXT DEFAULT ''");
  await ensureColumn('menu_items', 'media_type', "TEXT DEFAULT 'image'");
  await ensureColumn('menu_items', 'description', "TEXT DEFAULT ''");
  await ensureColumn('orders', 'subtotal', 'REAL DEFAULT 0');
  await ensureColumn('orders', 'delivery_charge', 'REAL DEFAULT 0');
  await ensureColumn('orders', 'delivery_eta', "TEXT DEFAULT ''");

  if (!(await get('SELECT id FROM restaurants LIMIT 1'))) {
    const r = await createRestaurant(
      'demo',
      'Royal Bistro SaaS',
      'demo123',
      'demo@restaurant.com',
      'local',
      null,
      'বনানী, ঢাকা',
      '01711-000000'
    );
    await run(
      'INSERT INTO reviews(restaurant_id,customer_name,rating,comment) VALUES(?,?,?,?)',
      [r, 'রাফি আহমেদ', 5, 'অর্ডার সিস্টেম, মেনু ও সার্ভিস দারুণ!']
    );
  }
}

const DEFAULT_CATS = ['বিরিয়ানি', 'বার্গার', 'পানীয়', 'ডেজার্ট'];

const SEED_ITEMS = [
  ['কাচ্চি বিরিয়ানি', 280, 'বিরিয়ানি', 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?w=800&h=800&fit=crop', 'image', 'শাহী মসলা ও খাসির মাংসে তৈরি প্রিমিয়াম কাচ্চি'],
  ['চিকেন বিরিয়ানি', 220, 'বিরিয়ানি', 'https://images.unsplash.com/photo-1589302168068-964664d93dc0?w=800&h=800&fit=crop', 'image', 'সুগন্ধি চাল ও রোস্টেড চিকেন'],
  ['ডাবল চিজ বিফ বার্গার', 260, 'বার্গার', 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800&h=800&fit=crop', 'image', 'জুসি বিফ প্যাটি, মেল্টেড চিজ ও স্পেশাল সস'],
  ['ক্রিস্পি চিকেন বার্গার', 210, 'বার্গার', 'https://images.unsplash.com/photo-1550547660-d9450f859349?w=800&h=800&fit=crop', 'image', 'মুচমুচে চিকেন ও ফ্রেশ লেটুস'],
  ['ম্যাঙ্গো লাচ্ছি', 90, 'পানীয়', 'https://images.unsplash.com/photo-1546173159-315724a31696?w=800&h=800&fit=crop', 'image', 'ঠান্ডা পাকা আম ও দইয়ের রিফ্রেশিং ড্রিংক'],
  ['চকলেট ফাজ কেক', 140, 'ডেজার্ট', 'https://images.unsplash.com/photo-1578985545062-69928b1d9587?w=800&h=800&fit=crop', 'image', 'রিচ ডার্ক চকলেট কেক স্লাইস']
];

async function createRestaurant(slug, name, password, email = null, provider = 'local', oauthId = null, address = 'ঢাকা, বাংলাদেশ', phone = '01700-000000') {
  const r = await run(
    'INSERT INTO restaurants(slug,name,password,email,oauth_provider,oauth_id,address,phone,settings_json) VALUES(?,?,?,?,?,?,?,?,?)',
    [slug, name, hash(password), email, provider, oauthId, address, phone, JSON.stringify(DEFAULT_SETTINGS)]
  );
  const rid = r.lastID;
  for (let i = 0; i < DEFAULT_CATS.length; i++) {
    await run('INSERT INTO categories(restaurant_id,name,position) VALUES(?,?,?)', [rid, DEFAULT_CATS[i], i + 1]);
  }
  for (const [n, p, c, img, mt, desc] of SEED_ITEMS) {
    await run(
      'INSERT INTO menu_items(restaurant_id,name,price,category,media_url,media_type,description) VALUES(?,?,?,?,?,?,?)',
      [rid, n, p, c, img, mt, desc]
    );
  }
  return rid;
}

const getRest = (slug) => get('SELECT * FROM restaurants WHERE slug=?', [String(slug || '').toLowerCase()]);

const newSession = async (rid) => {
  const token = crypto.randomBytes(32).toString('hex');
  await run('INSERT INTO sessions(token,restaurant_id) VALUES(?,?)', [token, rid]);
  return token;
};

const auth = async (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
    const s = token && await get("SELECT restaurant_id FROM sessions WHERE token=? AND created_at > datetime('now','-30 days')", [token]);
    if (!s) return res.status(401).json({ error: 'দয়া করে আবার লগইন করুন' });
    req.rid = s.restaurant_id;
    req.token = token;
    next();
  } catch (e) {
    res.status(500).json({ error: 'সার্ভারে সমস্যা হয়েছে' });
  }
};

// OTP sent to selected country phone number (never returned to website UI)
async function dispatchOtpToPhone(phone, code) {
  if (!OTP_WEBHOOK_URL) return;
  const headers = { 'Content-Type': 'application/json' };
  if (OTP_WEBHOOK_TOKEN) headers['Authorization'] = `Bearer ${OTP_WEBHOOK_TOKEN}`;
  await fetch(OTP_WEBHOOK_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      to: phone,
      otp: code,
      message: `আপনার ভেরিফিকেশন OTP কোড: ${code}`
    })
  });
}

app.post('/api/otp/send', wrap(async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) {
    return res.status(400).json({ error: 'সঠিক দেশের মোবাইল নম্বর লিখুন' });
  }
  const code = String(crypto.randomInt(100000, 1000000));
  const key = `${String(req.body.session_key || 'anon')}:${digits}`;
  otpStore.set(key, { code, expiresAt: Date.now() + 5 * 60 * 1000, verified: false });

  try {
    await dispatchOtpToPhone(phone, code);
  } catch (e) {
    console.error('OTP dispatch error:', e);
  }

  // Never send OTP code back to the webpage
  res.json({ ok: true, message: 'আপনার সিলেক্ট করা নম্বরে OTP পাঠানো হয়েছে। ফোনের নোটিফিকেশন থেকে কোডটি লিখে যাচাই করুন।' });
}));

app.post('/api/otp/verify', wrap(async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const digits = phone.replace(/\D/g, '');
  const otp = String(req.body.otp || '').trim();
  const key = `${String(req.body.session_key || 'anon')}:${digits}`;
  const entry = otpStore.get(key);
  if (!entry || Date.now() > entry.expiresAt) {
    return res.status(400).json({ error: 'OTP মেয়াদ শেষ হয়েছে, আবার OTP পাঠান' });
  }
  if (!otp || otp !== entry.code) {
    return res.status(400).json({ error: 'ভুল OTP কোড দিয়েছেন' });
  }
  entry.verified = true;
  otpStore.set(key, entry);
  res.json({ ok: true, verified: true });
}));

app.post('/api/signup', wrap(async (req, res) => {
  const { slug, name, email, password, address, phone, code } = req.body;
  if (SIGNUP_CODE && code !== SIGNUP_CODE) return res.status(403).json({ error: 'সাইনআপ কোড সঠিক নয়' });
  if (!/^[a-z0-9-]{3,30}$/.test(slug || '')) return res.status(400).json({ error: 'আইডি ৩-৩০ অক্ষরের (a-z, 0-9, -) হতে হবে' });
  if (!name || String(name).trim().length < 2 || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'নাম এবং কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন' });
  }
  if (await getRest(slug)) return res.status(409).json({ error: 'এই রেস্টুরেন্ট আইডিটি আগেই নেওয়া হয়েছে' });
  const cleanEmail = email ? String(email).trim().toLowerCase() : null;
  if (cleanEmail && await get('SELECT id FROM restaurants WHERE email=?', [cleanEmail])) {
    return res.status(409).json({ error: 'এই ইমেইল দিয়ে আগেই অ্যাকাউন্ট খোলা হয়েছে' });
  }
  const id = await createRestaurant(
    slug,
    String(name).trim().slice(0, 80),
    String(password),
    cleanEmail,
    'local',
    null,
    String(address || 'ঢাকা, বাংলাদেশ').trim().slice(0, 150),
    String(phone || '01700-000000').trim().slice(0, 40)
  );
  const r = await get('SELECT * FROM restaurants WHERE id=?', [id]);
  res.json({
    token: await newSession(id),
    restaurant: { id: r.id, slug: r.slug, name: r.name, email: r.email, address: r.address, phone: r.phone, tagline: r.tagline, settings: parseSettings(r.settings_json) }
  });
}));

app.post('/api/login', wrap(async (req, res) => {
  const identifier = String(req.body.slug || '').trim().toLowerCase();
  const r = await get('SELECT * FROM restaurants WHERE slug=? OR email=?', [identifier, identifier]);
  if (!r || !verify(String(req.body.password || ''), r.password)) {
    return res.status(401).json({ error: 'ভুল আইডি/ইমেইল বা পাসওয়ার্ড' });
  }
  res.json({
    token: await newSession(r.id),
    restaurant: { id: r.id, slug: r.slug, name: r.name, email: r.email, address: r.address, phone: r.phone, tagline: r.tagline, settings: parseSettings(r.settings_json) }
  });
}));

app.post('/api/oauth-login', wrap(async (req, res) => {
  const { provider, email, name, oauthId, slug } = req.body;
  if (!['google', 'facebook', 'gmail', 'apple'].includes(provider)) {
    return res.status(400).json({ error: 'অসমর্থিত লগইন মাধ্যম' });
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return res.status(400).json({ error: 'সঠিক ইমেইল/জিমেইল প্রয়োজন' });

  let r = await get('SELECT * FROM restaurants WHERE email=?', [cleanEmail]);
  if (!r) {
    const baseSlug = (slug || cleanEmail.split('@')[0]).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'rest';
    let finalSlug = baseSlug;
    let counter = 1;
    while (await getRest(finalSlug)) {
      finalSlug = `${baseSlug}-${counter++}`;
    }
    const restName = (String(name || '').trim() || cleanEmail.split('@')[0]) + ' রেস্টুরেন্ট';
    const randPass = crypto.randomBytes(16).toString('hex');
    const newId = await createRestaurant(finalSlug, restName.slice(0, 80), randPass, cleanEmail, provider, oauthId || cleanEmail);
    r = await get('SELECT * FROM restaurants WHERE id=?', [newId]);
  }
  res.json({
    token: await newSession(r.id),
    restaurant: { id: r.id, slug: r.slug, name: r.name, email: r.email, address: r.address, phone: r.phone, tagline: r.tagline, settings: parseSettings(r.settings_json) }
  });
}));

app.post('/api/logout', auth, wrap(async (req, res) => {
  await run('DELETE FROM sessions WHERE token=?', [req.token]);
  res.json({ ok: true });
}));

app.get('/api/admin/profile', auth, wrap(async (req, res) => {
  const r = await get('SELECT * FROM restaurants WHERE id=?', [req.rid]);
  res.json({
    id: r.id, slug: r.slug, name: r.name, email: r.email,
    address: r.address, phone: r.phone, tagline: r.tagline,
    settings: parseSettings(r.settings_json)
  });
}));

app.put('/api/admin/profile', auth, wrap(async (req, res) => {
  const { name, address, phone, tagline, newPassword, settings } = req.body;
  const cur = await get('SELECT * FROM restaurants WHERE id=?', [req.rid]);
  const cleanName = String(name || cur.name || '').trim().slice(0, 80);
  if (!cleanName) return res.status(400).json({ error: 'রেস্টুরেন্টের নাম আবশ্যক' });

  const mergedSettings = parseSettings({ ...parseSettings(cur.settings_json), ...(settings || {}) });
  await run(
    'UPDATE restaurants SET name=?, address=?, phone=?, tagline=?, settings_json=? WHERE id=?',
    [
      cleanName,
      String(address !== undefined ? address : cur.address).trim().slice(0, 150),
      String(phone !== undefined ? phone : cur.phone).trim().slice(0, 40),
      String(tagline !== undefined ? tagline : cur.tagline).trim().slice(0, 140),
      JSON.stringify(mergedSettings),
      req.rid
    ]
  );
  if (newPassword && String(newPassword).length >= 6) {
    await run('UPDATE restaurants SET password=? WHERE id=?', [hash(String(newPassword)), req.rid]);
  }
  const updated = await get('SELECT * FROM restaurants WHERE id=?', [req.rid]);
  res.json({
    ok: true,
    restaurant: {
      id: updated.id, slug: updated.slug, name: updated.name, email: updated.email,
      address: updated.address, phone: updated.phone, tagline: updated.tagline,
      settings: parseSettings(updated.settings_json)
    }
  });
}));

app.get('/api/admin/categories', auth, wrap(async (req, res) => {
  const cats = await all('SELECT * FROM categories WHERE restaurant_id=? ORDER BY position ASC, id ASC', [req.rid]);
  res.json(cats);
}));

app.post('/api/admin/categories', auth, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40);
  if (!name) return res.status(400).json({ error: 'ক্যাটাগরির নাম লিখুন' });
  const exists = await get('SELECT id FROM categories WHERE restaurant_id=? AND LOWER(name)=LOWER(?)', [req.rid, name]);
  if (exists) return res.status(409).json({ error: 'এই ক্যাটাগরিটি আগেই আছে' });
  const r = await run('INSERT INTO categories(restaurant_id,name,position) VALUES(?,?,?)', [req.rid, name, Date.now() % 100000]);
  res.json({ id: r.lastID, name });
}));

app.delete('/api/admin/categories/:id', auth, wrap(async (req, res) => {
  const r = await run('DELETE FROM categories WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'ক্যাটাগরি পাওয়া যায়নি' });
}));

app.get('/api/menu', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  if (!r) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });
  const items = await all(
    'SELECT id,name,price,category,media_url,media_type,description FROM menu_items WHERE restaurant_id=? AND available=1 ORDER BY category,id',
    [r.id]
  );
  const categories = await all('SELECT id,name FROM categories WHERE restaurant_id=? ORDER BY position ASC, id ASC', [r.id]);
  const reviews = await all('SELECT id,customer_name,rating,comment,created_at FROM reviews WHERE restaurant_id=? ORDER BY id DESC LIMIT 50', [r.id]);
  const latestReview = reviews.length ? reviews[0] : null;
  res.json({
    restaurant: {
      slug: r.slug, name: r.name, address: r.address, phone: r.phone, tagline: r.tagline,
      settings: parseSettings(r.settings_json)
    },
    categories,
    items,
    reviews,
    latest_review: latestReview
  });
}));

app.post('/api/order', wrap(async (req, res) => {
  const {
    restaurant, order_type = 'dine-in', table, customer_name = '', customer_phone = '',
    otp_code = '', delivery_address = '', booking_date = '', booking_time = '', guests = 1,
    items = [], note = '', session_key
  } = req.body;

  const r = await getRest(restaurant);
  if (!r) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });
  const cfg = parseSettings(r.settings_json);
  if (cfg.accept_orders === false) return res.status(400).json({ error: 'এই মুহূর্তে নতুন অর্ডার সাময়িকভাবে বন্ধ আছে' });
  if (!session_key || String(session_key).length < 8) return res.status(400).json({ error: 'সেশন কী সঠিক নয়' });

  let t = 0;
  if (order_type === 'dine-in') {
    t = parseInt(table, 10);
    if (!(t >= 1 && t <= 9999)) return res.status(400).json({ error: 'সঠিক টেবিল নম্বর দিন' });
  } else if (order_type === 'parcel' || order_type === 'booking') {
    const cleanPhone = String(customer_phone).trim();
    const digits = cleanPhone.replace(/\D/g, '');
    if (!String(customer_name).trim() || digits.length < 7) {
      return res.status(400).json({ error: 'সঠিক নাম ও মোবাইল নম্বর দিন' });
    }
    const otpKey = `${String(session_key)}:${digits}`;
    const otpEntry = otpStore.get(otpKey);
    const validOtp = (otpEntry && otpEntry.verified) || (otpEntry && otp_code && String(otp_code).trim() === otpEntry.code);
    if (!validOtp) {
      return res.status(400).json({ error: 'ফোনে আসা OTP যাচাই করুন' });
    }
    if (order_type === 'booking' && (!String(booking_date).trim() || !String(booking_time).trim())) {
      return res.status(400).json({ error: 'টেবিল বুকিংয়ের তারিখ ও সময় দিন' });
    }
  } else {
    return res.status(400).json({ error: 'ভুল অর্ডার টাইপ' });
  }

  if (order_type !== 'booking' && (!Array.isArray(items) || !items.length)) {
    return res.status(400).json({ error: 'অন্তত একটি খাবার নির্বাচন করুন' });
  }

  const lines = [];
  let subtotal = 0;
  for (const it of items) {
    const qty = parseInt(it.qty, 10);
    const m = await get('SELECT * FROM menu_items WHERE id=? AND restaurant_id=? AND available=1', [it.id, r.id]);
    if (!m || !(qty >= 1 && qty <= 200)) return res.status(400).json({ error: 'নির্বাচিত কোনো একটি খাবার বর্তমানে পাওয়া যাচ্ছে না' });
    lines.push({ id: m.id, name: m.name, price: m.price, qty });
    subtotal += m.price * qty;
  }

  const deliveryCharge = subtotal > 0 ? (Number(cfg.delivery_charge) || 0) : 0;
  const total = Math.round((subtotal + deliveryCharge) * 100) / 100;

  const o = await run(
    `INSERT INTO orders(restaurant_id,order_type,table_no,customer_name,customer_phone,delivery_address,delivery_eta,booking_date,booking_time,guests,session_key,items,subtotal,delivery_charge,total,note)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      r.id, order_type, t,
      String(customer_name).trim().slice(0, 60),
      String(customer_phone).trim().slice(0, 35),
      String(delivery_address).trim().slice(0, 200),
      '',
      String(booking_date).trim().slice(0, 30),
      String(booking_time).trim().slice(0, 30),
      Math.max(1, parseInt(guests, 10) || 1),
      String(session_key).slice(0, 80),
      JSON.stringify(lines),
      subtotal,
      deliveryCharge,
      total,
      String(note || '').slice(0, 250)
    ]
  );
  const created = await get('SELECT strftime("%s", created_at) AS created_unix, strftime("%s", "now") AS now_unix FROM orders WHERE id=?', [o.lastID]);
  res.json({ id: o.lastID, subtotal, delivery_charge: deliveryCharge, total, created_unix: Number(created.created_unix), now_unix: Number(created.now_unix) });
}));

app.get('/api/my-orders', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  const sk = String(req.query.sk || '');
  if (!r || sk.length < 8) return res.json([]);
  const rows = await all(
    `SELECT id, order_type, table_no, customer_name, delivery_address, delivery_eta, booking_date, booking_time, guests, items, subtotal, delivery_charge, total, note, status, updated_at, created_at,
            strftime('%s', created_at) AS created_unix, strftime('%s', 'now') AS now_unix
     FROM orders WHERE restaurant_id=? AND session_key=? ORDER BY id DESC`,
    [r.id, sk]
  );
  res.json(rows.map((o) => ({
    ...o,
    items: JSON.parse(o.items),
    created_unix: Number(o.created_unix),
    now_unix: Number(o.now_unix)
  })));
}));

app.post('/api/my-orders/:id/cancel-item', wrap(async (req, res) => {
  const r = await getRest(req.body.restaurant || req.query.r);
  const sk = String(req.body.session_key || '');
  const itemIndex = req.body.item_index !== undefined ? parseInt(req.body.item_index, 10) : -1;
  if (!r || sk.length < 8) return res.status(400).json({ error: 'সেশন সঠিক নয়' });

  const order = await get(
    `SELECT *, (strftime('%s', 'now') - strftime('%s', created_at)) AS age_sec
     FROM orders WHERE id=? AND restaurant_id=? AND session_key=?`,
    [req.params.id, r.id, sk]
  );
  if (!order) return res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি' });
  if (order.status === 'cancelled' || order.status === 'done') {
    return res.status(400).json({ error: 'এই অর্ডারটি আর বাতিল করা যাবে না' });
  }
  if (Number(order.age_sec) > 120) {
    return res.status(400).json({ error: 'অর্ডারের ২ মিনিট পার হয়ে গেছে—এখন আর ক্যান্সেল করা যাবে না' });
  }

  let items = [];
  try { items = JSON.parse(order.items || '[]'); } catch (e) { items = []; }

  if (itemIndex >= 0 && itemIndex < items.length) {
    if (items[itemIndex].qty > 1) {
      items[itemIndex].qty -= 1;
    } else {
      items.splice(itemIndex, 1);
    }
  } else {
    items = [];
  }

  if (items.length === 0) {
    await run(
      "UPDATE orders SET items='[]', subtotal=0, delivery_charge=0, total=0, status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE id=?",
      [order.id]
    );
    return res.json({ ok: true, cancelled_all: true });
  }

  const subtotal = items.reduce((sum, it) => sum + (Number(it.price) || 0) * (Number(it.qty) || 0), 0);
  const deliveryCharge = Number(order.delivery_charge) || 0;
  const total = Math.round((subtotal + deliveryCharge) * 100) / 100;

  await run(
    'UPDATE orders SET items=?, subtotal=?, total=?, updated_at=CURRENT_TIMESTAMP WHERE id=?',
    [JSON.stringify(items), subtotal, total, order.id]
  );
  res.json({ ok: true, cancelled_all: false, subtotal, total });
}));

app.get('/api/messages', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  const sk = String(req.query.sk || '');
  if (!r || sk.length < 8) return res.json([]);
  res.json(await all(
    'SELECT id, sender, customer_label, text, created_at FROM messages WHERE restaurant_id=? AND session_key=? ORDER BY id ASC LIMIT 200',
    [r.id, sk]
  ));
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

app.get('/api/reviews', wrap(async (req, res) => {
  const r = await getRest(req.query.r);
  if (!r) return res.json([]);
  res.json(await all('SELECT id,customer_name,rating,comment,created_at FROM reviews WHERE restaurant_id=? ORDER BY id DESC LIMIT 50', [r.id]));
}));

app.post('/api/reviews', wrap(async (req, res) => {
  const { restaurant, customer_name, rating, comment } = req.body;
  const r = await getRest(restaurant);
  const rt = parseInt(rating, 10);
  if (!r || !String(customer_name || '').trim() || !(rt >= 1 && rt <= 5) || !String(comment || '').trim()) {
    return res.status(400).json({ error: 'নাম, রেটিং (১-৫) এবং মন্তব্য দিন' });
  }
  const ins = await run(
    'INSERT INTO reviews(restaurant_id,customer_name,rating,comment) VALUES(?,?,?,?)',
    [r.id, String(customer_name).trim().slice(0, 50), rt, String(comment).trim().slice(0, 300)]
  );
  res.json({ ok: true, id: ins.lastID, rating: rt, customer_name: String(customer_name).trim() });
}));

// Order history is permanent unless admin explicitly deletes an order
app.get('/api/orders', auth, wrap(async (req, res) => {
  const rows = await all('SELECT * FROM orders WHERE restaurant_id=? ORDER BY (status="done" OR status="cancelled"), id DESC', [req.rid]);
  res.json(rows.map((o) => ({ ...o, items: JSON.parse(o.items) })));
}));

app.delete('/api/order/:id', auth, wrap(async (req, res) => {
  const r = await run('DELETE FROM orders WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি' });
}));

app.patch('/api/order/:id', auth, wrap(async (req, res) => {
  const cur = await get('SELECT * FROM orders WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  if (!cur) return res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি' });

  const status = req.body.status !== undefined ? req.body.status : cur.status;
  if (!['pending', 'preparing', 'ready', 'done', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'ভুল স্ট্যাটাস' });
  }
  const deliveryEta = req.body.delivery_eta !== undefined
    ? String(req.body.delivery_eta).trim().slice(0, 80)
    : (cur.delivery_eta || '');

  await run(
    'UPDATE orders SET status=?, delivery_eta=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?',
    [status, deliveryEta, req.params.id, req.rid]
  );
  res.json({ ok: true, delivery_eta: deliveryEta });
}));

app.get('/api/admin/messages', auth, wrap(async (req, res) => {
  res.json(await all('SELECT * FROM messages WHERE restaurant_id=? ORDER BY id DESC LIMIT 200', [req.rid]));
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

const cleanItem = async (rid, b) => {
  const name = String(b.name || '').trim();
  const category = String(b.category || '').trim();
  const price = Number(b.price);
  if (!name || !category || name.length > 80 || category.length > 40 || !(price >= 0 && price < 1e6)) return null;
  const existsCat = await get('SELECT id FROM categories WHERE restaurant_id=? AND LOWER(name)=LOWER(?)', [rid, category]);
  if (!existsCat) {
    await run('INSERT INTO categories(restaurant_id,name,position) VALUES(?,?,?)', [rid, category, 999]);
  }
  const media_type = b.media_type === 'video' ? 'video' : 'image';
  const media_url = safeUrl(b.media_url);
  const description = String(b.description || '').trim().slice(0, 220);
  return {
    name,
    category,
    price,
    media_url,
    media_type,
    description,
    available: b.available === false || b.available === 0 ? 0 : 1
  };
};

app.post('/api/admin/menu', auth, wrap(async (req, res) => {
  const i = await cleanItem(req.rid, req.body);
  if (!i) return res.status(400).json({ error: 'নাম, ক্যাটাগরি এবং সঠিক দাম দিন' });
  const r = await run(
    'INSERT INTO menu_items(restaurant_id,name,price,category,media_url,media_type,description,available) VALUES(?,?,?,?,?,?,?,?)',
    [req.rid, i.name, i.price, i.category, i.media_url, i.media_type, i.description, i.available]
  );
  res.json({ id: r.lastID });
}));

app.put('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const i = await cleanItem(req.rid, req.body);
  if (!i) return res.status(400).json({ error: 'নাম, ক্যাটাগরি এবং সঠিক দাম দিন' });
  const r = await run(
    'UPDATE menu_items SET name=?,price=?,category=?,media_url=?,media_type=?,description=?,available=? WHERE id=? AND restaurant_id=?',
    [i.name, i.price, i.category, i.media_url, i.media_type, i.description, i.available, req.params.id, req.rid]
  );
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'আইটেম পাওয়া যায়নি' });
}));

app.delete('/api/admin/menu/:id', auth, wrap(async (req, res) => {
  const r = await run('DELETE FROM menu_items WHERE id=? AND restaurant_id=?', [req.params.id, req.rid]);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'আইটেম পাওয়া যায়নি' });
}));

app.get('/', (_, res) => res.send('QR Restaurant SaaS Ultra v8.0 API is running'));

init()
  .then(() => app.listen(PORT, () => console.log('API running on port ' + PORT)))
  .catch((e) => { console.error(e); process.exit(1); });
