/* PyPI Pulse front end. Plain JS; Chart.js, d3 and topojson are loaded as globals. */
(() => {
  'use strict';

  const REFRESH_MS = 60_000;          // how often an open package page re-pulls numbers
  const app = document.getElementById('app');
  const $ = (id) => document.getElementById(id);

  const PERIOD_LABEL = { day: 'last 24 hours', week: 'last week', month: 'last month', year: 'last year', all: 'since creation' };
  const PREV_LABEL = { day: 'previous day', week: 'previous week', month: 'previous 30 days', year: 'previous year' };

  // ---------- formatting ----------
  const nf = new Intl.NumberFormat('en-US');
  const fmt = (n) => (n == null ? '—' : nf.format(Math.round(n)));
  const compact = (n) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
  const dfmt = (d, opts = { month: 'short', day: 'numeric', year: 'numeric' }) =>
    new Date(d.length === 10 ? d + 'T00:00:00Z' : d).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });
  const ago = (iso) => {
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return `${Math.round(s)}s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function getJSON(url) {
    const res = await fetch(url, { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok && !body.notFound) throw new Error(body.error || `Request failed (${res.status})`);
    return body;
  }

  // ---------- header status ----------
  let status = null;
  async function refreshStatus() {
    try {
      status = await getJSON('/api/status');
      const dot = document.querySelector('#status .dot');
      dot.className = 'dot';
      $('status-text').textContent = `Live · data through ${dfmt(status.latestDate, { month: 'short', day: 'numeric' })}`;
      $('status').title = `Daily totals are complete through ${status.latestDate} (UTC).`;
    } catch (e) {
      document.querySelector('#status .dot').className = 'dot err';
      $('status-text').textContent = 'Data source unreachable';
    }
  }

  // ---------- search with suggestions ----------
  function wireSearch(formId, inputId, listId) {
    const form = $(formId), input = $(inputId), list = $(listId);
    if (!form) return;
    let timer, items = [], active = -1, seq = 0;
    const close = () => { list.hidden = true; active = -1; };
    const go = (name) => { close(); input.value = ''; navigate(`/package/${encodeURIComponent(name)}`); };
    const paint = () => {
      list.innerHTML = items.map((it, i) => `<li role="option" data-name="${esc(it.name)}" aria-selected="${i === active}"><span>${esc(it.name)}</span><span>${compact(it.total)}</span></li>`).join('');
      list.hidden = !items.length;
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (!q) { items = []; paint(); return; }
      timer = setTimeout(async () => {
        const my = ++seq;
        try { const r = await getJSON(`/api/search?q=${encodeURIComponent(q)}`); if (my === seq) { items = r; active = -1; paint(); } } catch { /* ignore */ }
      }, 180);
    });
    input.addEventListener('keydown', (e) => {
      if (list.hidden) return;
      if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); paint(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { active = Math.max(-1, active - 1); paint(); e.preventDefault(); }
      if (e.key === 'Escape') close();
    });
    list.addEventListener('mousedown', (e) => { const li = e.target.closest('li'); if (li) { e.preventDefault(); go(li.dataset.name); } });
    input.addEventListener('blur', () => setTimeout(close, 120));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const pick = active >= 0 ? items[active].name : input.value.trim();
      if (pick) go(pick);
    });
  }

  // ---------- router ----------
  let pageTimer = null, chart = null, currentReq = 0;
  function navigate(url, replace = false) {
    history[replace ? 'replaceState' : 'pushState']({}, '', url);
    route();
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); navigate(a.getAttribute('href')); }
  });
  window.addEventListener('popstate', route);

  function route() {
    clearInterval(pageTimer); pageTimer = null;
    if (chart) { chart.destroy(); chart = null; }
    const m = location.pathname.match(/^\/(?:package|project|packages)\/([^/]+)/);
    window.scrollTo(0, 0);
    if (m) {
      const period = new URLSearchParams(location.search).get('period') || 'month';
      renderPackage(decodeURIComponent(m[1]), PERIOD_LABEL[period] ? period : 'month');
    } else renderHome();
  }

  // ---------- home ----------
  async function renderHome() {
    document.title = 'PyPI Pulse';
    app.replaceChildren($('tpl-home').content.cloneNode(true));
    wireSearch('search-home', 'q-home', 'suggest-home');
    $('q-home').focus({ preventScroll: true });
    try {
      const top = await getJSON('/api/top');
      const max = top.packages[0]?.v || 1;
      $('top-range').textContent = `to ${dfmt(top.end)} · UTC`;
      $('toplist').innerHTML = top.packages.map((p) => `
        <li><a class="nm" href="/package/${encodeURIComponent(p.name)}" data-link>${esc(p.name)}</a>
            <div class="track"><span style="width:${(p.v / max * 100).toFixed(1)}%"></span></div>
            <span class="v">${fmt(p.v)}</span></li>`).join('');
    } catch (e) {
      $('toplist').outerHTML = `<p class="error-banner">Couldn't load top packages: ${esc(e.message)}</p>`;
    }
  }

  // ---------- package ----------
  async function renderPackage(name, period) {
    app.replaceChildren($('tpl-package').content.cloneNode(true));
    $('p-name').textContent = name;
    $('period').value = period;
    $('period').addEventListener('change', (e) => {
      navigate(`/package/${encodeURIComponent(name)}?period=${e.target.value}`, true);
    });
    wireCopy('copy-install', () => $('p-install').textContent);
    await loadPackage(name, period, true);
    pageTimer = setInterval(() => { if (!document.hidden) loadPackage(name, period, false); }, REFRESH_MS);
  }

  let lastData = null;
  async function loadPackage(name, period, first) {
    const my = ++currentReq;
    setRefresh('loading');
    let d;
    try { d = await getJSON(`/api/package/${encodeURIComponent(name)}?period=${period}`); }
    catch (e) {
      if (my !== currentReq) return;
      setRefresh('error', e.message);
      if (first) app.insertAdjacentHTML('beforeend', `<p class="error-banner">Couldn't load statistics: ${esc(e.message)}. Retrying automatically.</p>`);
      return;
    }
    if (my !== currentReq || !$('p-name')) return;
    if (d.notFound) {
      app.replaceChildren($('tpl-notfound').content.cloneNode(true));
      $('nf-name').textContent = name;
      clearInterval(pageTimer);
      return;
    }
    if (first) {
      renderMeta(d);
      loadRank(d.name, period);
    } else if (lastData && lastData.latestDate !== d.latestDate) {
      loadRank(d.name, period); // a new day landed: re-rank
    }
    renderNumbers(d, first);
    renderChart(d);
    renderCountries(d);
    renderVersions(d);
    lastData = d;
    setRefresh('ok', d);
  }

  function setRefresh(state, info) {
    const dot = document.querySelector('#refresh .dot'), t = $('refresh-text');
    if (!dot) return;
    if (state === 'loading') { dot.className = 'dot idle'; t.textContent = 'Fetching latest numbers…'; return; }
    if (state === 'error') { dot.className = 'dot err'; t.textContent = `Last refresh failed · retrying in ${REFRESH_MS / 1000}s`; return; }
    dot.className = 'dot';
    const d = info;
    const fresh = `daily totals complete through ${dfmt(d.latestDate)}`;
    t.textContent = `Fetched ${new Date(d.fetchedAt).toLocaleTimeString()} · ${fresh} · auto-refresh every ${REFRESH_MS / 1000}s`;
  }

  function renderMeta(d) {
    const m = d.meta || {};
    const name = m.name || d.name;
    document.title = `${name} · PyPI Pulse`;
    $('p-name').textContent = name;
    $('p-version').textContent = m.version ? `v${m.version}` : '';
    $('p-version').hidden = !m.version;
    if (m.status) { $('p-status').textContent = m.status.replace(/^\d+\s*-\s*/, ''); $('p-status').hidden = false; }
    $('p-summary').textContent = m.summary || 'No summary provided on PyPI.';
    $('p-install').textContent = `pip install ${name}`;

    const links = [[`https://pypi.org/project/${d.name}/`, 'PyPI']];
    for (const [k, v] of Object.entries(m.urls || {})) if (/^https?:/.test(v) && links.length < 6) links.push([v, k]);
    $('p-links').innerHTML = links.map(([u, l]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(l)}</a>`).join('');

    // What it does
    $('a-summary').textContent = m.summary || `${name} is published on PyPI without a summary.`;
    $('a-overview').innerHTML = (m.overview || '').split('\n\n').filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('');
    $('a-keywords').innerHTML = (m.keywords || []).map((k) => `<span>${esc(k)}</span>`).join('');

    // Key features, as the README lists them
    const feats = (m.features || []).slice(0, 6);
    $('a-features').innerHTML = feats.map((f) => `<li>${f.name ? `<b>${esc(f.name)}</b> ` : ''}${esc(f.text)}</li>`).join('');
    $('a-features-h').hidden = !feats.length;

    // Who it's for & what it saves (loaded separately: estimates can take a few seconds)
    wireRate();
    loadInsights(d.name);

    // Facts
    const facts = [
      ['Created', m.created ? dfmt(m.created) : (d.firstDate ? `${dfmt(d.firstDate)} (first download)` : '—')],
      ['Latest release', m.latestUpload ? `${esc(m.version)} · ${dfmt(m.latestUpload)}` : esc(m.version || '—')],
      ['Releases', m.releases ?? '—'],
      ['License', esc(m.license || '—')],
      ['Python', esc(m.requiresPython || 'any')],
      ['Dependencies', m.dependencies ?? '—'],
      ['Author', esc(m.author || '—')],
    ];
    $('a-facts').innerHTML = facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

  }

  // ---------- who it's for & what it saves ----------
  let insights = null;
  const RATE_KEY = 'pypi-pulse-rate';
  const getRate = () => Math.max(1, Number($('rate')?.value) || 60);
  const money = (n) => '$' + (n >= 10000 ? compact(n) : nf.format(Math.round(n / 10) * 10));
  const hoursText = (lo, hi) => {
    const f = (h) => (h >= 80 ? `${Math.round(h / 8)} days` : `${h} h`);
    if (lo >= 80 && hi >= 80) return `${Math.round(lo / 8)}–${Math.round(hi / 8)} days`;
    return lo === hi ? f(lo) : `${lo}–${hi} h`;
  };
  const costText = (lo, hi) => (lo === hi ? money(lo * getRate()) : `${money(lo * getRate())}–${money(hi * getRate())}`);

  function wireRate() {
    const input = $('rate');
    try { const saved = localStorage.getItem(RATE_KEY); if (saved) input.value = saved; } catch { /* storage unavailable */ }
    input.addEventListener('input', () => {
      try { localStorage.setItem(RATE_KEY, String(getRate())); } catch { /* storage unavailable */ }
      if (insights) renderInsights(insights);
    });
  }

  async function loadInsights(name) {
    insights = null;
    try {
      const r = await getJSON(`/api/insights/${encodeURIComponent(name)}`);
      if (!$('v-audiences') || r.notFound) return;
      insights = r;
      renderInsights(r);
    } catch (e) {
      if (!$('v-audiences')) return;
      $('v-headline').textContent = 'Estimates are unavailable right now.';
      $('v-audiences').innerHTML = '';
      $('v-project').hidden = true;
    }
  }

  function renderInsights(r) {
    $('v-headline').textContent = r.headline || `Who gets the most out of ${r.name}, what they can do with it, and roughly how much time it saves them.`;
    const p = r.project;
    $('v-project').hidden = !p;
    if (p) {
      $('v-scenario').textContent = p.scenario;
      $('v-hours').textContent = hoursText(p.hoursLow, p.hoursHigh);
      $('v-cost').textContent = costText(p.hoursLow, p.hoursHigh);
    }
    $('v-audiences').innerHTML = r.audiences.map((a) => `
      <article class="aud">
        <h3>${esc(a.title)}</h3>
        <p class="aud-label">What they can do</p>
        <ul>${a.canDo.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
        <p class="aud-label">Instead of</p>
        <p class="aud-instead">${esc(a.instead)}</p>
        <div class="aud-save">
          <span><b class="num">${hoursText(a.hoursLow, a.hoursHigh)}</b> saved</span>
          <span class="num">≈ ${costText(a.hoursLow, a.hoursHigh)}</span>
        </div>
        ${a.basis ? `<p class="aud-basis">${esc(a.basis)}</p>` : ''}
      </article>`).join('');
    // Use cases and the note underneath, both about this package
    const uses = r.useCases || [];
    $('a-uses-h').textContent = `What people use ${r.name} for`;
    $('a-uses-h').hidden = !uses.length;
    $('a-uses').innerHTML = uses.map((u) => `<li>${esc(u)}</li>`).join('');

    const n = esc(r.name), rate = `$${nf.format(getRate())}/hour`;
    const list = (a) => a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0];
    const feats = (r.features || []).map(esc);
    const basedOn = `“What they can do” comes from ${n}'s README${feats.length ? ` (${list(feats)})` : ''}. The hours are typical ranges for ${esc((r.audiences[0]?.title || 'Python developers').toLowerCase())} using a package like ${n}, not measured for ${n} itself.`;
    $('v-source').innerHTML = `
      <p><b>Time saved</b> is how long a user saves by using ${n} instead of writing the same functionality themselves. It's counted once, for one person on their first real project, not per year and not added up across all ${n} downloads.</p>
      <p><b>Cost</b> is those hours × ${rate}, the rate in the box above.</p>
      <p>${basedOn} These are rough estimates, not guarantees: the real saving depends on your project and experience.</p>`;
  }

  async function loadRank(name, period) {
    $('rank-period').textContent = `· ${PERIOD_LABEL[period]}`;
    try {
      const r = await getJSON(`/api/rank/${encodeURIComponent(name)}?period=${period}`);
      if (!$('rank-num')) return;
      if (r.rank == null) {
        $('rank-num').textContent = 'Unranked';
        $('rank-of').textContent = `No downloads in this period among ${fmt(r.total)} active packages.`;
        $('rank-pct').textContent = ''; $('rank-bar').style.width = '0';
        return;
      }
      $('rank-num').textContent = `#${fmt(r.rank)}`;
      $('rank-of').textContent = `of ${fmt(r.total)} packages downloaded in this period`;
      const pct = r.percentile;
      const top = pct < 0.01 ? '0.01' : pct < 1 ? pct.toFixed(2) : pct.toFixed(1);
      $('rank-pct').textContent = `Top ${top}% of PyPI`;
      $('rank-bar').style.width = `${Math.max(2, 100 - pct)}%`;
    } catch (e) {
      if ($('rank-of')) $('rank-of').textContent = 'Rank is unavailable right now.';
    }
  }

  // numbers with a short count-up, and a flash when a refresh changes them
  function setNum(id, value, animate, prefix = '') {
    const el = $(id);
    if (!el) return;
    const prev = Number(el.dataset.v ?? NaN);
    el.dataset.v = value;
    if (!animate || !Number.isFinite(prev) || prev === value || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = prefix + fmt(value);
      if (Number.isFinite(prev) && prev !== value) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
      return;
    }
    const t0 = performance.now(), dur = 700;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = prefix + fmt(prev + (value - prev) * e);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }

  function renderNumbers(d, first) {
    const t = d.totals, p = d.period;
    $('t-period-label').textContent = p === 'day'
      ? `Downloads · ${dfmt(d.latestDate, { month: 'short', day: 'numeric' })} (latest full day)`
      : `Downloads · ${PERIOD_LABEL[p]}`;
    setNum('t-period', t.period, !first);
    setNum('t-all', t.allTime, !first);
    setNum('t-day', t.lastDay, !first);
    setNum('t-week', t.lastWeek, !first);
    setNum('t-month', t.lastMonth, !first);
    $('t-day-date').textContent = dfmt(d.latestDate);
    $('t-created').textContent = d.meta?.created ? `since ${dfmt(d.meta.created, { month: 'short', year: 'numeric' })}` : '';

    if (t.previous != null && t.previous > 0) {
      const ch = (t.period - t.previous) / t.previous * 100;
      const arrow = ch >= 0 ? '▲' : '▼';
      $('t-delta').innerHTML = `<b>${arrow} ${Math.abs(ch).toFixed(1)}%</b> vs ${PREV_LABEL[p]} (${fmt(t.previous)})`;
    } else if (p === 'all') {
      $('t-delta').textContent = d.firstDate ? `${dfmt(d.firstDate)} – ${dfmt(d.latestDate)}` : '';
    } else $('t-delta').textContent = '';
  }

  // ---------- chart ----------
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  function renderChart(d) {
    const g = d.granularity, pts = d.series;
    const labels = pts.map((x) => x.t);
    const values = pts.map((x) => x.v);
    const blue = css('--blue'), pale = css('--blue-300'), ink2 = css('--ink-2'), grid = css('--sky');

    const bar = g !== 'day' || d.period === 'day';
    // Which bars are the "current" ones (highlighted) or incomplete (paler)?
    const colors = pts.map((x, i) => {
      if (d.period === 'day') return i === pts.length - 1 ? blue : pale;
      if ((g === 'week' || g === 'month') && i === pts.length - 1) return pale; // bucket still filling
      return blue;
    });

    const tickFmt = (i) => {
      const t = labels[i];
      if (g === 'month') return dfmt(t, { month: 'short', year: '2-digit' });
      return dfmt(t, { month: 'short', day: 'numeric' });
    };
    const titleFmt = (i) => {
      const t = labels[i];
      if (g === 'week') return `Week of ${dfmt(t)}${i === labels.length - 1 ? ' (to date)' : i === 0 ? ' (partial)' : ''}`;
      if (g === 'month') return `${dfmt(t, { month: 'long', year: 'numeric' })}${i === labels.length - 1 ? ' (to date)' : ''}`;
      return dfmt(t, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    };

    const title = { day: 'Daily downloads, last 14 days', week: 'Daily downloads, last 7 days', month: 'Daily downloads, last 30 days', year: 'Weekly downloads, last 12 months', all: 'Monthly downloads since creation' }[d.period];
    $('chart-title').textContent = title;
    $('chart-range').textContent = `${dfmt(labels[0].slice(0, 10))} – ${dfmt(labels[labels.length - 1].slice(0, 10))} · UTC`;
    $('chart-foot').textContent = d.period === 'day'
      ? 'The dark bar is the latest complete day.'
      : (g === 'week' || g === 'month') ? 'The pale last bar is still filling up.' : '';

    const cfg = {
      type: bar ? 'bar' : 'line',
      data: {
        labels,
        datasets: [{
          label: 'Downloads', data: values,
          backgroundColor: bar ? colors : 'rgba(31,95,214,0.10)',
          borderColor: blue, borderWidth: bar ? 0 : 2, fill: !bar,
          borderRadius: bar ? { topLeft: 4, topRight: 4 } : 0, borderSkipped: 'bottom',
          pointRadius: bar ? 0 : (pts.length <= 31 ? 3 : 0), pointHoverRadius: 6, pointBackgroundColor: blue, tension: 0.25,
          maxBarThickness: 42, categoryPercentage: 0.86, barPercentage: 0.9,
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 350 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: css('--navy'), padding: 10, displayColors: false,
            titleFont: { family: 'IBM Plex Sans', weight: '600' }, bodyFont: { family: 'IBM Plex Mono' },
            callbacks: { title: (items) => titleFmt(items[0].dataIndex), label: (c) => `${fmt(c.parsed.y)} downloads` },
          },
        },
        scales: {
          x: { grid: { display: false }, border: { color: css('--line') }, ticks: { color: ink2, maxRotation: 0, autoSkipPadding: 14, font: { family: 'IBM Plex Sans', size: 11 }, callback: (v, i) => tickFmt(i) } },
          y: { beginAtZero: true, grid: { color: grid }, border: { display: false }, ticks: { color: ink2, font: { family: 'IBM Plex Mono', size: 11 }, callback: (v) => compact(v), maxTicksLimit: 6 } },
        },
      },
    };
    if (chart && chart.config.type === cfg.type) {
      chart.data = cfg.data; chart.options = cfg.options; chart.update();
    } else {
      if (chart) chart.destroy();
      chart = new Chart($('chart'), cfg);
    }
  }

  // ---------- countries ----------
  let world = null, n2a = null;
  async function loadWorld() {
    if (world) return;
    const [w, codes] = await Promise.all([fetch('/countries-110m.json').then((r) => r.json()), fetch('/numeric-to-iso2.json').then((r) => r.json())]);
    world = topojson.feature(w, w.objects.countries).features.filter((f) => f.properties.name !== 'Antarctica');
    n2a = codes;
  }

  function periodRangeText(d) {
    const w = d.window;
    return w.start === w.end ? dfmt(w.end) : `${dfmt(w.start)} – ${dfmt(w.end)}`;
  }

  async function renderCountries(d) {
    const list = d.countries.filter((c) => c.code);
    const total = d.countries.reduce((s, c) => s + c.v, 0) || 1;
    $('country-range').textContent = periodRangeText(d);
    const top = list.slice(0, 10), max = top[0]?.v || 1;
    $('countries').innerHTML = top.map((c) => `
      <li><span class="nm">${flag(c.code)} ${esc(c.name)}</span>
          <div class="track"><span style="width:${(c.v / max * 100).toFixed(1)}%"></span></div>
          <span class="v">${fmt(c.v)} <small>${(c.v / total * 100).toFixed(1)}%</small></span></li>`).join('')
      || '<li class="muted">No country data for this period.</li>';

    try { await loadWorld(); } catch { $('map').remove(); return; }
    const byCode = new Map(list.map((c) => [c.code, c]));
    const vals = list.map((c) => c.v).filter((v) => v > 0);
    const lo = Math.max(1, d3.min(vals) || 1), hi = Math.max(lo + 1, d3.max(vals) || 2);
    const color = d3.scaleSequentialLog([lo, hi], d3.interpolateRgb('#d4e2fb', '#0a2a6e'));
    const proj = d3.geoNaturalEarth1().fitSize([960, 470], { type: 'FeatureCollection', features: world });
    const path = d3.geoPath(proj);
    const svg = d3.select('#map');
    const tip = $('map-tip');
    svg.selectAll('path').data(world, (f) => f.id).join('path')
      .attr('d', path)
      .attr('fill', (f) => { const c = byCode.get(n2a[f.id]); return c && c.v > 0 ? color(c.v) : '#edf2fa'; })
      .on('mousemove', (ev, f) => {
        const c = byCode.get(n2a[f.id]);
        const box = $('map').getBoundingClientRect(), wrap = $('map').parentElement.getBoundingClientRect();
        tip.hidden = false;
        tip.style.left = `${ev.clientX - wrap.left}px`; tip.style.top = `${ev.clientY - wrap.top}px`;
        tip.innerHTML = `${esc(c?.name || f.properties.name)} · <b>${c ? fmt(c.v) : '0'}</b>${c ? ` (${(c.v / total * 100).toFixed(2)}%)` : ''}`;
        void box;
      })
      .on('mouseleave', () => { tip.hidden = true; });
    $('map-legend').innerHTML = `<span>${compact(lo)}</span><span class="ramp" style="background:linear-gradient(90deg, ${color(lo)}, ${color(Math.sqrt(lo * hi))}, ${color(hi)})"></span><span>${compact(hi)} downloads</span>`;
  }
  const flag = (cc) => (/^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...cc].map((c) => 127397 + c.charCodeAt(0))) : '🌐');

  // ---------- versions ----------
  function renderVersions(d) {
    $('version-range').textContent = periodRangeText(d);
    const total = d.versions.reduce((s, v) => s + v.v, 0) || 1;
    const latest = d.meta?.version;
    $('versions').innerHTML = d.versions.map((v) => `
      <tr class="${v.version === latest ? 'latest' : ''}"><td>${esc(v.version)}</td><td class="r">${fmt(v.v)}</td>
          <td class="r"><span class="share"><i style="width:${(v.v / d.versions[0].v * 100).toFixed(1)}%"></i></span>${(v.v / total * 100).toFixed(1)}%</td></tr>`).join('')
      || '<tr><td colspan="3" class="muted">No downloads in this period.</td></tr>';
  }

  // ---------- misc ----------
  function wireCopy(btnId, getText) {
    const b = $(btnId);
    b.addEventListener('click', async () => {
      const text = getText();
      try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; }
      catch { const r = document.createRange(); r.selectNodeContents(b.previousElementSibling); getSelection().removeAllRanges(); getSelection().addRange(r); b.textContent = 'Selected'; }
      setTimeout(() => { b.textContent = 'Copy'; }, 1500);
    });
  }

  // ---------- boot ----------
  wireSearch('search-top', 'q-top', 'suggest-top');
  refreshStatus();
  setInterval(refreshStatus, REFRESH_MS);
  route();
})();
