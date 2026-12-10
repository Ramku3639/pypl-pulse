// PyPI Pulse — live PyPI download statistics.
// Zero dependencies. Node 18+.   Run:  node server.js   then open http://localhost:3000
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
loadDotEnv(); // before the modules below read their settings
const ch = require('./src/clickhouse');
const { fetchMeta } = require('./src/pypi');
const insights = require('./src/insights');

const PORT = Number(process.env.PORT || 3000);
// Short cache only to collapse identical requests from many open tabs. Set to 0 to disable.
const CACHE_SECONDS = Number(process.env.CACHE_SECONDS ?? 30);
const PUBLIC = path.join(__dirname, 'public');

// ---------- tiny cache (dedupes in-flight requests too) ----------
const cache = new Map();
function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() < hit.exp) return hit.p;
  const p = fn();
  cache.set(key, { p, exp: Date.now() + ttl * 1000 });
  p.catch(() => cache.delete(key));
  return p;
}

// ---------- helpers ----------
const normalize = (n) => String(n || '').trim().toLowerCase().replace(/[-_.]+/g, '-');
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const num = (v) => Number(v || 0);

async function latestDate() {
  return cached('latest', Math.max(CACHE_SECONDS, 60), async () => (await ch.query(ch.SQL.latestDate))[0].d);
}

// period -> { start, end, bucket, prevStart, prevEnd, label }
function windowFor(period, end, firstDate) {
  switch (period) {
    case 'day': return { start: end, end, bucket: 'day', prevStart: addDays(end, -1), prevEnd: addDays(end, -1) };
    case 'week': return { start: addDays(end, -6), end, bucket: 'day', prevStart: addDays(end, -13), prevEnd: addDays(end, -7) };
    case 'month': return { start: addDays(end, -29), end, bucket: 'day', prevStart: addDays(end, -59), prevEnd: addDays(end, -30) };
    case 'year': return { start: addDays(end, -364), end, bucket: 'week', prevStart: addDays(end, -729), prevEnd: addDays(end, -365) };
    case 'all': return { start: firstDate || '2016-01-01', end, bucket: 'month', prevStart: null, prevEnd: null };
    default: return null;
  }
}

// ---------- API handlers ----------
async function apiStatus() {
  return { latestDate: await latestDate(), serverTime: new Date().toISOString(), cacheSeconds: CACHE_SECONDS };
}

async function apiSearch(q) {
  q = normalize(q);
  if (!q) return [];
  const rows = await cached(`s:${q}`, 300, () => ch.query(ch.SQL.search, { q: `${q}%` }));
  return rows.map((r) => ({ name: r.project, total: num(r.v) }));
}

async function apiTop() {
  const end = await latestDate();
  const rows = await cached(`top:${end}`, 1800, () => ch.query(ch.SQL.top, { end }));
  return { end, packages: rows.map((r) => ({ name: r.project, v: num(r.v) })) };
}

async function apiPackage(name, period) {
  const p = normalize(name);
  const end = await latestDate();
  const key = `pkg:${p}:${period}:${end}`;
  return cached(key, CACHE_SECONDS, async () => {
    const [meta, range] = await Promise.all([
      cached(`meta:${p}`, 600, () => fetchMeta(p)).catch(() => null),
      ch.query(ch.SQL.firstDate, { p }),
    ]);
    const firstDate = range[0] && range[0].first !== '1970-01-01' ? range[0].first : null;
    if (!meta && !firstDate) return { notFound: true, name: p };

    const w = windowFor(period, end, firstDate);
    const params = { p, start: w.start, end: w.end };

    // For the 24h view the chart shows the last 14 days so the latest day has context.
    // The yearly view is bucketed by week, so start the chart on a Monday to avoid a partial first bar.
    const seriesParams = period === 'day' ? { p, start: addDays(end, -13), end }
      : period === 'year' ? { p, start: addDays(w.start, -((new Date(w.start + 'T00:00:00Z').getUTCDay() + 6) % 7)), end }
      : params;

    const [total, quick, series, prev, countries, versions] = await Promise.all([
      ch.query(ch.SQL.total, { p }),
      ch.query(ch.SQL.quickTotals, { p, end }),
      ch.query(ch.SQL.series(w.bucket), seriesParams),
      w.prevStart ? ch.query(ch.SQL.sumRange, { p, start: w.prevStart, end: w.prevEnd }) : Promise.resolve(null),
      ch.query(ch.SQL.countries, params),
      ch.query(ch.SQL.versions, params),
    ]);

    const periodTotal = period === 'day' ? num(quick[0].day)
      : period === 'week' ? num(quick[0].week)
      : period === 'month' ? num(quick[0].month)
      : period === 'year' ? num(quick[0].year)
      : num(total[0].v);

    const seriesOut = fillGaps(series.map((r) => ({ t: r.t, v: num(r.v) })), w.bucket, period === 'day' ? addDays(end, -13) : w.start, end);
    const countriesOut = countries.map((r) => ({ code: r.code || '', name: r.name || r.code || 'Unknown', v: num(r.v) })).filter((c) => c.v > 0);

    return {
      name: p,
      meta,
      period,
      window: { start: w.start, end: w.end, prevStart: w.prevStart, prevEnd: w.prevEnd },
      latestDate: end,
      firstDate,
      totals: {
        allTime: num(total[0].v),
        period: periodTotal,
        previous: prev ? num(prev[0].v) : null,
        lastDay: num(quick[0].day), lastWeek: num(quick[0].week), lastMonth: num(quick[0].month), lastYear: num(quick[0].year),
      },
      granularity: w.bucket,
      series: seriesOut,
      countries: countriesOut,
      versions: versions.map((r) => ({ version: r.version, v: num(r.v) })),
      fetchedAt: new Date().toISOString(),
    };
  });
}

function fillGaps(rows, bucket, start, end) {
  if (bucket !== 'day') return rows;
  const m = new Map(rows.map((r) => [r.t, r.v]));
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push({ t: d, v: m.get(d) || 0 });
  return out;
}

async function apiRank(name, period) {
  const p = normalize(name);
  const end = await latestDate();
  return cached(`rank:${p}:${period}:${end}`, 600, async () => {
    let rows;
    if (period === 'all') rows = await ch.query(ch.SQL.rankAll, { p });
    else {
      const w = windowFor(period, end, null);
      rows = await ch.query(ch.SQL.rankRange, { p, start: w.start, end: w.end });
    }
    const r = rows[0];
    const rank = num(r.rank), total = num(r.total);
    return { period, rank: num(r.downloads) > 0 ? rank : null, total, percentile: total ? (rank / total) * 100 : null };
  });
}

async function badge(name) {
  const p = normalize(name);
  const rows = await cached(`badge:${p}`, 600, () => ch.query(ch.SQL.total, { p }));
  const label = 'downloads', value = compact(num(rows[0].v));
  const w1 = 6.5 * label.length + 12, w2 = 7 * value.length + 12;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w1 + w2}" height="20" role="img" aria-label="${label}: ${value}">
<linearGradient id="g" x2="0" y2="100%"><stop offset="0" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-opacity=".12"/></linearGradient>
<clipPath id="r"><rect width="${w1 + w2}" height="20" rx="3" fill="#fff"/></clipPath>
<g clip-path="url(#r)"><rect width="${w1}" height="20" fill="#0b2a5b"/><rect x="${w1}" width="${w2}" height="20" fill="#1d62d6"/><rect width="${w1 + w2}" height="20" fill="url(#g)"/></g>
<g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">
<text x="${w1 / 2}" y="14">${label}</text><text x="${w1 + w2 / 2}" y="14">${value}</text></g></svg>`;
}
function compact(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
  return String(n);
}

// ---------- HTTP ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const PERIODS = new Set(['day', 'week', 'month', 'year', 'all']);

// One request handler for both ways of running:
//  - locally / on Render etc.: `node server.js` starts an HTTP server with it (and serves public/ too)
//  - on Vercel: api/handler.js exports it as a serverless function; Vercel serves public/ itself
//    and its rewrites pass the original path in ?__p= (see vercel.json).
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  if (url.searchParams.has('__p')) { url.pathname = url.searchParams.get('__p'); url.searchParams.delete('__p'); }
  const send = (code, body, type = 'application/json; charset=utf-8', extra = {}) => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  try {
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const period = PERIODS.has(url.searchParams.get('period')) ? url.searchParams.get('period') : 'month';
    if (parts[0] === 'api') {
      if (parts[1] === 'status') return send(200, await apiStatus());
      if (parts[1] === 'search') return send(200, await apiSearch(url.searchParams.get('q')));
      if (parts[1] === 'top') return send(200, await apiTop());
      if (parts[1] === 'package' && parts[2]) {
        const data = await apiPackage(parts[2], period);
        return send(data.notFound ? 404 : 200, data);
      }
      if (parts[1] === 'rank' && parts[2]) return send(200, await apiRank(parts[2], period));
      if (parts[1] === 'insights' && parts[2]) {
        const p = normalize(parts[2]);
        const data = await insights.getInsights(p, (n) => cached(`meta:${n}`, 600, () => fetchMeta(n)));
        if (!data) return send(404, { notFound: true, name: p });
        // Estimates change only with a new release, so let Vercel's CDN keep them for a day.
        return send(200, data, undefined, { 'cache-control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400' });
      }
      return send(404, { error: 'Unknown endpoint' });
    }
    if (parts[0] === 'badge' && parts[1]) return send(200, await badge(parts[1].replace(/\.svg$/, '')), 'image/svg+xml', { 'cache-control': 'max-age=600' });

    // static files; everything else falls back to the single-page app
    const file = path.join(__dirname, 'public', path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (file.startsWith(PUBLIC) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return send(200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream', { 'cache-control': 'max-age=300' });
    }
    return send(200, fs.readFileSync(path.join(__dirname, 'public', 'index.html')), TYPES['.html']);
  } catch (e) {
    console.error(e);
    return send(502, { error: e.message });
  }
}

// Export the handler itself: Vercel may run server.js directly as the site's function
// (it auto-detects a root server.js), or through api/handler.js. Both need a (req, res) function.
module.exports = handle;
module.exports.handle = handle;

if (require.main === module) http.createServer(handle).listen(PORT, () => {
  console.log(`PyPI Pulse running at http://localhost:${PORT}`);
});

function loadDotEnv() {
  const f = path.join(__dirname, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
