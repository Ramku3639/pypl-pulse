// ClickHouse client for the public PyPI dataset (the same one ClickPy uses).
// No caching layer lives here: every call goes straight to the database.
'use strict';

const CH_URL = process.env.CLICKHOUSE_URL || 'https://sql-clickhouse.clickhouse.com';
const CH_USER = process.env.CLICKHOUSE_USER || 'play';
const CH_PASSWORD = process.env.CLICKHOUSE_PASSWORD || '';
const DB = process.env.PYPI_DATABASE || 'pypi';

async function query(sql, params = {}) {
  const url = new URL(CH_URL);
  url.searchParams.set('user', CH_USER);
  if (CH_PASSWORD) url.searchParams.set('password', CH_PASSWORD);
  url.searchParams.set('default_format', 'JSON');
  // 64-bit counts arrive as JSON strings (the public server is read-only, so the format can't be changed); callers use Number().
  for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, String(v));
  const res = await fetch(url, { method: 'POST', body: sql, signal: AbortSignal.timeout(60000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text).data;
}

// ---- SQL ---------------------------------------------------------------
// Every statement takes the package through {p:String} and dates through {start:Date}/{end:Date}.

const SQL = {
  latestDate: `SELECT toString(max(date)) AS d FROM ${DB}.pypi_downloads_per_day WHERE project = 'pip' AND date >= today() - 10`,

  firstDate: `SELECT toString(min(min_date)) AS first, toString(max(max_date)) AS last FROM ${DB}.pypi_downloads_max_min WHERE project = {p:String}`,

  total: `SELECT sum(count) AS v FROM ${DB}.pypi_downloads WHERE project = {p:String}`,

  sumRange: `SELECT sum(count) AS v FROM ${DB}.pypi_downloads_per_day
             WHERE project = {p:String} AND date >= {start:Date} AND date <= {end:Date}`,

  quickTotals: `SELECT
      sumIf(count, date = {end:Date})              AS day,
      sumIf(count, date > {end:Date} - 7)          AS week,
      sumIf(count, date > {end:Date} - 30)         AS month,
      sumIf(count, date > {end:Date} - 365)        AS year
    FROM ${DB}.pypi_downloads_per_day
    WHERE project = {p:String} AND date > {end:Date} - 365 AND date <= {end:Date}`,

  // bucket: day | week | month
  series: (bucket) => {
    const fn = { day: 'toDate(date)', week: 'toMonday(date)', month: 'toStartOfMonth(date)' }[bucket];
    return `SELECT toString(${fn}) AS t, sum(count) AS v FROM ${DB}.pypi_downloads_per_day
            WHERE project = {p:String} AND date >= {start:Date} AND date <= {end:Date}
            GROUP BY t ORDER BY t`;
  },

  countries: `SELECT c.name AS name, c.code AS code, v FROM (
        SELECT country_code, sum(count) AS v
        FROM ${DB}.pypi_downloads_per_day_by_version_by_country
        WHERE project = {p:String} AND date >= {start:Date} AND date <= {end:Date}
        GROUP BY country_code
      ) AS d
      LEFT JOIN ${DB}.countries AS c ON c.code = d.country_code
      ORDER BY v DESC`,

  versions: `SELECT version, sum(count) AS v FROM ${DB}.pypi_downloads_per_day_by_version
             WHERE project = {p:String} AND date >= {start:Date} AND date <= {end:Date}
             GROUP BY version ORDER BY v DESC LIMIT 15`,

  // Rank inside a date window (same approach as ClickPy's getPackageRanking).
  rankRange: `WITH (SELECT sum(count) FROM ${DB}.pypi_downloads_per_day
                    WHERE project = {p:String} AND date >= {start:Date} AND date <= {end:Date}) AS mine
    SELECT
      (SELECT count() FROM (SELECT project FROM ${DB}.pypi_downloads_per_day
         WHERE date >= {start:Date} AND date <= {end:Date}
         GROUP BY project HAVING sum(count) >= mine)) AS rank,
      (SELECT uniqExact(project) FROM ${DB}.pypi_downloads_per_day
         WHERE date >= {start:Date} AND date <= {end:Date}) AS total,
      mine AS downloads`,

  rankAll: `WITH (SELECT sum(count) FROM ${DB}.pypi_downloads WHERE project = {p:String}) AS mine
    SELECT
      (SELECT count() FROM (SELECT project FROM ${DB}.pypi_downloads GROUP BY project HAVING sum(count) >= mine)) AS rank,
      (SELECT uniqExact(project) FROM ${DB}.pypi_downloads) AS total,
      mine AS downloads`,

  search: `SELECT project, sum(count) AS v FROM ${DB}.pypi_downloads
           WHERE project LIKE {q:String} GROUP BY project ORDER BY v DESC LIMIT 8`,

  top: `SELECT project, sum(count) AS v FROM ${DB}.pypi_downloads_per_day
        WHERE date > {end:Date} - 30 AND date <= {end:Date}
        GROUP BY project ORDER BY v DESC LIMIT 20`,
};

module.exports = { query, SQL };
