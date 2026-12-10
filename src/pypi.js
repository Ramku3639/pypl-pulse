// Package metadata from PyPI's JSON API, plus a plain-language
// "what it does", "who it's for" and "what you can do" summary built from that metadata and the README.
'use strict';

async function fetchMeta(pkg) {
  const res = await fetch(`https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`, { signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`PyPI ${res.status}`);
  const j = await res.json();
  const info = j.info || {};

  // First upload across all releases = creation date.
  let created = null, latestUpload = null;
  for (const files of Object.values(j.releases || {})) {
    for (const f of files) {
      const t = f.upload_time_iso_8601;
      if (!t) continue;
      if (!created || t < created) created = t;
      if (!latestUpload || t > latestUpload) latestUpload = t;
    }
  }
  const classifiers = info.classifiers || [];
  const urls = info.project_urls || {};
  const insights = readmeInsights(info.description || '', info.description_content_type || '');
  const benefits = whoBenefits(info, classifiers, info.description || '');
  attachUses(benefits.personas, insights.features);
  if (info.home_page && !Object.values(urls).includes(info.home_page)) urls.Homepage = info.home_page;

  return {
    name: info.name,
    version: info.version,
    summary: (info.summary || '').trim(),
    overview: extractOverview(info.description || '', info.description_content_type || ''),
    license: shortLicense(info),
    requiresPython: info.requires_python || null,
    author: info.author || info.maintainer || (info.author_email || '').replace(/<.*>/, '').trim() || null,
    keywords: splitKeywords(info.keywords),
    urls,
    created,
    latestUpload,
    releases: Object.keys(j.releases || {}).length,
    dependencies: (info.requires_dist || []).filter((d) => !/extra\s*==/.test(d)).length,
    status: (classifiers.find((c) => c.startsWith('Development Status ::')) || '').split('::').pop().trim() || null,
    ...insights,
    benefits,
  };
}

function splitKeywords(k) {
  if (!k) return [];
  if (Array.isArray(k)) return k.slice(0, 12);
  return k.split(/[,;]|\s{2,}/).map((s) => s.trim()).filter(Boolean).slice(0, 12);
}

function shortLicense(info) {
  if (info.license_expression) return info.license_expression;
  const lc = (info.classifiers || []).find((c) => c.startsWith('License ::'));
  if (lc) return lc.split('::').pop().trim();
  const l = (info.license || '').trim();
  return l && l.length < 40 ? l : (l ? l.split('\n')[0].slice(0, 40) : null);
}

// Pull the first real paragraph(s) out of a README, dropping badges, headings, HTML and code.
function extractOverview(desc, type) {
  if (!desc) return '';
  let text = desc.replace(/\r/g, '');
  if (/rst/i.test(type) || /^\.\. /m.test(text)) {
    text = text.replace(/^\.\. .*(\n[ \t]+.*)*/gm, '').replace(/^[=\-~^"'`#*+]{3,}\s*$/gm, '');
  }
  text = text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\s*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`_?/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1');
  const paras = text.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 60 && !/^#/.test(p) && !/^[|>*\-]/.test(p) && !/^(https?:|pip install|python |\$ |["“_])/i.test(p) && !/\b(import \w|sys\.exit|pip install|conda install)\b/.test(p) && /[a-z]{3,}.*[.!]$/.test(p));
  let out = '';
  for (const p of paras) {
    if (out.length > 200) break;
    out += (out ? '\n\n' : '') + p;
  }
  return out.length > 700 ? out.slice(0, 680).replace(/\s\S*$/, '') + '…' : out;
}

// ---------- Who it's for ----------
// Each audience group: display title, what they can do with a package like this, how to spot it
// in the package's summary/keywords/topics (inferRe), and which README features they'd use (featRe).
const GROUPS = {
  data: { title: 'Data analysts & scientists', why: 'Load, clean, explore and analyse datasets faster.',
    inferRe: /\b(dataframe|data[- ]analysis|data[- ]science|pandas|statistic|numerical|numpy|scientific|eda)\b/i,
    featRe: /data|frame|pandas|\beda\b|explor|analy|statist|correl|clean|missing|outlier|summar|column|csv|report/i },
  ml: { title: 'ML engineers', why: 'Prepare data and features, then train, evaluate and ship models.',
    inferRe: /\b(machine[- ]learning|deep[- ]learning|neural|pytorch|tensorflow|ml|model training|transformers?)\b/i,
    featRe: /model|machine|\bml\b|train|feature|predict|multicollinear|\bvif\b|memory|dataset|pipeline|optimi/i },
  llm: { title: 'AI / LLM app builders', why: 'Build chatbots, agents and other apps on large language models.',
    inferRe: /\b(llms?|large language|openai|anthropic|prompts?|agents?|rag|embeddings?|nlp|natural language|tokeni[sz]\w*)\b/i },
  dataeng: { title: 'Data engineers', why: 'Build pipelines that move, validate and transform data.',
    inferRe: /\b(etl|elt|data pipelines?|airflow|spark|parquet|warehouse)\b/i },
  research: { title: 'Scientists & researchers', why: 'Analyse experiments and results with reproducible Python code.',
    featRe: /analy|statist|correl|experiment|research|distribution|outlier|signific/i },
  viz: { title: 'Analysts who present data', why: 'Turn numbers into charts and dashboards.',
    inferRe: /\b(plot\w*|charts?|visuali[sz]\w*|dashboards?)\b/i },
  web: { title: 'Backend & web developers', why: 'Build web services, APIs and websites.',
    inferRe: /\b(http|web framework|rest|api|asgi|wsgi|server|flask|django|fastapi|websockets?)\b/i },
  quality: { title: 'Teams focused on code quality', why: 'Test, lint and keep their codebase healthy.',
    inferRe: /\b(testing|pytest|mock\w*|coverage|lint\w*|type check\w*|formatter)\b/i },
  cli: { title: 'CLI & tooling authors', why: 'Write command-line tools and developer utilities.',
    inferRe: /\b(cli|command[- ]line|terminal|console)\b/i },
  cloud: { title: 'Cloud & DevOps engineers', why: 'Provision and automate cloud infrastructure.',
    inferRe: /\b(aws|azure|gcp|google cloud|cloud|kubernetes|docker|terraform|s3|boto3?)\b/i },
  security: { title: 'Security-minded engineers', why: 'Handle authentication, encryption and secure connections.',
    inferRe: /\b(security|crypto\w*|encrypt\w*|auth\w*|oauth|jwt|tls|ssl|certificates?)\b/i },
  db: { title: 'Database developers', why: 'Store, query and model data in databases.',
    inferRe: /\b(database|sql|orm|postgres\w*|mysql|sqlite|mongo\w*|redis)\b/i },
  scrape: { title: 'Web-scraping & automation developers', why: 'Collect data from websites and automate browsers.',
    inferRe: /\b(scrap\w*|crawl\w*|html pars\w*|beautifulsoup|selenium|browser automation)\b/i },
  vision: { title: 'Computer-vision & media developers', why: 'Process images, video and visual data.',
    inferRe: /\b(images?|vision|video|opencv|pillow|camera)\b/i },
  scale: { title: 'Engineers scaling workloads', why: 'Run work concurrently or across many machines.',
    inferRe: /\b(async\w*|concurren\w*|parallel\w*|distributed|queues?|celery|stream\w*)\b/i },
  packaging: { title: 'Python maintainers & packagers', why: 'Build, package and install Python projects.',
    inferRe: /\b(packaging|build backend|wheels?|setuptools|dependenc\w*|virtualenv)\b/i },
  finance: { title: 'Finance & quant developers', why: 'Work with market data, trading and financial analysis.',
    inferRe: /\b(finance|financial|trading|stocks?|quant\w*|accounting)\b/i },
  dev: { title: 'Software developers', why: 'Drop in ready-made building blocks instead of writing them from scratch.' },
  edu: { title: 'Teachers & students', why: 'Learn or teach the ideas this package covers with working code.' },
  sysadmin: { title: 'System administrators', why: 'Automate deploying, monitoring and operating systems.' },
  it: { title: 'IT teams', why: 'Integrate and maintain business systems.' },
  enduser: { title: 'Everyday end users', why: 'Use it directly as a tool on their own computer.' },
  finind: { title: 'Finance & insurance teams', why: 'Run quantitative analysis, pricing and reporting.' },
  health: { title: 'Healthcare & life-science teams', why: 'Work with clinical, biomedical and health data.' },
  telecom: { title: 'Telecom engineers', why: 'Build and run network and communications systems.' },
  manufacturing: { title: 'Manufacturing & industrial engineers', why: 'Automate control systems and production data.' },
  legal: { title: 'Legal professionals', why: 'Automate document and compliance workflows.' },
  support: { title: 'Customer-service teams', why: 'Build support tooling and automation.' },
};

// "Intended Audience :: X" classifiers the author picked.
const AUDIENCE_CLASSIFIERS = {
  'Developers': 'dev', 'Science/Research': 'research', 'Education': 'edu', 'System Administrators': 'sysadmin',
  'Information Technology': 'it', 'End Users/Desktop': 'enduser', 'Financial and Insurance Industry': 'finind',
  'Healthcare Industry': 'health', 'Telecommunications Industry': 'telecom', 'Manufacturing': 'manufacturing',
  'Legal Industry': 'legal', 'Customer Service': 'support',
};

// Kinds of people an author may name in "… for data scientists and ML engineers". Most specific first.
const PEOPLE = [
  [/\bdata engineers?\b/i, 'dataeng'],
  [/\b(data scientists?|data analysts?|analysts?|data teams?|data practitioners?)\b/i, 'data'],
  [/\b((ml|machine[- ]learning|ai|deep[- ]learning) (engineers?|practitioners?|developers?|researchers?|teams?)|mlops)\b/i, 'ml'],
  [/\b(researchers?|scientists?|academics?)\b/i, 'research'],
  [/\b(web developers?|backend developers?|frontend developers?)\b/i, 'web'],
  [/\b(devops|sres?|system administrators?|sysadmins?|platform engineers?)\b/i, 'sysadmin'],
  [/\b(students?|teachers?|educators?|learners?|beginners?)\b/i, 'edu'],
  [/\b(developers?|programmers?|engineers?|pythonistas|python users)\b/i, 'dev'],
];

// Audiences the author names in the summary or opening paragraph: "… for data scientists and ML engineers".
function statedAudiences(text) {
  const out = [];
  for (const m of (text || '').matchAll(/\bfor\s+([^.;:!?()\n]{3,90})/gi)) {
    for (let part of m[1].split(/,|\band\b|&|\bor\b/i)) {
      part = part.trim().replace(/^(the|all|both|busy|modern|everyday|python)\s+/i, '').trim();
      if (!part || part.length > 40) continue;
      const hit = PEOPLE.find(([re]) => re.test(part) && re.exec(part)[0].length >= part.length - 2);
      if (hit && !out.some((o) => o.group === hit[1])) out.push({ label: part[0].toUpperCase() + part.slice(1), group: hit[1] });
    }
  }
  return out;
}

function whoBenefits(info, classifiers, readme) {
  const personas = [];
  const has = (g) => personas.some((p) => p.group === g);
  const add = (group, source, title) => {
    if (has(group) || !GROUPS[group]) return;
    personas.push({ group, title: title || GROUPS[group].title, why: GROUPS[group].why, source });
  };

  // 1. who the author says it's for
  for (const a of statedAudiences(`${info.summary || ''}. ${firstParagraph(readme)}`)) add(a.group, 'author', a.label);
  // 2. audiences the author ticked on PyPI
  for (const c of classifiers) {
    const m = c.match(/^Intended Audience :: (.+)$/);
    if (m && AUDIENCE_CLASSIFIERS[m[1].trim()]) add(AUDIENCE_CLASSIFIERS[m[1].trim()], 'classifier');
  }
  const topics = [...new Set(classifiers.filter((c) => c.startsWith('Topic ::'))
    .map((c) => c.split('::').slice(1).map((s) => s.trim()).slice(-2).join(' › ')))]
    .filter((t, _, all) => !/Python Modules|^Software Development$|^Libraries$/.test(t) && !all.some((o) => o !== t && o.startsWith(t + ' ›')))
    .slice(0, 8);
  const frameworks = [...new Set(classifiers.filter((c) => c.startsWith('Framework ::'))
    .map((c) => c.split('::')[1].trim()))].slice(0, 6);

  // 3. inferred from summary, keywords and topics
  const haystack = [info.summary, info.keywords, topics.join(' '), frameworks.join(' ')].join(' ');
  for (const [g, def] of Object.entries(GROUPS)) if (def.inferRe && def.inferRe.test(haystack)) add(g, 'inferred');
  if (!personas.length) add('dev', 'inferred', 'Python developers');

  const useCases = topics.length ? topics : splitKeywords(info.keywords).slice(0, 6);
  return { personas: personas.slice(0, 6), useCases, frameworks };
}

// Link each audience to the README features they'd reach for.
function attachUses(personas, features) {
  for (const p of personas) {
    const re = GROUPS[p.group].featRe || GROUPS[p.group].inferRe;
    let uses = re ? features.filter((f) => re.test(`${f.name || ''} ${f.text}`)) : [];
    if (!uses.length && p.source !== 'inferred') uses = features.slice(0, 2);
    p.uses = uses.slice(0, 3).map((f) => f.name || f.text.slice(0, 40));
    // p.group is kept: src/insights.js uses it for the typical time-saved ranges.
  }
}

// ---------- README parsing: features, strengths, examples ----------
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}️‍]/gu;
function clean(s) {
  return String(s || '')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/\[([^\]]*)$/, '$1')
    .replace(/`([^`<]+?)\s*<[^>]+>`_*/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/`+([^`]+)`+_?/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$|[.,:;])/g, '$1$2')
    .replace(EMOJI, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Turn reStructuredText underlined headings into markdown ones so one parser handles both.
function rstToMd(text) {
  const lines = text.split('\n'), order = [];
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1] || '';
    const um = next.match(/^([=\-~^"'`#*+])\1{2,}\s*$/);
    if (um && lines[i].trim() && !/^([=\-~^"'`#*+])\1{2,}\s*$/.test(lines[i]) && next.trim().length >= lines[i].trim().length - 1) {
      if (!order.includes(um[1])) order.push(um[1]);
      out.push('#'.repeat(Math.min(6, order.indexOf(um[1]) + 1)) + ' ' + lines[i].trim());
      i++;
      continue;
    }
    if (/^([=\-~^"'`#*+])\1{2,}\s*$/.test(lines[i])) continue; // overlines
    out.push(lines[i]);
  }
  return out.join('\n');
}

function parseSections(readme, type) {
  let text = (readme || '').replace(/\r/g, '');
  if (/rst/i.test(type) || (!/markdown/i.test(type) && /^\.\. /m.test(text))) text = rstToMd(text);
  const sections = [{ level: 0, title: '', lines: [], code: [] }];
  let fence = null, buf = [];
  for (const line of text.split('\n')) {
    const cur = sections[sections.length - 1];
    const f = line.match(/^\s*(```+|~~~+)\s*([\w+-]*)/);
    if (fence) {
      if (f && f[1][0] === fence.mark[0] && f[1].length >= fence.mark.length) { cur.code.push({ lang: fence.lang, code: buf.join('\n') }); fence = null; buf = []; }
      else buf.push(line);
      continue;
    }
    if (f) { fence = { mark: f[1], lang: (f[2] || '').toLowerCase() }; continue; }
    const h = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) { sections.push({ level: h[1].length, title: clean(h[2]), lines: [], code: [] }); continue; }
    cur.lines.push(line);
  }
  return sections;
}

// The section at index i plus all of its sub-sections.
function withChildren(sections, i) {
  const out = [sections[i]];
  for (let k = i + 1; k < sections.length && sections[k].level > sections[i].level; k++) out.push(sections[k]);
  return out;
}

function bulletsOf(secs) {
  const items = [];
  for (const s of secs) for (let li = 0; li < s.lines.length; li++) {
    const m = s.lines[li].match(/^(\s{0,4})[-*+•]\s+(.+)$/);
    if (!m || /^\[[ xX]\]/.test(m[2])) continue; // skip to-do / roadmap checkboxes
    let raw = m[2];
    // a bullet can wrap onto following indented lines
    while (li + 1 < s.lines.length && /^\s+\S/.test(s.lines[li + 1]) && !/^\s*[-*+•]\s/.test(s.lines[li + 1])) raw += ' ' + s.lines[++li].trim();
    let name = null, desc = raw;
    const nm = raw.match(/^(?:\*\*|__)(.+?)(?:\*\*|__)\s*[:\-–—]?\s*(.*)$/) || raw.match(/^`([^`]+)`\s*[:\-–—]\s*(.+)$/) || raw.match(/^([^:.]{2,40}):\s+(.{8,})$/);
    if (nm) { name = clean(nm[1]).replace(/[:\-–—]\s*$/, ''); desc = nm[2]; }
    desc = clean(desc).replace(/^[:\-–—]\s*/, '');
    if (!desc && name) { desc = name; name = null; }
    if (!desc || desc.length < 4 || /^https?:/.test(desc)) continue;
    items.push({ name, text: desc.length > 180 ? desc.slice(0, 170).replace(/\s\S*$/, '') + '…' : desc });
  }
  return items;
}

function firstSentence(lines) {
  const p = clean(lines.filter((l) => l.trim() && !/^\s*([-*+|>]|\.\. |:)/.test(l)).join(' '));
  const m = p.match(/^(.{10,200}?[.!:])(\s|$)/);
  return (m ? m[1] : p.slice(0, 160)).replace(/:$/, '.');
}

const isCode = (c) => /^(python|py|python3|pycon|ipython|)$/.test(c.lang) &&
  c.code.trim() && !/^\s*(\$\s*)?(pip|conda|uv|poetry|git|cd|python -m pip)\b/m.test(c.code.trim().split('\n')[0]) && /[=(]|import /.test(c.code);
function trimCode(code) {
  const lines = code.replace(/\s+$/, '').split('\n');
  return lines.length > 20 ? lines.slice(0, 18).join('\n') + '\n# …' : lines.join('\n');
}

const FEATURES_RE = /^((key|main|core|supported|notable|major|top) )?(features?|capabilities|functionality|highlights|what('s| is) (included|inside)|what (it|you can) do|what can .{1,30} do)\b/i;
const WHY_RE = /^(why\b|benefits\b|advantages\b)/i;
const START_RE = /^(quick ?start|usage|examples?|getting started|how to use|tutorial|basic usage)\b/i;

function readmeInsights(readme, type) {
  const sections = parseSections(readme, type);
  const idx = (re) => sections.findIndex((s) => re.test(s.title));

  let features = [];
  const fi = idx(FEATURES_RE);
  if (fi >= 0) {
    const secs = withChildren(sections, fi);
    features = bulletsOf(secs);
    if (!features.length) features = secs.slice(1).filter((s) => s.lines.join('').trim()).map((s) => ({ name: s.title, text: firstSentence(s.lines) }));
  }
  // Features introduced in running text: "The key features are:" followed by a list.
  if (!features.length) {
    for (const sec of sections) {
      const at = sec.lines.findIndex((l) => /\b(key |main |core )?features?\b[^.]{0,40}:\s*$/i.test(l) && !/^\s*[-*+•]/.test(l));
      if (at < 0) continue;
      const after = [];
      for (const l of sec.lines.slice(at + 1)) {
        if (l.trim() && !/^\s*[-*+•]\s/.test(l) && !/^\s+\S/.test(l)) { if (after.some((x) => x.trim())) break; else continue; }
        after.push(l);
      }
      features = bulletsOf([{ lines: after }]);
      if (features.length) break;
    }
  }
  const si = idx(START_RE);
  if (!features.length && si >= 0) {
    features = withChildren(sections, si).slice(1)
      .filter((s) => s.code.some(isCode))
      .map((s) => ({ name: s.title, text: firstSentence(s.lines) || `See the ${s.title} example.` }));
  }
  features = features.slice(0, 8);

  // Code example for each feature: the section titled like it.
  const norm = (t) => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  for (const f of features) {
    if (!f.name) continue;
    const s = sections.find((x) => x.code.some(isCode) && norm(x.title) && (norm(x.title) === norm(f.name) || norm(x.title).includes(norm(f.name)) || norm(f.name).includes(norm(x.title))));
    if (s) f.example = trimCode(s.code.find(isCode).code);
  }

  let quickStart = null;
  if (!features.some((f) => f.example)) {
    const pool = si >= 0 ? withChildren(sections, si) : sections;
    const c = pool.flatMap((s) => s.code).find(isCode) || sections.flatMap((s) => s.code).find(isCode);
    if (c) quickStart = trimCode(c.code);
  }

  const wi = idx(WHY_RE);
  const strengths = wi >= 0 ? bulletsOf(withChildren(sections, wi)).slice(0, 6) : [];
  return { features, strengths, quickStart };
}

function firstParagraph(readme) {
  return extractOverview(readme || '', '').split('\n\n')[0] || '';
}

module.exports = { fetchMeta, GROUPS };
