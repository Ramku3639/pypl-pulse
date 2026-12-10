# PyPI Pulse

Live download statistics for any Python package on PyPI, in the spirit of pepy.tech, with a blue and white theme and these extras:

- **PyPI rank** (top right, like ClickPy): the package's position among all PyPI packages for the selected time range, plus its percentile.
- **Downloads by country**: a world map and the top 10 countries with their share.
- **What it does / Who benefits**: a plain-language summary taken from the package's PyPI description, plus the audiences and use cases that benefit from it, built from its classifiers, keywords and description.
- **Downloads chart with a time-range dropdown**: Last 24 hours, Last week, Last month, Last year, Since creation. The tiles, country map, version table and rank all follow the dropdown.
- **Who it's for & what it saves**: for each type of user, what they can do with the package, what they'd otherwise build themselves, and the estimated hours saved, turned into money with an hourly rate the visitor can change. "What they can do" and the use cases come from the package's own README; the hours are typical ranges for that kind of package, and the page says so.
- Top versions, all-time total, previous-period comparison, a downloads badge for READMEs, and package search with suggestions.

## Run it

You need Node.js 18 or newer. There is nothing to install.

```bash
cd pypi-pulse
node server.js
# open http://localhost:3000
```

Pages: `/` (search and top packages) and `/package/<name>` (for example `/package/requests?period=year`). Links in pepy style, `/project/<name>`, also work.

## How "live" works

pepy.tech and pypistats.org rebuild their numbers from a daily batch job and serve cached results, so they can be a day or more behind. PyPI Pulse doesn't store or pre-compute anything:

1. **Every request queries the source directly.** The server asks ClickHouse's public PyPI dataset (the same one ClickPy uses) each time. There's only a 30-second cache so that many open tabs don't send the same query over and over. Set `CACHE_SECONDS=0` to turn it off.
2. **Open pages refresh themselves every 60 seconds.** Numbers count up and flash when they change, and the rank updates when a new day of data arrives.

Download counts come from PyPI's public download log, which ClickHouse copies once a day. Daily totals are therefore complete through the previous day (UTC), and "Last 24 hours" shows the latest complete day.

## Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `CACHE_SECONDS` | `30` | Combines identical requests; `0` disables the cache |
| `CLICKHOUSE_URL` | `https://sql-clickhouse.clickhouse.com` | ClickHouse endpoint |
| `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD` | `play` / empty | Public read-only user |

## API

| Endpoint | Returns |
|---|---|
| `GET /api/package/<name>?period=day\|week\|month\|year\|all` | totals, chart series, countries, versions, metadata, who-benefits |
| `GET /api/rank/<name>?period=…` | `{rank, total, percentile}` |
| `GET /api/insights/<name>` | audiences, what they can do, typical hours saved |
| `GET /api/search?q=<prefix>` | package suggestions |
| `GET /api/top` | top 20 packages over the last 30 days |
| `GET /api/status` | latest complete date |
| `GET /badge/<name>` | SVG downloads badge |

## Project layout

```
server.js            request handler + local HTTP server, routing, period windows, cache
api/handler.js       Vercel serverless entry point (uses server.js)
vercel.json          Vercel config: static site from public/, rewrites to the function
src/clickhouse.js    all SQL (daily data, countries, versions, rank)
src/pypi.js          PyPI JSON metadata, README summary and features, who-benefits rules
src/insights.js      who it's for & what it saves: README features + typical hour ranges
public/              single-page UI (index.html, app.css, app.js), bundled Chart.js, d3, topojson and world map
```

## Deploying for free

### Vercel (recommended)

The project is ready for Vercel as-is: `vercel.json` serves `public/` as the website and runs `api/handler.js` as a serverless function for `/api/*` and `/badge/*`. Nothing to build.

1. Put this folder in a new GitHub repository (for example `pypi-pulse`).
2. Sign in at https://vercel.com with GitHub → **Add New… → Project** → import the repository.
3. Leave every setting as it is (Framework Preset: **Other**) and click **Deploy**.
4. After about a minute you get a public address such as `https://pypi-pulse.vercel.app`.

Every later `git push` redeploys automatically. Without GitHub, you can instead run `npx vercel` inside this folder.

The free Hobby plan is for personal, non-commercial use.

### Render (runs `node server.js` unchanged)

New → **Web Service** → connect the repository → Build command: *(empty)* → Start command: `node server.js` → Instance type **Free**. The free tier sleeps after 15 minutes without visitors, so the first visit after that takes 30–60 seconds.

### Docker / any VM

```bash
docker build -t pypi-pulse . && docker run -p 3000:3000 pypi-pulse
```
