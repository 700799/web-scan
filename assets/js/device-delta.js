/* ===========================================================
 * SERPSCOPE — Mobile vs Desktop delta panel.
 *
 * Pure-render module. Consumes the mobile + desktop Lighthouse
 * runs the engine already fetches on every audit
 * (`target.lighthouse.{mobile,desktop}`) and surfaces the
 * divergences that hurt mobile rankings:
 *
 *   • Category-score deltas (perf / a11y / best-pract / seo / pwa)
 *   • Core Web Vitals gap per metric, with red-flag thresholds
 *   • Audits that pass on one device but fail on the other
 *
 * No new fetches. Renders into a single `<div id="device-delta">`.
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  const CAT_LABELS = {
    performance:   'Performance',
    accessibility: 'Accessibility',
    bestPractices: 'Best Practices',
    seo:           'SEO',
    pwa:           'PWA',
  };

  // Each row: percentage gap threshold above which mobile is flagged
  // as materially worse. `flagAbs` overrides for unitless metrics (CLS).
  const CWV_ROWS = [
    { key: 'lcp',  label: 'LCP',  flagPct: 25 },
    { key: 'cls',  label: 'CLS',  flagAbs: 0.1, decimals: 2 },
    { key: 'inp',  label: 'INP',  flagPct: 50 },
    { key: 'fcp',  label: 'FCP',  flagPct: 25 },
    { key: 'tbt',  label: 'TBT',  flagPct: 50 },
    { key: 'ttfb', label: 'TTFB', flagPct: 50 },
  ];

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function scoreDeltaClass(delta) {
    if (delta == null) return 'muted';
    if (delta >= 0)    return 'good';
    if (delta <= -10)  return 'bad';
    return 'warn';
  }
  function fmtDelta(delta, suffix = '') {
    if (delta == null) return '—';
    const s = delta > 0 ? '+' : '';
    return s + delta + suffix;
  }

  function renderScores(m, d) {
    const rows = Object.entries(CAT_LABELS).map(([k, label]) => {
      const mv = m.scores[k];
      const dv = d.scores[k];
      const delta = (mv != null && dv != null) ? (mv - dv) : null;
      const cls = scoreDeltaClass(delta);
      // Bar represents |delta| (cap 50pt for visual scale).
      const barW = delta == null ? 0 : Math.min(50, Math.abs(delta));
      const barDir = delta == null || delta === 0 ? '' : (delta > 0 ? 'pos' : 'neg');
      return `<tr>
        <td>${esc(label)}</td>
        <td class="num">${mv != null ? mv : '—'}</td>
        <td class="num">${dv != null ? dv : '—'}</td>
        <td class="num delta ${cls}">${fmtDelta(delta)}</td>
        <td class="delta-bar-cell"><span class="delta-bar ${barDir}" style="width:${barW * 2}%"></span></td>
      </tr>`;
    }).join('');
    return `<table class="rank-table device-delta-table">
      <thead><tr><th>Category</th><th class="num">Mobile</th><th class="num">Desktop</th><th class="num">Δ</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  }

  function renderCWV(m, d) {
    const rows = CWV_ROWS.map((r) => {
      const mm = m.metrics?.[r.key];
      const dd = d.metrics?.[r.key];
      if (!mm && !dd) return '';
      const mv = mm?.numericValue ?? null;
      const dv = dd?.numericValue ?? null;
      const mDisp = mm?.displayValue ?? '—';
      const dDisp = dd?.displayValue ?? '—';
      let cls = '';
      let deltaStr = '—';
      if (mv != null && dv != null) {
        if (r.flagAbs != null) {
          // Absolute-delta metric (CLS).
          const abs = mv - dv;
          deltaStr = (abs > 0 ? '+' : '') + abs.toFixed(r.decimals || 2);
          if (mv > dv && Math.abs(abs) >= r.flagAbs)  cls = 'bad';
          else if (mv > dv)                            cls = 'warn';
          else                                         cls = 'good';
        } else if (dv > 0) {
          // Percent-gap metric (time-based).
          const pct = ((mv - dv) / dv) * 100;
          deltaStr = (pct > 0 ? '+' : '') + Math.round(pct) + '%';
          if (pct >= r.flagPct) cls = 'bad';
          else if (pct > 0)     cls = 'warn';
          else                  cls = 'good';
        }
      }
      return `<tr>
        <td>${esc(r.label)}</td>
        <td class="num">${esc(mDisp)}</td>
        <td class="num">${esc(dDisp)}</td>
        <td class="num delta ${cls}">${esc(deltaStr)}</td>
      </tr>`;
    }).filter(Boolean).join('');
    return `<table class="rank-table device-delta-table">
      <thead><tr><th>Metric</th><th class="num">Mobile</th><th class="num">Desktop</th><th class="num">Δ vs desktop</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  }

  function auditMap(strategy) {
    const m = new Map();
    (strategy.opportunities || []).forEach((o) => m.set(o.id, { title: o.title, score: o.score }));
    (strategy.diagnostics || []).forEach((d) => { if (!m.has(d.id)) m.set(d.id, { title: d.title, score: d.score }); });
    return m;
  }

  function renderDiverging(m, d) {
    const mMap = auditMap(m);
    const dMap = auditMap(d);
    const ids = new Set([...mMap.keys(), ...dMap.keys()]);
    const failsOnMobile = [];
    const failsOnDesktop = [];
    ids.forEach((id) => {
      const ms = mMap.get(id)?.score;
      const ds = dMap.get(id)?.score;
      if (ms == null || ds == null) return;
      const title = mMap.get(id)?.title || dMap.get(id)?.title || id;
      if (ms < 0.5 && ds >= 0.9)      failsOnMobile.push({ id, title, ms, ds });
      else if (ds < 0.5 && ms >= 0.9) failsOnDesktop.push({ id, title, ms, ds });
    });
    failsOnMobile.sort((a, b) => a.ms - b.ms);
    failsOnDesktop.sort((a, b) => a.ds - b.ds);

    if (!failsOnMobile.length && !failsOnDesktop.length) {
      return `<p class="muted small">No diverging audits — mobile and desktop pass/fail the same Lighthouse checks.</p>`;
    }
    const cap = 15;
    const col = (rows, title) => `<div class="device-delta-col">
      <h5>${esc(title)} <span class="crawl-count">${rows.length}</span></h5>
      ${rows.length
        ? `<ul class="device-delta-list">${rows.slice(0, cap).map((r) =>
            `<li><span class="device-delta-id">${esc(r.id)}</span><span class="device-delta-title">${esc(r.title)}</span></li>`).join('')}</ul>
          ${rows.length > cap ? `<p class="muted small">+${rows.length - cap} more</p>` : ''}`
        : `<p class="muted small">none</p>`}
    </div>`;
    return `<div class="device-delta-cols">
      ${col(failsOnMobile,  'Fails on mobile · passes on desktop')}
      ${col(failsOnDesktop, 'Fails on desktop · passes on mobile')}
    </div>`;
  }

  function render(target, rootId = 'device-delta') {
    const root = document.getElementById(rootId);
    if (!root) return;
    const m = target?.lighthouse?.mobile;
    const d = target?.lighthouse?.desktop;
    if (!m || !d) {
      root.innerHTML = `<p class="muted small">Mobile + desktop comparison requires both Lighthouse strategies. Run an audit with PageSpeed Insights enabled.</p>`;
      return;
    }
    root.innerHTML = `
      <div class="device-delta-section">
        <h4>Category scores</h4>
        ${renderScores(m, d)}
      </div>
      <div class="device-delta-section">
        <h4>Core Web Vitals · lab metrics</h4>
        ${renderCWV(m, d)}
      </div>
      <div class="device-delta-section">
        <h4>Diverging audits</h4>
        ${renderDiverging(m, d)}
      </div>`;
  }

  SS.deviceDelta = { render };
})(window);
