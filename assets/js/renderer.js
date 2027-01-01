/* ===========================================================
 * Renderer — turns audit + competitor data into the UI.
 * =========================================================== */

(function (global) {
  'use strict';

  const CK = global.SERPSCOPE.checks;

  // Color helpers
  function gradeColor(g) {
    return { A: '#00d4aa', B: '#6aff9a', C: '#ffb547', D: '#ff8a3d', F: '#ff5b6b' }[g] || '#9aa7c1';
  }

  const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

  function tagline(audit, actions) {
    if (audit.index.verdict === 'no') return 'Google can’t list this page as it stands. Fix that before anything else.';
    const urgent = actions.filter((a) => a.priority === 'P0' || a.priority === 'P1').length;
    if (urgent) return `Start with the ${urgent === 1 ? 'urgent item' : `${urgent} urgent items`} at the top of the action plan.`;
    if (actions.length) return `Nothing urgent. The action plan has ${count(actions.length, 'smaller improvement')}.`;
    return 'No problems found.';
  }

  // ── Hero & gauge ───────────────────────────────────────────
  function drawGauge(canvas, score, color) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2;
    const r = Math.min(w, h) / 2 - 16;
    // background ring
    ctx.lineWidth = 14;
    ctx.strokeStyle = '#1f2c4a';
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI * 0.75, Math.PI * 0.75);
    ctx.stroke();
    // value
    const t = score / 100;
    const end = -Math.PI * 0.75 + (Math.PI * 1.5) * t;
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, color);
    grad.addColorStop(1, color + 'cc');
    ctx.strokeStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI * 0.75, end);
    ctx.stroke();
    // score text
    ctx.fillStyle = '#e6ecf5';
    ctx.font = '700 48px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(score), cx, cy - 8);
    ctx.font = '500 11px Inter, sans-serif';
    ctx.fillStyle = '#9aa7c1';
    ctx.fillText('SERPSCOPE INDEX', cx, cy + 24);
  }

  function renderHero(audit, rank, actions) {
    const t = audit;
    document.getElementById('hero-target').textContent = t.host;
    document.getElementById('hero-tagline').textContent = tagline(t, actions);
    document.getElementById('kpi-score').textContent = t.composite;
    const ranked = rank.total > 1;
    document.getElementById('kpi-rank').textContent = ranked ? `#${rank.position}` : '—';
    document.getElementById('kpi-rank-of').textContent = ranked ? `of ${rank.total} sites` : 'no competitors compared';
    const critical = actions.filter((a) => a.priority === 'P0').length;
    const quick = actions.filter((a) => a.quickwin).length;
    document.getElementById('kpi-critical').textContent = critical;
    document.getElementById('kpi-wins').textContent = quick;

    const note = document.getElementById('score-note');
    note.textContent = !t.scoring ? 'This saved audit used older scoring, so its score can’t be compared with new ones.'
      : t.capped ? `The score stays at ${t.composite} or lower until Google can index the page.` : '';
    note.hidden = !note.textContent;

    const grade = document.getElementById('grade-badge');
    grade.textContent = `Grade ${t.grade}`;
    grade.className = 'grade-badge ' + t.grade;

    drawGauge(document.getElementById('gauge'), t.composite, gradeColor(t.grade));

    document.getElementById('report-meta').textContent =
      `Audited ${new Date(t.timestamp).toLocaleString()} · ${t.url}`;
  }

  // ── Can Google index this page? ────────────────────────────
  function renderIndexVerdict({ index }) {
    const badge = document.getElementById('index-answer');
    badge.textContent = { yes: 'Yes', maybe: 'Probably', no: 'No' }[index.verdict];
    badge.className = 'badge ' + { yes: 'good', maybe: 'warn', no: 'bad' }[index.verdict];
    renderAuditGrid('index-grid', index.checks);
  }

  // ── Scorecards ─────────────────────────────────────────────
  // A category that wasn't measured gives its weight to the others.
  function renderScorecards(audit) {
    const keys = Object.keys(CK.WEIGHTS);
    const measured = keys.filter((k) => audit.categories[k].score != null).reduce((n, k) => n + CK.WEIGHTS[k], 0);
    document.getElementById('scorecards').innerHTML = keys.map((key) => {
      const { score, details } = audit.categories[key];
      const title = `<span class="scorecard-title">${CK.LABELS[key]}</span>`;
      if (score == null) {
        return `<div class="scorecard">
          <div class="scorecard-head">${title}</div>
          <div class="scorecard-score unmeasured">Not measured</div>
          <p class="scorecard-note">Add a Moz API token in Settings to include links from other sites. Until then, this doesn’t affect the score.</p>
        </div>`;
      }
      const grade = CK.gradeOf(score);
      const color = gradeColor(grade);
      const tally = (status) => details.filter((d) => d.status === status).length;
      return `<div class="scorecard">
        <div class="scorecard-head">${title}<span class="scorecard-weight">${Math.round(CK.WEIGHTS[key] / measured * 100)}% of the score</span></div>
        <div class="scorecard-score" style="color:${color}">${score}<span class="scorecard-grade" style="color:${color}">·${grade}</span></div>
        <div class="scorecard-bar"><div class="scorecard-bar-fill" style="width:${score}%;background:${color}"></div></div>
        <div class="scorecard-meta"><span>${tally('pass')} passed</span><span>${tally('warn') + tally('fail')} to improve</span></div>
      </div>`;
    }).join('');
  }

  // ── Competitor chart ───────────────────────────────────────
  const COLORS = { onpage: '#00d4aa', technical: '#6aa1ff', content: '#b779ff', offpage: '#ffb547' };
  const PALETTE = ['#00d4aa', '#6aa1ff', '#b779ff', '#ffb547', '#ff5b6b', '#6aff9a'];

  let chartInst = null;
  function renderCompetitorChart(target, comps, mode = 'radar') {
    const canvas = document.getElementById('competitor-chart');
    const ctx = canvas.getContext('2d');
    if (chartInst) { chartInst.destroy(); chartInst = null; }
    const { rows } = CK.compare([target, ...comps]);
    const all = [...rows].sort((a, b) => (b.audit === target) - (a.audit === target)); // the audited site keeps its colour
    const keys = Object.keys(CK.WEIGHTS).filter((k) => all.every((s) => s.categories[k].score != null));
    const color = (i) => PALETTE[i % PALETTE.length];
    const legend = { position: 'bottom', labels: { color: '#9aa7c1', font: { family: 'Inter', size: 11 }, boxWidth: 12 } };
    const axis = (title) => ({ title: { display: true, text: title, color: '#9aa7c1' }, min: 0, max: 100, ticks: { color: '#6b7997' }, grid: { color: '#1f2c4a' } });

    if (mode === 'radar') {
      chartInst = new Chart(ctx, {
        type: 'radar',
        data: {
          labels: keys.map((k) => CK.LABELS[k]),
          datasets: all.map((s, i) => ({
            label: s.host,
            data: keys.map((k) => s.categories[k].score),
            borderColor: color(i),
            backgroundColor: color(i) + (i === 0 ? '33' : '11'),
            borderWidth: i === 0 ? 2.5 : 1.5,
            pointRadius: i === 0 ? 4 : 2,
            pointBackgroundColor: color(i),
          })),
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend },
          scales: {
            r: {
              min: 0, max: 100,
              ticks: { color: '#6b7997', backdropColor: 'transparent', stepSize: 25, font: { size: 10 } },
              grid: { color: '#1f2c4a' },
              angleLines: { color: '#1f2c4a' },
              pointLabels: { color: '#9aa7c1', font: { family: 'Inter', size: 11 } },
            },
          },
        },
      });
    } else if (mode === 'bars') {
      chartInst = new Chart(ctx, {
        type: 'bar',
        data: {
          labels: all.map((s) => s.host),
          datasets: keys.map((k) => ({ label: CK.LABELS[k], data: all.map((s) => s.categories[k].score), backgroundColor: COLORS[k] })),
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend },
          scales: {
            x: { ticks: { color: '#9aa7c1', font: { size: 10 } }, grid: { color: '#1f2c4a' } },
            y: { min: 0, max: 100, ticks: { color: '#6b7997' }, grid: { color: '#1f2c4a' } },
          },
        },
      });
    } else if (mode === 'matrix') {
      // Bubble size shows the overall score.
      chartInst = new Chart(ctx, {
        type: 'bubble',
        data: {
          datasets: all.map((s, i) => ({
            label: s.host,
            data: [{ x: s.categories.content.score, y: s.categories.technical.score, r: 6 + s.composite / 8 }],
            backgroundColor: color(i) + 'aa',
            borderColor: color(i),
            borderWidth: 1.5,
          })),
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend, tooltip: { callbacks: { label: (c) => `${c.dataset.label} — content ${c.parsed.x}, tech ${c.parsed.y}` } } },
          scales: { x: axis('Content Score'), y: axis('Technical Score') },
        },
      });
    }
  }

  function renderRankTable(target, comps) {
    const { rows, without } = CK.compare([target, ...comps]);
    const cell = (score, color) => (score == null ? '<td class="muted">—</td>'
      : `<td>${score}<div class="bar-mini"><div class="bar-mini-fill" style="width:${score}%;background:${color}"></div></div></td>`);
    document.querySelector('#rank-table tbody').innerHTML = rows.map((s, i) => {
      const self = s.audit === target;
      return `<tr${self ? ' class="self"' : ''}>
        <td>#${i + 1}</td>
        <td class="domain">${escapeHtml(s.host)}${self ? ' <span class="badge">YOU</span>' : ''}</td>
        <td class="score-cell">${s.composite} <span style="color:${gradeColor(s.grade)}">${s.grade}</span></td>
        ${Object.keys(CK.WEIGHTS).map((k) => cell(s.categories[k].score, COLORS[k])).join('')}
      </tr>`;
    }).join('');
    const note = document.getElementById('rank-note');
    const what = without.map((k) => ({ speed: 'speed', offpage: 'links from other sites' }[k])).join(' and ');
    note.hidden = !what;
    note.textContent = what ? `Left out of this comparison, because it couldn’t be measured for every site: ${what}. Scores here can differ from the one at the top.` : '';
  }

  function rankOf(target, comps) {
    const { rows } = CK.compare([target, ...comps]);
    return { position: rows.findIndex((r) => r.audit === target) + 1, total: rows.length };
  }

  // ── Audit grid ─────────────────────────────────────────────
  const ICONS = { fail: ['✕', 'Problem'], warn: ['!', 'Could be better'], pass: ['✓', 'Passed'], info: ['i', 'For information'] };
  const clip = (text, max = 420) => (text.length > max ? text.slice(0, max).trimEnd() + '…' : text);

  function auditItemHtml({ status, title, detail, value = '' }) {
    const [icon, meaning] = ICONS[status];
    return `<div class="audit-item ${status}">
      <div class="audit-icon" role="img" aria-label="${meaning}">${icon}</div>
      <div class="audit-body">
        <div class="audit-title">${escapeHtml(title)}</div>
        <div class="audit-detail">${escapeHtml(clip(String(detail)))}</div>
      </div>
      ${value === '' ? '' : `<div class="audit-value">${escapeHtml(value)}</div>`}
    </div>`;
  }

  // Problems first.
  function renderAuditGrid(elId, items) {
    const order = Object.keys(ICONS);
    const sorted = [...items].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
    document.getElementById(elId).innerHTML = sorted.map(auditItemHtml).join('');
  }

  // ── Actions ────────────────────────────────────────────────
  let allActions = [];
  function renderActions(actions) {
    allActions = actions;
    applyActionFilter('all');
  }

  function applyActionFilter(filter) {
    const root = document.getElementById('actions-list');
    const list = allActions.filter((a) => {
      if (filter === 'all') return true;
      if (filter === 'quickwin') return a.quickwin;
      return a.priority === filter;
    });
    const nothing = allActions.length ? 'No actions match this filter.' : 'Nothing to fix. This page passed every check.';
    root.innerHTML = list.map(actionCardHtml).join('') || `<div class="muted center" style="padding:30px">${nothing}</div>`;
  }

  // ── Site crawl report ──────────────────────────────────────
  function shortUrl(u) {
    try { const x = new URL(u); return (x.pathname + x.search) || '/'; } catch { return u; }
  }

  function urlList(urls, cap = 25) {
    if (!urls || !urls.length) return '';
    const shown = urls.slice(0, cap).map((u) => `<li><a href="${escapeHtml(u)}" target="_blank" rel="noopener">${escapeHtml(shortUrl(u))}</a></li>`).join('');
    const more = urls.length > cap ? `<li class="muted">+${urls.length - cap} more</li>` : '';
    return `<ul class="crawl-url-list">${shown}${more}</ul>`;
  }

  function issueBlock(title, body, count, tone = 'warn') {
    if (!count) return '';
    return `<details class="crawl-issue ${tone}">
      <summary><span class="crawl-issue-count ${tone}">${count}</span> ${escapeHtml(title)}</summary>
      <div class="crawl-issue-body">${body}</div>
    </details>`;
  }

  function actionCardHtml(a) {
    return `<div class="action-card" data-priority="${a.priority}">
      <div class="action-priority">
        <span class="pill ${a.priority.toLowerCase()}">${a.priority}</span>
        <div class="action-impact-label">Impact</div>
        <div class="action-impact-val">${a.impact}</div>
      </div>
      <div class="action-body">
        <h4>${escapeHtml(a.title)}</h4>
        <p><b>Problem.</b> ${escapeHtml(a.problem)}</p>
        <p><b>Recommendation.</b> ${escapeHtml(a.fix)}</p>
        ${a.steps && a.steps.length ? `<ol class="action-steps">${a.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>` : ''}
        <div class="action-tags">
          <span class="action-tag">${escapeHtml(a.category)}</span>
          ${a.quickwin ? '<span class="action-tag" style="color:#00d4aa">quick-win</span>' : ''}
        </div>
      </div>
      <div class="action-meta"><span class="action-effort">⏱ ${escapeHtml(a.effort)}</span></div>
    </div>`;
  }

  function renderSiteCrawl(site, actions, meta) {
    const wrap = document.getElementById('site-crawl-wrap');
    if (!wrap) return;
    wrap.hidden = false;

    const tile = (label, value, tone) =>
      `<div class="crawl-stat ${tone || ''}"><div class="crawl-stat-val">${value}</div><div class="crawl-stat-label">${escapeHtml(label)}</div></div>`;

    const dupCount = site.duplicateTitles.reduce((s, d) => s + d.urls.length, 0);
    const summary = document.getElementById('site-crawl-summary');
    summary.innerHTML = [
      tile('Pages crawled', site.pageCount, 'good'),
      tile('Avg page score', site.avgComposite, site.avgComposite >= 65 ? 'good' : 'warn'),
      tile('In sitemap', meta.sitemapCount, ''),
      tile('Dup. titles', dupCount, dupCount ? 'bad' : 'good'),
      tile('Thin pages', site.thinPages.length, site.thinPages.length ? 'warn' : 'good'),
      tile('Orphan pages', site.orphans.length, site.orphans.length ? 'warn' : 'good'),
      tile('Not indexable', site.noindexPages.length, site.noindexPages.length ? 'warn' : 'good'),
      tile('Failed', site.failed.length, site.failed.length ? 'bad' : 'good'),
    ].join('');

    // Issue accordions
    const issues = [
      issueBlock('Duplicate title tags',
        site.duplicateTitles.map((d) => `<div class="crawl-dup"><div class="crawl-dup-val">“${escapeHtml(d.value)}” <span class="muted">×${d.urls.length}</span></div>${urlList(d.urls)}</div>`).join(''),
        site.duplicateTitles.length, 'bad'),
      issueBlock('Duplicate meta descriptions',
        site.duplicateDescriptions.map((d) => `<div class="crawl-dup"><div class="crawl-dup-val">“${escapeHtml(d.value.slice(0, 120))}…” <span class="muted">×${d.urls.length}</span></div>${urlList(d.urls)}</div>`).join(''),
        site.duplicateDescriptions.length, 'warn'),
      issueBlock('Duplicate H1 headings',
        site.duplicateH1s.map((d) => `<div class="crawl-dup"><div class="crawl-dup-val">“${escapeHtml(d.value)}” <span class="muted">×${d.urls.length}</span></div>${urlList(d.urls)}</div>`).join(''),
        site.duplicateH1s.length, 'warn'),
      issueBlock('Thin pages (< 300 words)',
        `<ul class="crawl-url-list">${site.thinPages.slice(0, 40).map((p) => `<li><a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">${escapeHtml(shortUrl(p.url))}</a> <span class="muted">${p.words} words</span></li>`).join('')}</ul>`,
        site.thinPages.length, 'warn'),
      issueBlock('Pages missing a title', urlList(site.missingTitle), site.missingTitle.length, 'bad'),
      issueBlock('Pages missing a meta description', urlList(site.missingDesc), site.missingDesc.length, 'warn'),
      issueBlock('Pages missing an H1', urlList(site.missingH1), site.missingH1.length, 'warn'),
      issueBlock('Pages missing a canonical tag', urlList(site.missingCanonical), site.missingCanonical.length, 'warn'),
      issueBlock('Pages Google can’t index', urlList(site.noindexPages), site.noindexPages.length, 'warn'),
      issueBlock('Potential orphan pages (in sitemap, not internally linked)', urlList(site.orphans), site.orphans.length, 'warn'),
      issueBlock('Pages served over HTTP', urlList(site.httpPages), site.httpPages.length, 'bad'),
      issueBlock('Pages that failed to fetch',
        `<ul class="crawl-url-list">${site.failed.map((f) => `<li>${escapeHtml(shortUrl(f.url))} <span class="muted">${escapeHtml(f.error || '')}</span></li>`).join('')}</ul>`,
        site.failed.length, 'bad'),
    ].join('');

    // Per-page table (worst first)
    const rows = site.pages.slice()
      .sort((a, b) => (a.composite || 0) - (b.composite || 0))
      .map((p) => {
        const s = p.signals;
        const flags = [];
        if (p.index.verdict === 'no') flags.push('not indexable');
        if (!s.title) flags.push('no title');
        if (!s.metaDesc) flags.push('no desc');
        if (!s.headings.h1.length) flags.push('no H1');
        if (s.needsJs) flags.push('needs JavaScript');
        else if (s.wordCount < 300) flags.push('thin');
        if (!s.canonicals.length) flags.push('no canonical');
        return `<tr>
          <td class="domain"><a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">${escapeHtml(shortUrl(p.url))}</a></td>
          <td class="score-cell">${p.composite} <span style="color:${gradeColor(p.grade)}">${p.grade}</span></td>
          <td>${s.wordCount || 0}</td>
          <td>${(s.title || '').length}</td>
          <td>${flags.length ? flags.map((f) => `<span class="crawl-flag">${escapeHtml(f)}</span>`).join(' ') : '<span class="muted">clean</span>'}</td>
        </tr>`;
      }).join('');

    const cappedNote = site.capped ? ` · crawl hit the page cap — raise “Max pages” to go deeper` : '';
    const body = document.getElementById('site-crawl-body');
    body.innerHTML = `
      <div class="crawl-meta muted small">Entry: ${escapeHtml(meta.startUrl)} · ${site.pageCount} audited · ${meta.discovered} discovered · robots.txt ${site.robotsOk ? 'found' : 'not found'}${cappedNote}</div>
      <div class="crawl-issues">${issues || '<p class="muted">No site-wide issues detected across crawled pages. 🎉</p>'}</div>
      ${actions && actions.length ? `<h4 class="crawl-subhead">Site-wide action plan</h4><div class="actions-list">${actions.map(actionCardHtml).join('')}</div>` : ''}
      <h4 class="crawl-subhead">All crawled pages <span class="muted small">(weakest first)</span></h4>
      <div class="rank-table-wrap">
        <table class="rank-table">
          <thead><tr><th>Page</th><th>Score</th><th>Words</th><th>Title ch</th><th>Issues</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  function hideSiteCrawl() {
    const wrap = document.getElementById('site-crawl-wrap');
    if (wrap) wrap.hidden = true;
  }

  // ── Last-run metadata ──────────────────────────────────────
  function renderLastRunMeta(audit) {
    document.getElementById('last-run-meta').textContent =
      `Last: ${audit.host} · ${audit.composite} (${audit.grade}) · ${new Date(audit.timestamp).toLocaleDateString()}`;
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }

  global.SERPSCOPE = global.SERPSCOPE || {};
  global.SERPSCOPE.renderer = {
    renderHero, renderIndexVerdict, renderScorecards, renderCompetitorChart, renderRankTable,
    rankOf, auditItemHtml, renderAuditGrid, renderActions, applyActionFilter,
    renderSiteCrawl, hideSiteCrawl,
    renderLastRunMeta, escapeHtml,
  };
})(window);
