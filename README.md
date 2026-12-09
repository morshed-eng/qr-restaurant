# QR Restaurant Ordering System (multi-restaurant / SaaS-style)

```
backend/   -> Node.js + Express + SQLite  (deploy on Render)
docs/      -> index.html (customer) + admin.html (owner)  (deploy on GitHub Pages)
```

Each restaurant has its own ID (slug), password, menu and orders. One backend serves many restaurants.
Customer link: `index.html?r=<restaurant-id>&table=<number>`

## 1. Run locally
```
cd backend && npm install && npm start      # http://localhost:3000
```
First run creates the tables and a demo restaurant: ID `demo`, password `demo123`.
Set `const API = 'http://localhost:3000'` in both HTML files to test locally.

## 2. Deploy backend on Render
1. Push this project to a GitHub repo.
2. Render -> New -> Web Service -> pick the repo.
3. Root Directory: `backend`  | Build: `npm install`  | Start: `npm start`
4. Environment variables:
   - `FRONTEND_ORIGIN` = `https://YOURNAME.github.io` (no trailing slash, no path)
   - `SIGNUP_CODE` = any secret (optional; if set, new restaurants must enter it)
   - `DB_PATH` = `/data/restaurant.db` (only if you add a Persistent Disk mounted at `/data`)
5. Copy your URL, e.g. `https://my-app.onrender.com`.

**Important:** Render's free plan has an *ephemeral disk* — the SQLite file is wiped on every redeploy/restart,
and the service sleeps after ~15 min idle (first request takes ~30s). For real customers, add a
Persistent Disk (paid) or move to Postgres/Turso.

## 3. Deploy frontend on GitHub Pages
1. In `docs/index.html` and `docs/admin.html`, replace `https://YOUR-APP.onrender.com` with your Render URL.
2. Commit + push.
3. GitHub repo -> Settings -> Pages -> Source: *Deploy from a branch* -> `main` / `/docs` -> Save.
4. Your site: `https://YOURNAME.github.io/REPO/` (admin at `/admin.html`).

## 4. Generate QR codes
```
cd backend
node generate.js demo 10 https://YOURNAME.github.io/REPO
```
PNG files for tables 1-10 appear in `backend/qrcodes/`. Print and place them on the tables.

## 5. Daily use (restaurant owner)
- Open `admin.html`, log in -> **অর্ডার** (auto-refresh 10s, mark Done), **মেনু ম্যানেজ** (add / edit / hide / delete items), **QR লিংক**.
- New restaurant: "নতুন রেস্টুরেন্ট খুলুন" on the login screen, then generate QR codes with its ID.

## API summary
| Method | Path | Auth |
|---|---|---|
| GET | `/api/menu?r=slug` | public |
| POST | `/api/order` `{restaurant, table, items:[{id,qty}]}` | public (total is calculated by the server) |
| GET | `/api/orders` | owner |
| PATCH | `/api/order/:id` `{status:"done"}` | owner |
| GET/POST/PUT/DELETE | `/api/admin/menu[/:id]` | owner |
| POST | `/api/signup`, `/api/login` | public |
