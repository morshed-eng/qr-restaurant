const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const sqlite3 = require('sqlite3').verbose();
const { OAuth2Client } = require('google-auth-library');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || './restaurant.db';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const FROM_EMAIL = process.env.FROM_EMAIL || 'onboarding@resend.dev';
const SUPER_ADMIN_KEY = process.env.SUPER_ADMIN_KEY || 'CHANGE_ME_SUPER_ADMIN_KEY';

const googleClient = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;

app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Super-Admin-Key']
}));
app.options('*', cors());
app.use(express.json({ limit: '260mb' }));
app.use(express.urlencoded({ limit: '260mb', extended: true }));

// Rate guard for burst/concurrent traffic
const rateBuckets = new Map();
app.use((req, res, next) => {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'ip')
    .toString()
    .split(',')[0]
    .trim();
  const now = Date.now();
  const bucket = rateBuckets.get(ip) || { count: 0, resetAt: now + 10000 };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + 10000;
  }
  bucket.count += 1;
  rateBuckets.set(ip, bucket);
  if (rateBuckets.size > 50000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt < now) rateBuckets.delete(k);
    }
  }
  if (bucket.count > 240) {
    return res.status(429).json({ error: 'Too many requests, please slow down' });
  }
  next();
});

const db = new sqlite3.Database(DB_PATH);
db.serialize(() => {
  db.run('PRAGMA journal_mode = WAL;');
  db.run('PRAGMA synchronous = NORMAL;');
  db.run('PRAGMA busy_timeout = 5000;');
  db.run('PRAGMA temp_store = MEMORY;');
});

const run = (sql, params = []) => new Promise((resolve, reject) => {
  db.run(sql, params, function onRun(err) {
    if (err) reject(err);
    else resolve({ id: this.lastID, changes: this.changes });
  });
});

const get = (sql, params = []) => new Promise((resolve, reject) => {
  db.get(sql, params, (err, row) => {
    if (err) reject(err);
    else resolve(row);
  });
});

const all = (sql, params = []) => new Promise((resolve, reject) => {
  db.all(sql, params, (err, rows) => {
    if (err) reject(err);
    else resolve(rows || []);
  });
});

// SSE Live Broadcast Hub (no-refresh live updates)
const sseClients = new Map(); // slug -> Set(res)
function broadcastLive(slug, eventName, data) {
  const key = String(slug || 'demo').toLowerCase();
  const set = sseClients.get(key);
  if (!set) return;
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try { res.write(payload); } catch (_) {}
  }
}

const hashPassword = (pw) => {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `${salt}:${derived}`;
};

const verifyPassword = (pw, stored) => {
  if (!stored || !stored.includes(':')) return false;
  const [salt, key] = stored.split(':');
  const derived = crypto.scryptSync(String(pw), salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
};

const normalizeEmail = (e) => String(e || '').trim().toLowerCase();
const slugify = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36);
const generateCode6 = () => String(crypto.randomInt(100000, 999999));

const SAAS_PLANS = {
  trial: { id: 'trial', name: 'Free Trial (14 Days)', monthly_bdt: 0, yearly_bdt: 0, staff_limit: 2, branches: 1, reports: 'Basic' },
  starter: { id: 'starter', name: 'Starter', monthly_bdt: 499, yearly_bdt: 4990, staff_limit: 2, branches: 1, reports: 'Basic' },
  pro: { id: 'pro', name: 'Pro', monthly_bdt: 999, yearly_bdt: 9990, staff_limit: 5, branches: 1, reports: 'Advanced' },
  business: { id: 'business', name: 'Business', monthly_bdt: 1999, yearly_bdt: 19990, staff_limit: 9999, branches: 9999, reports: 'Advanced' }
};

const THEME_CATALOG = [
  { id: 'warm-cozy', name: 'Theme 1: Warm & Cozy (Desi / Khawar Hotel)', swatches: { primary: '#C0392B', secondary: '#E67E22', accent: '#F39C12', bg: '#FFF8E7', text: '#3E2723' } },
  { id: 'classic-fine-dining', name: 'Theme 2: Classic Fine Dining', swatches: { primary: '#1A1A1A', secondary: '#8B0000', accent: '#D4AF37', bg: '#F5F0E6', text: '#2C2C2C' } },
  { id: 'fresh-organic', name: 'Theme 3: Fresh & Organic (Healthy/Café)', swatches: { primary: '#2E7D32', secondary: '#81C784', accent: '#FFC107', bg: '#FAFAF5', text: '#263238' } },
  { id: 'modern-fast-food', name: 'Theme 4: Modern Fast Food (Trendy)', swatches: { primary: '#FF5722', secondary: '#FFC107', accent: '#212121', bg: '#FFFFFF', text: '#212121' } },
  { id: 'seafood-coastal', name: 'Theme 5: Seafood / Coastal', swatches: { primary: '#0077B6', secondary: '#00B4D8', accent: '#FFB703', bg: '#F1F9FF', text: '#023E8A' } },
  { id: 'coffee-bakery', name: 'Theme 6: Coffee Shop / Bakery', swatches: { primary: '#6F4E37', secondary: '#C8A27A', accent: '#E8D5B7', bg: '#FDF6EC', text: '#3E2723' } },
  { id: 'asian-sushi', name: 'Theme 7: Asian / Sushi (Minimal)', swatches: { primary: '#2C2C2C', secondary: '#E63946', accent: '#A8DADC', bg: '#F1FAEE', text: '#1D3557' } }
];

const DEFAULT_SETTINGS = {
  theme_id: 'warm-cozy',
  dark_mode: false,
  currency: '৳',
  delivery_charge: 0,
  menu_img_size: '1 / 1',
  accept_orders: true,
  whatsapp_phone: '8801700000000',
  whatsapp_name: 'Khawar Hotel Support',
  qr_start: 1,
  qr_end: 6,
  qr_fg: '#000000',
  qr_bg: '#ffffff',
  qr_wifi_ssid: '',
  qr_wifi_pass: '',
  qr_mode: 'dual',
  ad_active: true,
  ad_badge: 'COMBO DEAL',
  ad_title: 'ফ্যামিলি প্যাক ও স্পেশাল কম্বো অফারে ১৫% সাশ্রয়!',
  ad_media: '',
  help_guide: {
    enabled: true,
    title: 'রেস্টুরেন্ট মালিক ও কাস্টমার নির্দেশিকা',
    text: '১. Email/Password অথবা Continue with Google দিয়ে সাইন আপ/লগইন করুন।\n২. টেবিল অর্ডার বা পার্সেল বেছে মেনু থেকে অর্ডার দিন।\n৩. পাসওয়ার্ড, রেস্টুরেন্টের নাম বা নম্বর বদলাতে Google ID-তে আসা ৬ সংখ্যার কোড যাচাই করুন।',
    media_url: '',
    media_type: 'image'
  }
};

const DEFAULT_MENU_ITEMS = [
  { name: 'কাচ্চি বিরিয়ানি স্পেশাল', price: 320, category: 'Biryani', description: 'বাসমতী চাল, খাসির মাংস ও দেশি ঘিয়ের সুবাসে তৈরি', media_type: 'image', media_url: '' },
  { name: 'চিকেন রোস্ট ও পোলাও', price: 240, category: 'Curry', description: 'ঘরোয়া মসলায় কষানো রোস্টের সাথে সুগন্ধি পোলাও', media_type: 'image', media_url: '' },
  { name: 'বিফ ভুনা খিচুড়ি', price: 210, category: 'Biryani', description: 'ভাজা মুগ ডাল ও ঝাল বিফ ভুনার পারফেক্ট কম্বিনেশন', media_type: 'image', media_url: '' },
  { name: 'চিকেন তন্দুরি / BBQ', price: 260, category: 'BBQ', description: 'স্মোকি চারকোলে গ্রিল করা রসালো চিকেন', media_type: 'image', media_url: '' },
  { name: 'শাহী ফিরনি / ডেজার্ট', price: 95, category: 'Dessert', description: 'কাঠবাদাম ও পেস্তা সাজানো ঠান্ডা শাহী ডেজার্ট', media_type: 'image', media_url: '' },
  { name: 'বোরহানি / ফ্রেশ লেমনেড', price: 70, category: 'Drinks', description: 'পুদিনা ও বিট লবণে তৈরি রিফ্রেশিং পানীয়', media_type: 'image', media_url: '' }
];

const menuCache = new Map();
const MENU_CACHE_TTL_MS = 2500;
function invalidateMenuCache(slug) {
  if (slug) menuCache.delete(slug);
  else menuCache.clear();
}

function safeJsonParse(str, fallback) {
  try { return str ? JSON.parse(str) : fallback; } catch (_) { return fallback; }
}

function mergeSettings(raw) {
  const parsed = typeof raw === 'string' ? safeJsonParse(raw, {}) : (raw || {});
  const merged = {
    ...DEFAULT_SETTINGS,
    ...parsed,
    help_guide: { ...DEFAULT_SETTINGS.help_guide, ...(parsed.help_guide || {}) }
  };
  if (!THEME_CATALOG.some((t) => t.id === merged.theme_id)) merged.theme_id = 'warm-cozy';
  return merged;
}

function computeEffectiveSubscription(rest) {
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = Number(rest.plan_expires_at) || 0;
  let status = rest.subscription_status || 'trial';
  if (status === 'active' || status === 'trial') {
    if (expiresAt > 0 && expiresAt < now) status = 'expired';
  }
  const planId = SAAS_PLANS[rest.plan_id] ? rest.plan_id : 'trial';
  return {
    plan_id: planId,
    plan_name: SAAS_PLANS[planId].name,
    billing_cycle: rest.billing_cycle || 'trial',
    status,
    expires_at: expiresAt,
    can_accept_orders: status !== 'expired' && status !== 'suspended'
  };
}

async function ensureColumn(table, col, def) {
  const cols = await all(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === col)) {
    await run(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
}

async function initDb() {
  await run(`CREATE TABLE IF NOT EXISTS restaurants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    google_sub TEXT,
    auth_provider TEXT DEFAULT 'email',
    password_hash TEXT,
    phone TEXT DEFAULT '',
    address TEXT DEFAULT '',
    tagline TEXT DEFAULT 'শুদ্ধ দেশি খাবার ও আন্তরিক সেবা',
    settings_json TEXT DEFAULT '{}',
    plan_id TEXT DEFAULT 'trial',
    billing_cycle TEXT DEFAULT 'trial',
    subscription_status TEXT DEFAULT 'trial',
    plan_expires_at INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  )`);

  await ensureColumn('restaurants', 'plan_id', "TEXT DEFAULT 'trial'");
  await ensureColumn('restaurants', 'billing_cycle', "TEXT DEFAULT 'trial'");
  await ensureColumn('restaurants', 'subscription_status', "TEXT DEFAULT 'trial'");
  await ensureColumn('restaurants', 'plan_expires_at', 'INTEGER DEFAULT 0');

  await run(`CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_no TEXT UNIQUE NOT NULL,
    restaurant_id INTEGER NOT NULL,
    plan_id TEXT NOT NULL,
    billing_cycle TEXT NOT NULL,
    amount_bdt REAL NOT NULL,
    payment_method TEXT DEFAULT 'manual',
    status TEXT DEFAULT 'pending',
    tx_ref TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    paid_at INTEGER DEFAULT 0,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
  )`);

  await run(`CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    restaurant_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
  )`);

  await run(`CREATE TABLE IF NOT EXISTS google_security_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    google_email TEXT NOT NULL,
    code TEXT NOT NULL,
    purpose TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used INTEGER DEFAULT 0,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
  )`);

  await run(`CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    sort_order INTEGER DEFAULT 0,
    UNIQUE(restaurant_id, name),
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
  )`);

  await run(`CREATE TABLE IF NOT EXISTS menu_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    category TEXT DEFAULT 'Biryani',
    description TEXT DEFAULT '',
    media_type TEXT DEFAULT 'image',
    media_url TEXT DEFAULT '',
    available INTEGER DEFAULT 1,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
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
    note TEXT DEFAULT '',
    session_key TEXT DEFAULT '',
    items_json TEXT NOT NULL,
    subtotal REAL DEFAULT 0,
    delivery_charge REAL DEFAULT 0,
    total REAL NOT NULL,
    status TEXT DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
  )`);

  await run(`CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    restaurant_id INTEGER NOT NULL,
    rating INTEGER NOT NULL,
    customer_name TEXT NOT NULL,
    comment TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
  )`);

  await run(`CREATE TABLE IF NOT EXISTS phone_otps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_key TEXT NOT NULL,
    phone TEXT NOT NULL,
    otp_code TEXT NOT NULL,
    verified INTEGER DEFAULT 0,
    expires_at INTEGER NOT NULL
  )`);

  await run('CREATE INDEX IF NOT EXISTS idx_menu_rest_avail ON menu_items(restaurant_id, available)');
  await run('CREATE INDEX IF NOT EXISTS idx_orders_rest_id ON orders(restaurant_id, id DESC)');
  await run('CREATE INDEX IF NOT EXISTS idx_orders_session ON orders(restaurant_id, session_key, id DESC)');
  await run('CREATE INDEX IF NOT EXISTS idx_reviews_rest_id ON reviews(restaurant_id, id DESC)');
  await run('CREATE INDEX IF NOT EXISTS idx_invoices_rest ON invoices(restaurant_id, id DESC)');

  const demo = await get('SELECT id FROM restaurants WHERE slug = ?', ['demo']);
  if (!demo) {
    const now = Math.floor(Date.now() / 1000);
    const trialEnd = now + 60 * 60 * 24 * 365;
    const ins = await run(
      `INSERT INTO restaurants (slug, name, email, google_sub, auth_provider, password_hash, phone, address, tagline, settings_json, plan_id, billing_cycle, subscription_status, plan_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pro', 'yearly', 'active', ?, ?)`,
      [
        'demo',
        'Khawar Hotel — Shuddho Deshi Khabar',
        'khawar.hotel@gmail.com',
        'demo-google-sub',
        'google',
        hashPassword('Khawar@1234'),
        '+880 1711-000000',
        'আমিরাবাদ, চট্টগ্রাম, বাংলাদেশ',
        'শুদ্ধ দেশি খাবার, গরম কাবাব ও বিরিয়ানির আসল স্বাদ',
        JSON.stringify(DEFAULT_SETTINGS),
        trialEnd,
        now
      ]
    );
    const rid = ins.id;
    const defaultCats = ['Biryani', 'Curry', 'BBQ', 'Dessert', 'Drinks'];
    for (let i = 0; i < defaultCats.length; i++) {
      await run('INSERT OR IGNORE INTO categories (restaurant_id, name, sort_order) VALUES (?, ?, ?)', [rid, defaultCats[i], i + 1]);
    }
    for (const item of DEFAULT_MENU_ITEMS) {
      await run(
        'INSERT INTO menu_items (restaurant_id, name, price, category, description, media_type, media_url, available) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
        [rid, item.name, item.price, item.category, item.description, item.media_type, item.media_url]
      );
    }
    await run(
      'INSERT INTO reviews (restaurant_id, rating, customer_name, comment, created_at) VALUES (?, ?, ?, ?, ?)',
      [rid, 5, 'তানভীর আহমেদ', 'বিরিয়ানি ও সার্ভিস দুটোই অসাধারণ ছিল। অবশ্যই আবার আসবো।', now]
    );
  }
}

async function seedStarterDataForRestaurant(restaurantId, brandName) {
  const defaultCats = ['Biryani', 'Curry', 'BBQ', 'Dessert', 'Drinks'];
  for (let i = 0; i < defaultCats.length; i++) {
    await run('INSERT OR IGNORE INTO categories (restaurant_id, name, sort_order) VALUES (?, ?, ?)', [restaurantId, defaultCats[i], i + 1]);
  }
  const existingMenu = await get('SELECT id FROM menu_items WHERE restaurant_id = ? LIMIT 1', [restaurantId]);
  if (!existingMenu) {
    for (const item of DEFAULT_MENU_ITEMS) {
      await run(
        'INSERT INTO menu_items (restaurant_id, name, price, category, description, media_type, media_url, available) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
        [restaurantId, item.name, item.price, item.category, item.description, item.media_type, item.media_url]
      );
    }
  }
  const st = { ...DEFAULT_SETTINGS, whatsapp_name: `${brandName || 'Restaurant'} Support` };
  await run('UPDATE restaurants SET settings_json = ? WHERE id = ?', [JSON.stringify(st), restaurantId]);
}

async function createSession(restaurantId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 365;
  await run('INSERT INTO sessions (token, restaurant_id, expires_at) VALUES (?, ?, ?)', [token, restaurantId, expiresAt]);
  return token;
}

async function authAdmin(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ error: 'লগইন প্রয়োজন' });
    const now = Math.floor(Date.now() / 1000);
    const sess = await get('SELECT token, restaurant_id, expires_at FROM sessions WHERE token = ?', [token]);
    if (!sess || sess.expires_at < now) return res.status(401).json({ error: 'সেশনের মেয়াদ শেষ হয়েছে, আবার লগইন করুন' });
    const rest = await get('SELECT * FROM restaurants WHERE id = ?', [sess.restaurant_id]);
    if (!rest) return res.status(401).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });
    req.adminToken = token;
    req.restaurant = rest;
    next();
  } catch (_) {
    res.status(500).json({ error: 'অথেনটিকেশন ত্রুটি' });
  }
}

function authSuperAdmin(req, res, next) {
  const key = String(req.headers['x-super-admin-key'] || '').trim();
  if (!key || key !== SUPER_ADMIN_KEY) {
    return res.status(403).json({ error: 'Unauthorized Super Admin key' });
  }
  next();
}

async function verifyGoogleTokenOrPayload({ idToken, email, name, googleSub }) {
  if (googleClient && idToken) {
    const ticket = await googleClient.verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
    const payload = ticket.getPayload();
    return {
      email: normalizeEmail(payload.email),
      name: payload.name || name || 'New Restaurant',
      googleSub: payload.sub || googleSub || ''
    };
  }
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('সঠিক Google ইমেইল দিন');
  return {
    email: cleanEmail,
    name: String(name || cleanEmail.split('@')[0] || 'New Restaurant').trim(),
    googleSub: String(googleSub || `g_${crypto.createHash('sha256').update(cleanEmail).digest('hex').slice(0, 16)}`)
  };
}

async function dispatchGoogleVerificationCode(toEmail, code, purposeLabel) {
  console.log(`[GOOGLE SECURITY CODE] To: ${toEmail} | Purpose: ${purposeLabel} | Code: ${code}`);
  if (RESEND_API_KEY) {
    try {
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: FROM_EMAIL,
          to: [toEmail],
          subject: `রেস্টুরেন্ট সিকিউরিটি কোড: ${code}`,
          html: `<p>আপনার রেস্টুরেন্ট অ্যাকাউন্টে (${purposeLabel}) পরিবর্তনের জন্য ৬ সংখ্যার ভেরিফিকেশন কোড হলো: <b>${code}</b></p>`
        })
      });
    } catch (_) {}
  }
}

function formatRestaurantPublic(rest) {
  return {
    id: rest.id,
    slug: rest.slug,
    name: rest.name,
    email: rest.email,
    phone: rest.phone || '',
    address: rest.address || '',
    tagline: rest.tagline || '',
    subscription: computeEffectiveSubscription(rest),
    settings: mergeSettings(rest.settings_json)
  };
}

function formatRestaurantAdmin(rest) {
  return {
    ...formatRestaurantPublic(rest),
    google_linked: Boolean(rest.email),
    auth_provider: rest.auth_provider || 'email',
    has_password: Boolean(rest.password_hash)
  };
}

// SSE live stream (no-refresh live updates)
app.get('/api/stream', (req, res) => {
  const slug = String(req.query.r || 'demo').trim().toLowerCase();
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  if (!sseClients.has(slug)) sseClients.set(slug, new Set());
  sseClients.get(slug).add(res);
  res.write(`event: connected\ndata: ${JSON.stringify({ slug })}\n\n`);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
  req.on('close', () => {
    clearInterval(ping);
    sseClients.get(slug)?.delete(res);
  });
});

app.get('/api/themes', (req, res) => res.json({ themes: THEME_CATALOG, plans: SAAS_PLANS }));

app.post('/api/auth/signup', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    const restaurantName = String(req.body.restaurant_name || req.body.name || '').trim();
    const phone = String(req.body.phone || '').trim();
    const address = String(req.body.address || '').trim();
    const themeId = THEME_CATALOG.some((t) => t.id === req.body.theme_id) ? req.body.theme_id : 'warm-cozy';

    if (!email || !email.includes('@')) return res.status(400).json({ error: 'সঠিক ইমেইল / Google ID দিন' });
    if (password.length < 6) return res.status(400).json({ error: 'পাসওয়ার্ড অন্তত ৬ অক্ষরের হতে হবে' });
    if (!restaurantName) return res.status(400).json({ error: 'রেস্টুরেন্টের নাম লিখুন' });

    const existing = await get('SELECT id FROM restaurants WHERE email = ?', [email]);
    if (existing) return res.status(409).json({ error: 'এই ইমেইল দিয়ে ইতিমধ্যে অ্যাকাউন্ট আছে। অনুগ্রহ করে Login করুন।' });

    let baseSlug = slugify(req.body.slug || restaurantName) || `rest-${crypto.randomBytes(3).toString('hex')}`;
    let finalSlug = baseSlug;
    let counter = 1;
    while (await get('SELECT id FROM restaurants WHERE slug = ?', [finalSlug])) {
      counter += 1;
      finalSlug = `${baseSlug}-${counter}`;
    }

    const now = Math.floor(Date.now() / 1000);
    const trialExpires = now + 60 * 60 * 24 * 14; // 14-day Free Trial
    const initSettings = { ...DEFAULT_SETTINGS, theme_id: themeId, whatsapp_phone: phone.replace(/\D/g, '') || '8801700000000', whatsapp_name: `${restaurantName} Support` };
    const ins = await run(
      `INSERT INTO restaurants (slug, name, email, google_sub, auth_provider, password_hash, phone, address, tagline, settings_json, plan_id, billing_cycle, subscription_status, plan_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'trial', 'trial', 'trial', ?, ?)`,
      [finalSlug, restaurantName, email, '', 'email', hashPassword(password), phone, address, 'তাজা খাবার ও আন্তরিক সেবা', JSON.stringify(initSettings), trialExpires, now]
    );
    await seedStarterDataForRestaurant(ins.id, restaurantName);
    const rest = await get('SELECT * FROM restaurants WHERE id = ?', [ins.id]);
    const token = await createSession(ins.id);
    invalidateMenuCache(finalSlug);
    res.status(201).json({ token, restaurant: formatRestaurantAdmin(rest) });
  } catch (err) {
    res.status(500).json({ error: err.message || 'সাইন আপ করতে সমস্যা হয়েছে' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    if (!email || !password) return res.status(400).json({ error: 'ইমেইল এবং পাসওয়ার্ড দিন' });

    const rest = await get('SELECT * FROM restaurants WHERE email = ?', [email]);
    if (!rest) return res.status(401).json({ error: 'এই ইমেইলের কোনো অ্যাকাউন্ট পাওয়া যায়নি' });
    if (!rest.password_hash || !verifyPassword(password, rest.password_hash)) {
      return res.status(401).json({ error: 'ভুল পাসওয়ার্ড। Continue with Google ব্যবহার করতে পারেন।' });
    }
    const token = await createSession(rest.id);
    res.json({ token, restaurant: formatRestaurantAdmin(rest) });
  } catch (_) {
    res.status(500).json({ error: 'লগইন করতে সমস্যা হয়েছে' });
  }
});

app.post('/api/auth/google', async (req, res) => {
  try {
    const gUser = await verifyGoogleTokenOrPayload({
      idToken: req.body.id_token,
      email: req.body.email,
      name: req.body.name,
      googleSub: req.body.google_sub
    });

    let rest = await get('SELECT * FROM restaurants WHERE email = ?', [gUser.email]);
    if (!rest) {
      const brandName = String(req.body.restaurant_name || '').trim() || `${gUser.name} Restaurant`;
      let baseSlug = slugify(req.body.slug || brandName) || `rest-${crypto.randomBytes(3).toString('hex')}`;
      let finalSlug = baseSlug;
      let counter = 1;
      while (await get('SELECT id FROM restaurants WHERE slug = ?', [finalSlug])) {
        counter += 1;
        finalSlug = `${baseSlug}-${counter}`;
      }
      const now = Math.floor(Date.now() / 1000);
      const trialExpires = now + 60 * 60 * 24 * 14;
      const initSettings = { ...DEFAULT_SETTINGS, whatsapp_name: `${brandName} Support` };
      const ins = await run(
        `INSERT INTO restaurants (slug, name, email, google_sub, auth_provider, password_hash, phone, address, tagline, settings_json, plan_id, billing_cycle, subscription_status, plan_expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'trial', 'trial', 'trial', ?, ?)`,
        [finalSlug, brandName, gUser.email, gUser.googleSub, 'google', null, '', '', 'স্বাগতম! আমাদের মেনু থেকে অর্ডার করুন', JSON.stringify(initSettings), trialExpires, now]
      );
      await seedStarterDataForRestaurant(ins.id, brandName);
      rest = await get('SELECT * FROM restaurants WHERE id = ?', [ins.id]);
      invalidateMenuCache(finalSlug);
    } else if (!rest.google_sub && gUser.googleSub) {
      await run('UPDATE restaurants SET google_sub = ? WHERE id = ?', [gUser.googleSub, rest.id]);
      rest = await get('SELECT * FROM restaurants WHERE id = ?', [rest.id]);
    }

    const token = await createSession(rest.id);
    res.json({ token, restaurant: formatRestaurantAdmin(rest) });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Google লগইন ব্যর্থ হয়েছে' });
  }
});

// Subscription & Invoices (Restaurant Admin)
app.get('/api/admin/subscription', authAdmin, async (req, res) => {
  const invoices = await all('SELECT * FROM invoices WHERE restaurant_id = ? ORDER BY id DESC LIMIT 30', [req.restaurant.id]);
  res.json({
    plans: SAAS_PLANS,
    subscription: computeEffectiveSubscription(req.restaurant),
    invoices
  });
});

app.post('/api/admin/subscription/checkout', authAdmin, async (req, res) => {
  const planId = ['starter', 'pro', 'business'].includes(req.body.plan_id) ? req.body.plan_id : 'starter';
  const cycle = req.body.billing_cycle === 'yearly' ? 'yearly' : 'monthly';
  const method = String(req.body.payment_method || 'bkash').trim();
  const plan = SAAS_PLANS[planId];
  const amount = cycle === 'yearly' ? plan.yearly_bdt : plan.monthly_bdt;
  const now = Math.floor(Date.now() / 1000);
  const invNo = `INV-${now}-${crypto.randomInt(100, 999)}`;
  const ins = await run(
    'INSERT INTO invoices (invoice_no, restaurant_id, plan_id, billing_cycle, amount_bdt, payment_method, status, tx_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [invNo, req.restaurant.id, planId, cycle, amount, method, 'pending', '', now]
  );
  res.status(201).json({ id: ins.id, invoice_no: invNo, amount_bdt: amount, status: 'pending' });
});

app.post('/api/admin/subscription/confirm-demo', authAdmin, async (req, res) => {
  const invoiceId = Number(req.body.invoice_id);
  const txRef = String(req.body.tx_ref || `TX-${Date.now()}`).trim();
  const inv = await get('SELECT * FROM invoices WHERE id = ? AND restaurant_id = ?', [invoiceId, req.restaurant.id]);
  if (!inv) return res.status(404).json({ error: 'Invoice পাওয়া যায়নি' });
  const now = Math.floor(Date.now() / 1000);
  const days = inv.billing_cycle === 'yearly' ? 365 : 30;
  const base = Math.max(now, Number(req.restaurant.plan_expires_at) || 0);
  const newExpires = base + days * 86400;

  await run("UPDATE invoices SET status = 'paid', tx_ref = ?, paid_at = ? WHERE id = ?", [txRef, now, inv.id]);
  await run("UPDATE restaurants SET plan_id = ?, billing_cycle = ?, subscription_status = 'active', plan_expires_at = ? WHERE id = ?", [inv.plan_id, inv.billing_cycle, newExpires, req.restaurant.id]);
  invalidateMenuCache(req.restaurant.slug);
  const updated = await get('SELECT * FROM restaurants WHERE id = ?', [req.restaurant.id]);
  broadcastLive(req.restaurant.slug, 'subscription', computeEffectiveSubscription(updated));
  res.json({ ok: true, subscription: computeEffectiveSubscription(updated) });
});

// Super Admin APIs
app.get('/api/super/overview', authSuperAdmin, async (req, res) => {
  const rests = await all('SELECT * FROM restaurants ORDER BY id DESC');
  const invoices = await all('SELECT i.*, r.name AS restaurant_name, r.slug FROM invoices i LEFT JOIN restaurants r ON r.id = i.restaurant_id ORDER BY i.id DESC LIMIT 100');
  const orderStats = await get('SELECT COUNT(*) AS total_orders, COALESCE(SUM(total), 0) AS gmv FROM orders WHERE status != "cancelled"');
  res.json({
    plans: SAAS_PLANS,
    stats: {
      restaurants: rests.length,
      total_orders: orderStats?.total_orders || 0,
      gmv: orderStats?.gmv || 0,
      paid_revenue_bdt: invoices.filter((x) => x.status === 'paid').reduce((s, x) => s + Number(x.amount_bdt || 0), 0)
    },
    restaurants: rests.map((r) => ({ ...formatRestaurantAdmin(r), subscription: computeEffectiveSubscription(r) })),
    invoices
  });
});

app.patch('/api/super/restaurants/:id/subscription', authSuperAdmin, async (req, res) => {
  const rid = Number(req.params.id);
  const rest = await get('SELECT * FROM restaurants WHERE id = ?', [rid]);
  if (!rest) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });

  const planId = SAAS_PLANS[req.body.plan_id] ? req.body.plan_id : (rest.plan_id || 'trial');
  const cycle = ['trial', 'monthly', 'yearly'].includes(req.body.billing_cycle) ? req.body.billing_cycle : (rest.billing_cycle || 'monthly');
  const status = ['trial', 'active', 'expired', 'pending', 'suspended'].includes(req.body.status) ? req.body.status : 'active';
  const daysToAdd = Number(req.body.days_to_add);
  const now = Math.floor(Date.now() / 1000);
  let nextExpires = Number(rest.plan_expires_at) || 0;
  if (Number.isFinite(daysToAdd) && daysToAdd !== 0) {
    nextExpires = Math.max(now, nextExpires) + daysToAdd * 86400;
  } else if (status === 'expired') {
    nextExpires = now - 10;
  }

  await run(
    'UPDATE restaurants SET plan_id = ?, billing_cycle = ?, subscription_status = ?, plan_expires_at = ? WHERE id = ?',
    [planId, cycle, status, nextExpires, rid]
  );
  invalidateMenuCache(rest.slug);
  const updated = await get('SELECT * FROM restaurants WHERE id = ?', [rid]);
  broadcastLive(rest.slug, 'subscription', computeEffectiveSubscription(updated));
  res.json({ ok: true, restaurant: formatRestaurantAdmin(updated) });
});

app.patch('/api/super/invoices/:id', authSuperAdmin, async (req, res) => {
  const inv = await get('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
  if (!inv) return res.status(404).json({ error: 'Invoice পাওয়া যায়নি' });
  const status = ['pending', 'paid', 'failed'].includes(req.body.status) ? req.body.status : inv.status;
  const now = Math.floor(Date.now() / 1000);
  await run('UPDATE invoices SET status = ?, paid_at = ? WHERE id = ?', [status, status === 'paid' ? now : inv.paid_at, inv.id]);
  if (status === 'paid') {
    const rest = await get('SELECT * FROM restaurants WHERE id = ?', [inv.restaurant_id]);
    if (rest) {
      const days = inv.billing_cycle === 'yearly' ? 365 : 30;
      const newExp = Math.max(now, Number(rest.plan_expires_at) || 0) + days * 86400;
      await run("UPDATE restaurants SET plan_id = ?, billing_cycle = ?, subscription_status = 'active', plan_expires_at = ? WHERE id = ?", [inv.plan_id, inv.billing_cycle, newExp, rest.id]);
      invalidateMenuCache(rest.slug);
    }
  }
  res.json({ ok: true });
});

app.post('/api/admin/security/request-code', authAdmin, async (req, res) => {
  try {
    const purpose = String(req.body.purpose || 'profile_update').trim();
    const purposeLabels = {
      password: 'পাসওয়ার্ড পরিবর্তন',
      restaurant_name: 'রেস্টুরেন্টের নাম পরিবর্তন',
      restaurant_phone: 'রেস্টুরেন্টের নম্বর পরিবর্তন'
    };
    const code = generateCode6();
    const now = Math.floor(Date.now() / 1000);
    await run('UPDATE google_security_codes SET used = 1 WHERE restaurant_id = ? AND purpose = ?', [req.restaurant.id, purpose]);
    await run(
      'INSERT INTO google_security_codes (restaurant_id, google_email, code, purpose, expires_at, used) VALUES (?, ?, ?, ?, ?, 0)',
      [req.restaurant.id, req.restaurant.email, code, purpose, now + 600]
    );
    await dispatchGoogleVerificationCode(req.restaurant.email, code, purposeLabels[purpose] || 'তথ্য পরিবর্তন');
    res.json({ ok: true, google_email: req.restaurant.email, message: `৬ সংখ্যার কোড আপনার Google ID (${req.restaurant.email})-এ পাঠানো হয়েছে।` });
  } catch (_) {
    res.status(500).json({ error: 'কোড পাঠাতে সমস্যা হয়েছে' });
  }
});

app.post('/api/admin/security/verify-update', authAdmin, async (req, res) => {
  try {
    const code = String(req.body.code || '').trim();
    const purpose = String(req.body.purpose || '').trim();
    if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: '৬ সংখ্যার সঠিক কোড লিখুন' });

    const now = Math.floor(Date.now() / 1000);
    const row = await get(
      'SELECT * FROM google_security_codes WHERE restaurant_id = ? AND code = ? AND used = 0 AND expires_at >= ? ORDER BY id DESC LIMIT 1',
      [req.restaurant.id, code, now]
    );
    if (!row) return res.status(400).json({ error: 'ভুল বা মেয়াদোত্তীর্ণ কোড। আবার কোড পাঠান।' });

    let nextName = req.restaurant.name;
    let nextPhone = req.restaurant.phone;
    let nextPassHash = req.restaurant.password_hash;

    if (purpose === 'password' || req.body.new_password) {
      const pw = String(req.body.new_password || '');
      if (pw.length < 6) return res.status(400).json({ error: 'নতুন পাসওয়ার্ড অন্তত ৬ অক্ষরের হতে হবে' });
      nextPassHash = hashPassword(pw);
    }
    if (purpose === 'restaurant_name' || typeof req.body.new_restaurant_name === 'string') {
      const nm = String(req.body.new_restaurant_name || '').trim();
      if (!nm) return res.status(400).json({ error: 'নতুন রেস্টুরেন্টের নাম লিখুন' });
      nextName = nm;
    }
    if (purpose === 'restaurant_phone' || typeof req.body.new_restaurant_phone === 'string') {
      const ph = String(req.body.new_restaurant_phone || '').trim();
      if (!ph) return res.status(400).json({ error: 'নতুন রেস্টুরেন্টের নম্বর লিখুন' });
      nextPhone = ph;
    }

    await run('UPDATE restaurants SET name = ?, phone = ?, password_hash = ? WHERE id = ?', [nextName, nextPhone, nextPassHash, req.restaurant.id]);
    await run('UPDATE google_security_codes SET used = 1 WHERE id = ?', [row.id]);
    invalidateMenuCache(req.restaurant.slug);
    const updated = await get('SELECT * FROM restaurants WHERE id = ?', [req.restaurant.id]);
    broadcastLive(req.restaurant.slug, 'menu', { ts: Date.now() });
    res.json({ ok: true, message: 'Google কোড যাচাই হয়েছে এবং তথ্য সফলভাবে আপডেট হয়েছে!', restaurant: formatRestaurantAdmin(updated) });
  } catch (_) {
    res.status(500).json({ error: 'আপডেট করতে সমস্যা হয়েছে' });
  }
});

app.post('/api/logout', authAdmin, async (req, res) => {
  await run('DELETE FROM sessions WHERE token = ?', [req.adminToken]);
  res.json({ ok: true });
});

app.get('/api/admin/profile', authAdmin, async (req, res) => {
  res.json(formatRestaurantAdmin(req.restaurant));
});

app.put('/api/admin/profile', authAdmin, async (req, res) => {
  try {
    const currentSettings = mergeSettings(req.restaurant.settings_json);
    const incomingSettings = req.body.settings && typeof req.body.settings === 'object' ? req.body.settings : {};
    const mergedSettings = {
      ...currentSettings,
      ...incomingSettings,
      help_guide: { ...currentSettings.help_guide, ...(incomingSettings.help_guide || {}) }
    };
    if (!THEME_CATALOG.some((t) => t.id === mergedSettings.theme_id)) mergedSettings.theme_id = currentSettings.theme_id;

    const name = typeof req.body.name === 'string' && req.body.name.trim() ? req.body.name.trim() : req.restaurant.name;
    const address = typeof req.body.address === 'string' ? req.body.address.trim() : req.restaurant.address;
    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : (mergedSettings.whatsapp_phone || req.restaurant.phone);
    const tagline = typeof req.body.tagline === 'string' ? req.body.tagline.trim() : req.restaurant.tagline;

    await run('UPDATE restaurants SET name = ?, address = ?, phone = ?, tagline = ?, settings_json = ? WHERE id = ?', [name, address, phone, tagline, JSON.stringify(mergedSettings), req.restaurant.id]);
    invalidateMenuCache(req.restaurant.slug);
    const updated = await get('SELECT * FROM restaurants WHERE id = ?', [req.restaurant.id]);
    broadcastLive(req.restaurant.slug, 'menu', { ts: Date.now() });
    res.json({ restaurant: formatRestaurantAdmin(updated) });
  } catch (_) {
    res.status(500).json({ error: 'প্রোফাইল সেভ করতে সমস্যা হয়েছে' });
  }
});

app.get('/api/menu', async (req, res) => {
  try {
    const slug = String(req.query.r || 'demo').trim().toLowerCase();
    const cached = menuCache.get(slug);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json(cached.payload);
    }

    const rest = await get('SELECT * FROM restaurants WHERE slug = ?', [slug]) || await get('SELECT * FROM restaurants WHERE slug = ?', ['demo']);
    if (!rest) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });

    const categories = await all('SELECT id, name, sort_order FROM categories WHERE restaurant_id = ? ORDER BY sort_order ASC, id ASC', [rest.id]);
    const items = await all('SELECT * FROM menu_items WHERE restaurant_id = ? AND available = 1 ORDER BY id DESC', [rest.id]);
    const reviews = await all('SELECT id, rating, customer_name, comment, created_at FROM reviews WHERE restaurant_id = ? ORDER BY id DESC LIMIT 50', [rest.id]);

    const payload = {
      restaurant: formatRestaurantPublic(rest),
      themes: THEME_CATALOG,
      categories,
      items,
      reviews,
      latest_review: reviews[0] || null
    };
    menuCache.set(slug, { expiresAt: Date.now() + MENU_CACHE_TTL_MS, payload });
    res.json(payload);
  } catch (_) {
    res.status(500).json({ error: 'মেনু লোড করতে সমস্যা হয়েছে' });
  }
});

app.get('/api/admin/categories', authAdmin, async (req, res) => {
  const rows = await all('SELECT id, name, sort_order FROM categories WHERE restaurant_id = ? ORDER BY sort_order ASC, id ASC', [req.restaurant.id]);
  res.json(rows);
});

app.post('/api/admin/categories', authAdmin, async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'ক্যাটাগরির নাম লিখুন' });
  try {
    const ins = await run('INSERT INTO categories (restaurant_id, name, sort_order) VALUES (?, ?, 99)', [req.restaurant.id, name]);
    invalidateMenuCache(req.restaurant.slug);
    broadcastLive(req.restaurant.slug, 'menu', { ts: Date.now() });
    res.status(201).json({ id: ins.id, name });
  } catch (_) {
    res.status(409).json({ error: 'এই ক্যাটাগরি ইতিমধ্যে আছে' });
  }
});

app.delete('/api/admin/categories/:id', authAdmin, async (req, res) => {
  await run('DELETE FROM categories WHERE id = ? AND restaurant_id = ?', [req.params.id, req.restaurant.id]);
  invalidateMenuCache(req.restaurant.slug);
  broadcastLive(req.restaurant.slug, 'menu', { ts: Date.now() });
  res.json({ ok: true });
});

app.get('/api/admin/menu', authAdmin, async (req, res) => {
  const rows = await all('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY id DESC', [req.restaurant.id]);
  res.json(rows);
});

app.post('/api/admin/menu', authAdmin, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const price = Number(req.body.price);
  const category = String(req.body.category || 'Biryani').trim() || 'Biryani';
  const description = String(req.body.description || '').trim();
  const mediaType = req.body.media_type === 'video' ? 'video' : 'image';
  const mediaUrl = String(req.body.media_url || '').trim();
  const available = req.body.available === false ? 0 : 1;

  if (!name || !Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'খাবারের নাম এবং সঠিক দাম লিখুন' });
  await run('INSERT OR IGNORE INTO categories (restaurant_id, name, sort_order) VALUES (?, ?, 99)', [req.restaurant.id, category]);
  const ins = await run(
    'INSERT INTO menu_items (restaurant_id, name, price, category, description, media_type, media_url, available) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [req.restaurant.id, name, price, category, description, mediaType, mediaUrl, available]
  );
  invalidateMenuCache(req.restaurant.slug);
  broadcastLive(req.restaurant.slug, 'menu', { ts: Date.now() });
  res.status(201).json({ id: ins.id });
});

app.put('/api/admin/menu/:id', authAdmin, async (req, res) => {
  const existing = await get('SELECT * FROM menu_items WHERE id = ? AND restaurant_id = ?', [req.params.id, req.restaurant.id]);
  if (!existing) return res.status(404).json({ error: 'আইটেম পাওয়া যায়নি' });

  const name = String(req.body.name || existing.name).trim();
  const price = Number.isFinite(Number(req.body.price)) && Number(req.body.price) > 0 ? Number(req.body.price) : existing.price;
  const category = String(req.body.category || existing.category).trim();
  const description = typeof req.body.description === 'string' ? req.body.description.trim() : existing.description;
  const mediaType = req.body.media_type === 'video' ? 'video' : (req.body.media_type === 'image' ? 'image' : existing.media_type);
  const mediaUrl = typeof req.body.media_url === 'string' ? req.body.media_url.trim() : existing.media_url;
  const available = typeof req.body.available === 'boolean' ? (req.body.available ? 1 : 0) : existing.available;

  await run('INSERT OR IGNORE INTO categories (restaurant_id, name, sort_order) VALUES (?, ?, 99)', [req.restaurant.id, category]);
  await run(
    'UPDATE menu_items SET name = ?, price = ?, category = ?, description = ?, media_type = ?, media_url = ?, available = ? WHERE id = ? AND restaurant_id = ?',
    [name, price, category, description, mediaType, mediaUrl, available, existing.id, req.restaurant.id]
  );
  invalidateMenuCache(req.restaurant.slug);
  broadcastLive(req.restaurant.slug, 'menu', { ts: Date.now() });
  res.json({ ok: true });
});

app.delete('/api/admin/menu/:id', authAdmin, async (req, res) => {
  await run('DELETE FROM menu_items WHERE id = ? AND restaurant_id = ?', [req.params.id, req.restaurant.id]);
  invalidateMenuCache(req.restaurant.slug);
  broadcastLive(req.restaurant.slug, 'menu', { ts: Date.now() });
  res.json({ ok: true });
});

app.post('/api/otp/send', async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const sessionKey = String(req.body.session_key || '').trim();
  if (phone.length < 7 || !sessionKey) return res.status(400).json({ error: 'সঠিক মোবাইল নম্বর দিন' });
  const otpCode = generateCode6();
  const expiresAt = Math.floor(Date.now() / 1000) + 300;
  await run('INSERT INTO phone_otps (session_key, phone, otp_code, verified, expires_at) VALUES (?, ?, ?, 0, ?)', [sessionKey, phone, otpCode, expiresAt]);
  console.log(`[SMS OTP] Phone: ${phone} | Code: ${otpCode}`);
  res.json({ ok: true, message: 'SMS পাঠানো হয়েছে' });
});

app.post('/api/otp/verify', async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const otp = String(req.body.otp || '').trim();
  const sessionKey = String(req.body.session_key || '').trim();
  const now = Math.floor(Date.now() / 1000);
  const row = await get(
    'SELECT * FROM phone_otps WHERE session_key = ? AND phone = ? AND otp_code = ? AND expires_at >= ? ORDER BY id DESC LIMIT 1',
    [sessionKey, phone, otp, now]
  );
  if (!row) return res.status(400).json({ error: 'ভুল বা মেয়াদোত্তীর্ণ OTP' });
  await run('UPDATE phone_otps SET verified = 1 WHERE id = ?', [row.id]);
  res.json({ ok: true });
});

app.post('/api/order', async (req, res) => {
  try {
    const slug = String(req.body.restaurant || 'demo').trim().toLowerCase();
    const rest = await get('SELECT * FROM restaurants WHERE slug = ?', [slug]) || await get('SELECT * FROM restaurants WHERE slug = ?', ['demo']);
    if (!rest) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });

    const sub = computeEffectiveSubscription(rest);
    if (!sub.can_accept_orders) {
      return res.status(402).json({ error: 'এই রেস্টুরেন্টের সাবস্ক্রিপশনের মেয়াদ শেষ হয়েছে। পুরোনো মেনু/অর্ডার محفوظ আছে, তবে নতুন অর্ডার সাময়িক বন্ধ।' });
    }

    const cfg = mergeSettings(rest.settings_json);
    if (cfg.accept_orders === false) return res.status(400).json({ error: 'এই রেস্টুরেন্টে বর্তমানে অর্ডার গ্রহণ সাময়িক বন্ধ আছে' });

    const orderType = ['dine-in', 'parcel', 'booking'].includes(req.body.order_type) ? req.body.order_type : 'dine-in';
    const tableNo = Number(req.body.table) || 0;
    const customerName = String(req.body.customer_name || '').trim();
    const customerPhone = orderType === 'dine-in' ? '' : String(req.body.customer_phone || '').trim();
    const deliveryAddress = orderType === 'parcel' ? String(req.body.delivery_address || '').trim() : '';
    const note = String(req.body.note || '').trim();
    const sessionKey = String(req.body.session_key || '').trim();
    const reqItems = Array.isArray(req.body.items) ? req.body.items : [];

    if (orderType === 'parcel' && (!customerName || !customerPhone)) return res.status(400).json({ error: 'পার্সেলের জন্য নাম ও মোবাইল নম্বর দিন' });

    const resolvedItems = [];
    let subtotal = 0;
    for (const rItem of reqItems) {
      const qty = Math.max(0, parseInt(rItem.qty, 10) || 0);
      if (qty <= 0) continue;
      const dbItem = await get('SELECT id, name, price FROM menu_items WHERE id = ? AND restaurant_id = ?', [rItem.id, rest.id]);
      if (dbItem) {
        resolvedItems.push({ id: dbItem.id, name: dbItem.name, price: Number(dbItem.price), qty });
        subtotal += Number(dbItem.price) * qty;
      }
    }

    if (resolvedItems.length === 0) return res.status(400).json({ error: 'অন্তত একটি খাবার নির্বাচন করুন' });

    const deliveryCharge = (orderType === 'parcel' && resolvedItems.length > 0) ? (Number(cfg.delivery_charge) || 0) : 0;
    const total = Math.round((subtotal + deliveryCharge) * 100) / 100;
    const now = Math.floor(Date.now() / 1000);

    const ins = await run(
      `INSERT INTO orders (restaurant_id, order_type, table_no, customer_name, customer_phone, delivery_address, delivery_eta, booking_date, booking_time, guests, note, session_key, items_json, subtotal, delivery_charge, total, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', '', '', 1, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [rest.id, orderType, tableNo, customerName, customerPhone, deliveryAddress, note, sessionKey, JSON.stringify(resolvedItems), subtotal, deliveryCharge, total, now]
    );

    broadcastLive(rest.slug, 'orders', { id: ins.id, status: 'pending' });
    res.status(201).json({ id: ins.id, subtotal, delivery_charge: deliveryCharge, total });
  } catch (_) {
    res.status(500).json({ error: 'অর্ডার সাবমিট করতে সমস্যা হয়েছে' });
  }
});

app.get('/api/my-orders', async (req, res) => {
  try {
    const slug = String(req.query.r || 'demo').trim().toLowerCase();
    const sk = String(req.query.sk || '').trim();
    const rest = await get('SELECT id FROM restaurants WHERE slug = ?', [slug]);
    if (!rest || !sk) return res.json([]);
    const nowUnix = Math.floor(Date.now() / 1000);
    const rows = await all('SELECT * FROM orders WHERE restaurant_id = ? AND session_key = ? ORDER BY id DESC LIMIT 30', [rest.id, sk]);
    res.json(rows.map((o) => ({ ...o, items: safeJsonParse(o.items_json, []), created_unix: o.created_at, now_unix: nowUnix })));
  } catch (_) {
    res.json([]);
  }
});

app.post('/api/my-orders/:id/cancel-item', async (req, res) => {
  try {
    const slug = String(req.body.restaurant || 'demo').trim().toLowerCase();
    const sessionKey = String(req.body.session_key || '').trim();
    const itemIndex = Number(req.body.item_index);
    const rest = await get('SELECT * FROM restaurants WHERE slug = ?', [slug]);
    if (!rest) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });

    const order = await get('SELECT * FROM orders WHERE id = ? AND restaurant_id = ? AND session_key = ?', [req.params.id, rest.id, sessionKey]);
    if (!order) return res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি' });

    const nowUnix = Math.floor(Date.now() / 1000);
    if (nowUnix - Number(order.created_at) > 120) return res.status(400).json({ error: '২ মিনিট পার হয়ে যাওয়ায় ক্যান্সেল করা যাবে না' });
    if (order.status === 'cancelled' || order.status === 'done') return res.status(400).json({ error: 'এই অর্ডার ইতিমধ্যে সম্পন্ন বা বাতিল হয়েছে' });

    const cfg = mergeSettings(rest.settings_json);
    let items = safeJsonParse(order.items_json, []);

    if (itemIndex < 0 || !Array.isArray(items) || items.length <= 1) {
      await run("UPDATE orders SET items_json = '[]', subtotal = 0, delivery_charge = 0, total = 0, status = 'cancelled' WHERE id = ?", [order.id]);
      broadcastLive(rest.slug, 'orders', { id: order.id, status: 'cancelled' });
      return res.json({ ok: true, cancelled_all: true });
    }

    items.splice(itemIndex, 1);
    const subtotal = items.reduce((sum, it) => sum + (Number(it.price) || 0) * (Number(it.qty) || 1), 0);
    const deliveryCharge = (order.order_type === 'parcel' && items.length > 0) ? (Number(cfg.delivery_charge) || 0) : 0;
    const total = Math.round((subtotal + deliveryCharge) * 100) / 100;

    await run('UPDATE orders SET items_json = ?, subtotal = ?, delivery_charge = ?, total = ? WHERE id = ?', [JSON.stringify(items), subtotal, deliveryCharge, total, order.id]);
    broadcastLive(rest.slug, 'orders', { id: order.id, total });
    res.json({ ok: true, cancelled_all: false, total });
  } catch (_) {
    res.status(500).json({ error: 'ক্যান্সেল করতে সমস্যা হয়েছে' });
  }
});

app.get('/api/orders', authAdmin, async (req, res) => {
  const rows = await all('SELECT * FROM orders WHERE restaurant_id = ? ORDER BY id DESC LIMIT 100', [req.restaurant.id]);
  res.json(rows.map((o) => ({ ...o, items: safeJsonParse(o.items_json, []) })));
});

app.patch('/api/order/:id', authAdmin, async (req, res) => {
  const existing = await get('SELECT * FROM orders WHERE id = ? AND restaurant_id = ?', [req.params.id, req.restaurant.id]);
  if (!existing) return res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি' });
  const status = typeof req.body.status === 'string' && req.body.status.trim() ? req.body.status.trim() : existing.status;
  const deliveryEta = typeof req.body.delivery_eta === 'string' ? req.body.delivery_eta.trim() : existing.delivery_eta;
  await run('UPDATE orders SET status = ?, delivery_eta = ? WHERE id = ? AND restaurant_id = ?', [status, deliveryEta, existing.id, req.restaurant.id]);
  broadcastLive(req.restaurant.slug, 'orders', { id: existing.id, status });
  res.json({ ok: true });
});

app.get('/api/reviews', async (req, res) => {
  const slug = String(req.query.r || 'demo').trim().toLowerCase();
  const rest = await get('SELECT id FROM restaurants WHERE slug = ?', [slug]);
  if (!rest) return res.json([]);
  const rows = await all('SELECT id, rating, customer_name, comment, created_at FROM reviews WHERE restaurant_id = ? ORDER BY id DESC LIMIT 100', [rest.id]);
  res.json(rows);
});

app.post('/api/reviews', async (req, res) => {
  const slug = String(req.body.restaurant || 'demo').trim().toLowerCase();
  const rest = await get('SELECT id, slug FROM restaurants WHERE slug = ?', [slug]) || await get('SELECT id, slug FROM restaurants WHERE slug = ?', ['demo']);
  if (!rest) return res.status(404).json({ error: 'রেস্টুরেন্ট পাওয়া যায়নি' });

  const rating = Math.min(5, Math.max(1, parseInt(req.body.rating, 10) || 5));
  const customerName = String(req.body.customer_name || '').trim();
  const comment = String(req.body.comment || '').trim();
  if (!customerName || !comment) return res.status(400).json({ error: 'নাম ও মন্তব্য দিন' });

  const now = Math.floor(Date.now() / 1000);
  const ins = await run('INSERT INTO reviews (restaurant_id, rating, customer_name, comment, created_at) VALUES (?, ?, ?, ?, ?)', [rest.id, rating, customerName, comment, now]);
  invalidateMenuCache(rest.slug);
  broadcastLive(rest.slug, 'reviews', { id: ins.id });
  res.status(201).json({ id: ins.id });
});

app.get('/', (req, res) => res.json({ status: 'ok', service: 'qr-restaurant-saas-backend', themes: THEME_CATALOG.length, plans: Object.keys(SAAS_PLANS) }));

process.on('unhandledRejection', (err) => console.error('Unhandled Rejection:', err));
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));

initDb().then(() => app.listen(PORT, () => console.log(`Server running on port ${PORT}`)));
