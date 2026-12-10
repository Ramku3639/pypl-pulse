// "Who it's for & what it saves": per-audience uses plus estimated time saved.
//
// "What they can do" and the use cases come from the package's own README features.
// The hours are typical ranges for each kind of audience, the same for every package of
// that kind, and the page says so.
//
// Hours are one-time engineering time saved versus building the same thing yourself.
// The page turns hours into money with an hourly rate the visitor can change.
'use strict';

const TTL_MS = 24 * 3600e3;

const cache = new Map(); // `${name}@${version}` -> { p: Promise, exp }

// ---------- typical ranges by audience ----------
// does: things this audience typically does with a package of this kind
// instead: what they'd otherwise build or do by hand
// hours: [low, high] one-time hours saved on a first real project
const TYPICAL = {
  data: { does: ['Profile and clean a dataset in a few lines', 'Spot missing values, outliers and odd columns quickly', 'Reuse tested helpers instead of notebook copy-paste'], instead: 'Writing and debugging their own analysis helpers in every notebook', hours: [6, 24] },
  ml: { does: ['Prepare features and check data before training', 'Catch data problems that hurt model accuracy', 'Keep preprocessing consistent between experiments'], instead: 'Hand-writing preprocessing and data checks for each model', hours: [8, 30] },
  llm: { does: ['Call language models with less glue code', 'Chain prompts, tools and retrieval', 'Swap models without rewriting the app'], instead: 'Building API wrappers, retries and prompt plumbing themselves', hours: [16, 60] },
  dataeng: { does: ['Move and transform data reliably', 'Validate data between pipeline steps', 'Schedule and rerun jobs'], instead: 'Writing custom pipeline code and error handling', hours: [16, 60] },
  research: { does: ['Run standard analyses with tested code', 'Make results easier to reproduce', 'Spend time on the question, not the tooling'], instead: 'Implementing and validating the methods from scratch', hours: [8, 30] },
  viz: { does: ['Turn data into clear charts quickly', 'Build shareable dashboards', 'Keep a consistent visual style'], instead: 'Drawing and styling charts by hand', hours: [6, 24] },
  web: { does: ['Build APIs and web services faster', 'Handle requests, validation and errors consistently', 'Ship with conventions other developers know'], instead: 'Writing routing, parsing and validation code themselves', hours: [20, 80] },
  quality: { does: ['Catch bugs before release', 'Automate checks in CI', 'Keep code style consistent across a team'], instead: 'Manual testing and review of the same issues again and again', hours: [8, 40] },
  cli: { does: ['Build command-line tools with proper options and help text', 'Handle arguments and errors cleanly', 'Ship tools teammates can use'], instead: 'Parsing arguments and formatting output by hand', hours: [4, 16] },
  cloud: { does: ['Automate cloud resources from Python', 'Script deployments and housekeeping', 'Use one tested client instead of raw API calls'], instead: 'Calling cloud APIs directly with hand-written auth and retries', hours: [16, 60] },
  security: { does: ['Add authentication or encryption correctly', 'Rely on reviewed cryptography', 'Meet common security requirements'], instead: 'Implementing security-sensitive code themselves, with high risk of mistakes', hours: [16, 80] },
  db: { does: ['Read and write databases from Python', 'Model data and queries cleanly', 'Switch databases with fewer code changes'], instead: 'Writing raw SQL plumbing and connection handling', hours: [12, 48] },
  scrape: { does: ['Collect data from websites', 'Parse HTML reliably', 'Automate repetitive browser tasks'], instead: 'Hand-parsing pages and handling site quirks', hours: [8, 32] },
  vision: { does: ['Load, edit and convert images or video', 'Run common image operations in a line or two', 'Prepare visual data for models'], instead: 'Writing low-level image processing code', hours: [12, 48] },
  scale: { does: ['Run work in parallel or in the background', 'Use machines and cores efficiently', 'Handle queues and retries'], instead: 'Building concurrency and job handling themselves', hours: [16, 60] },
  packaging: { does: ['Build and publish Python packages', 'Manage dependencies and environments', 'Make installs reproducible'], instead: 'Maintaining build scripts and dependency lists by hand', hours: [6, 24] },
  finance: { does: ['Pull and analyse market or financial data', 'Run standard financial calculations', 'Backtest or report faster'], instead: 'Writing data access and financial maths themselves', hours: [12, 48] },
  dev: { does: ['Drop in a ready-made building block', 'Rely on code other people already test and maintain', 'Spend time on their own product instead'], instead: 'Writing and maintaining the same functionality themselves', hours: [4, 20] },
  edu: { does: ['Learn the topic with working examples', 'Teach with code students can run', 'Skip setup and focus on ideas'], instead: 'Preparing teaching code from scratch', hours: [2, 8] },
  sysadmin: { does: ['Automate routine operations', 'Script deployment and monitoring', 'Reduce manual, error-prone steps'], instead: 'Writing one-off scripts for each task', hours: [8, 32] },
  it: { does: ['Connect business systems', 'Automate data exchange', 'Reduce manual admin work'], instead: 'Custom integration code for each system', hours: [8, 32] },
  enduser: { does: ['Get a task done directly from their computer', 'Automate a repetitive chore', 'Avoid paid single-purpose tools'], instead: 'Doing the task by hand or buying a tool', hours: [1, 6] },
};
const FALLBACK_GROUP = 'dev';

// Broad audiences go after specific ones: "Backend & web developers" says more than "Software developers".
const GENERIC = new Set(['dev', 'it', 'sysadmin', 'edu', 'enduser']);
const STEP_HEADING = /^(create|run|check|install|example|usage|step|quick ?start|getting started|requirements?|setup|tutorial|optional)\b/i;

function typical(meta) {
  const rank = (p) => (p.source === 'author' ? 0 : GENERIC.has(p.group) ? 2 : 1);
  const personas = (meta.benefits?.personas || []).filter((p) => TYPICAL[p.group])
    .map((p, i) => ({ ...p, i })).sort((a, b) => rank(a) - rank(b) || a.i - b.i).slice(0, 4);
  if (!personas.length) personas.push({ group: FALLBACK_GROUP, title: 'Python developers', uses: [] });

  const features = meta.features || [];
  const describe = (name) => {
    if (STEP_HEADING.test(name)) return null;
    const f = features.find((x) => x.name === name);
    const t = f && f.text && f.text !== name ? `${name}: ${f.text}` : name;
    return t.length > 120 ? t.slice(0, 115).replace(/\s\S*$/, '') + '…' : t;
  };
  const audiences = personas.map((p) => {
    const t = TYPICAL[p.group];
    const fromReadme = (p.uses || []).map(describe).filter(Boolean);
    return {
      title: p.title,
      canDo: (fromReadme.length ? fromReadme : t.does).slice(0, 3),
      instead: t.instead,
      hoursLow: t.hours[0], hoursHigh: t.hours[1],
      basis: '',
    };
  });
  const top = audiences[0];
  return {
    source: 'typical',
    headline: '',
    project: { scenario: `A first real project by ${top.title.toLowerCase()} using ${meta.name}`, hoursLow: top.hoursLow, hoursHigh: top.hoursHigh },
    audiences,
  };
}

// Use cases specific to this package: its README features first, then its keywords, then PyPI topics.
function packageUseCases(meta) {
  const out = [];
  const push = (t) => {
    t = String(t || '').replace(/\s+/g, ' ').replace(/\s*\*+$/, '').trim().replace(/[.:;,]$/, '');
    if (!t || STEP_HEADING.test(t) || out.some((o) => o.toLowerCase() === t.toLowerCase())) return;
    out.push(t.length > 95 ? t.slice(0, 90).replace(/\s\S*$/, '') + '…' : t);
  };
  for (const f of meta.features || []) {
    const text = (f.text || '').replace(/\s*\*+\s*$/, '').split(/(?<=[a-z0-9)%\]])[.;](\s|$)/)[0];
    // "Size mutability: columns can be inserted…" reads better with its name in front
    push(f.name && (!text || /^[a-z]/.test(text)) ? `${f.name}${text ? `: ${text}` : ''}` : text || f.name);
  }
  if (out.length < 3) for (const k of meta.keywords || []) push(k.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()));
  if (out.length < 3) {
    const top = (meta.benefits?.personas || []).map((p) => TYPICAL[p.group]).find(Boolean);
    for (const d of top ? top.does : []) push(d);
  }
  return out.slice(0, 6);
}

// ---------- public ----------
async function getInsights(name, fetchMeta) {
  const res = await fetch(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`, { signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`PyPI ${res.status}`);
  const info = (await res.json()).info || {};
  const key = `${name}@${info.version}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.exp) return hit.p;

  const p = (async () => {
    const meta = await fetchMeta(name);
    const base = {
      name: info.name, version: info.version, generatedAt: new Date().toISOString(),
      useCases: packageUseCases(meta),
      // what the estimates were based on, for the note under the section
      features: (meta.features || []).map((f) => f.name).filter((n) => n && !STEP_HEADING.test(n)).slice(0, 4),
    };
    return { ...base, ...typical(meta) };
  })();
  cache.set(key, { p, exp: Date.now() + TTL_MS });
  p.catch(() => cache.delete(key)); // retry failures next time
  return p;
}

module.exports = { getInsights };
