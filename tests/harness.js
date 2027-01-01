/* Test harness: runs the real app in Chromium against local stand-ins for the
 * services it talks to. Nothing leaves the machine.
 *
 *   node --test                          test the working tree
 *   APP_REF=origin/main node --test      test any committed version
 *
 * The allOrigins stand-in follows that project's published source
 * (app/get-page.js and app/process-request.js):
 *   /raw  always answers 200, with an empty body when the site returned an error
 *   /get  always answers 200, with the site's real status in status.http_code
 *   both are cacheable for an hour unless disableCache is set
 * codetabs answers 400 whenever the site's own answer wasn't a success, and
 * corsproxy passes the site's status through.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const REF = process.env.APP_REF || '';
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8' };
const SERVICES = {
  'https://api.allorigins.win': '/~allorigins',
  'https://corsproxy.io': '/~corsproxy',
  'https://api.codetabs.com': '/~codetabs',
  'https://www.googleapis.com': '/~google',
  'https://api.moz.com': '/~moz',
};

function readApp(file) {
  try {
    if (!REF) return fs.readFileSync(path.join(ROOT, file), 'utf8');
    return execFileSync('git', ['show', `${REF}:${file}`], { cwd: ROOT, maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  } catch { return null; }
}

/* The pretend internet. Sites are keyed by origin, then by path. A page is an
 * HTML string, { status, type, body, headers }, { redirect }, or a function
 * returning any of those. Unlisted paths are 404s; unlisted origins don't resolve. */
function createWorld(sites = {}) {
  const world = {
    sites,
    down: new Set(),      // relays that are out of service
    headerShape: 'objects',
    psi: () => ({ status: 429, json: { error: { code: 429, message: "Quota exceeded for quota metric 'Queries' and limit 'Queries per day' of service 'pagespeedonline.googleapis.com'" } } }),
    moz: null,
    latency: 0,
    log: [],              // every request that reached a site: { relay, url, at }
    inFlight: 0,
    maxInFlight: 0,
    requests(filter = '') { return world.log.map((r) => r.url).filter((u) => u.includes(filter)); },
    visit(url, relay) {
      world.log.push({ relay, url, at: Date.now() });
      let current = url;
      const redirects = [];
      for (let hop = 0; hop < 10; hop++) {
        const u = new URL(current);
        const site = world.sites[u.origin];
        if (!site) return { error: { code: 'ENOTFOUND' } };
        let page = site[u.pathname + u.search] ?? site[u.pathname] ?? site['*'] ?? { status: 404, body: '<h1>Not found</h1>' };
        if (typeof page === 'function') page = page(u);
        if (typeof page === 'string') page = { body: page };
        if (page.redirect) { redirects.push(page.redirect); current = new URL(page.redirect, current).href; continue; }
        return { status: page.status || 200, type: page.type || 'text/html; charset=utf-8', body: page.body ?? '', headers: page.headers || {}, url: current, redirects };
      }
      return { error: { code: 'ERR_TOO_MANY_REDIRECTS' } };
    },
  };
  return world;
}

function answer(world, base, req, res) {
  const u = new URL(req.url, base);
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*', ...headers });
    res.end(body);
  };
  const json = (status, data, headers = {}) => send(status, JSON.stringify(data), { 'content-type': 'application/json; charset=utf-8', ...headers });
  if (req.method === 'OPTIONS') return send(204, '');
  const at = (prefix) => (u.pathname.startsWith(prefix) ? u.pathname.slice(prefix.length) : null);
  const tail = (marker) => decodeURIComponent(req.url.split(marker)[1] || '');
  const ok = (r) => r.status >= 200 && r.status < 300;
  let p;

  if ((p = at('/~allorigins')) != null) {
    if (world.down.has('allorigins')) return send(522, '');
    const r = world.visit(u.searchParams.get('url'), 'allorigins');
    const maxAge = u.searchParams.get('disableCache') ? 0 : Math.max(300, Number(u.searchParams.get('cacheMaxAge')) || 3600);
    const cache = { 'cache-control': `public, max-age=${maxAge}, stale-if-error=600` };
    if (r.error) return json(200, { contents: null, status: { error: r.error, response_time: 1 } }, cache);
    if (p === '/raw') return send(200, ok(r) ? r.body : '', { ...cache, ...(ok(r) ? { 'content-type': r.type } : {}) });
    return json(200, { contents: r.body, status: { url: ok(r) ? u.searchParams.get('url') : r.url, content_type: r.type, content_length: Buffer.byteLength(r.body), http_code: r.status, response_time: 1 } }, cache);
  }
  if ((p = at('/~corsproxy')) != null) {
    if (world.down.has('corsproxy')) return send(503, '');
    const r = world.visit(u.searchParams.get('url') || tail('?'), 'corsproxy');
    return r.error ? send(502, '') : send(r.status, r.body, { 'content-type': r.type, ...r.headers });
  }
  if ((p = at('/~codetabs')) != null) {
    if (world.down.has('codetabs')) return send(503, '');
    if (p.startsWith('/v1/headers')) {
      const r = world.visit(u.searchParams.get('domain'), 'codetabs');
      if (r.error) return send(400, '');
      // The service's documentation describes one object per redirect hop, keyed
      // by header name. Lists of { name, value } have been seen too.
      const hops = [...r.redirects.map((to) => [['HTTP/2 301', ''], ['location', to]]), [[`HTTP/2 ${r.status}`, ''], ['content-type', r.type], ...Object.entries(r.headers)]];
      return json(200, world.headerShape === 'pairs' ? hops.flat().map(([name, value]) => ({ name, value })) : hops.map(Object.fromEntries));
    }
    const r = world.visit(tail('quest='), 'codetabs');
    return r.error || !ok(r) ? send(400, '') : send(200, r.body, { 'content-type': r.type });
  }
  if ((p = at('/~google')) != null) { const r = world.psi(u.searchParams); return json(r.status || 200, r.json); }
  if ((p = at('/~moz')) != null) { if (!world.moz) return json(401, {}); return json(200, world.moz()); }

  const file = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  let body = readApp(file);
  if (body == null) return send(404, '');
  if (file.endsWith('.js')) for (const [host, prefix] of Object.entries(SERVICES)) body = body.replaceAll(host, base + prefix);
  if (file === 'index.html') {
    body = body.replace(/<script[^>]+src="https?:[^>]+><\/script>/g, '').replace(/<link[^>]+href="https?:[^>]+>/g, '')
      .replace('</head>', '<script>window.Chart = class { constructor(c, cfg) { (window.__charts ||= []).push(cfg); } destroy() {} };</script></head>');
  }
  return send(200, body, { 'content-type': TYPES[path.extname(file)] || 'text/plain', 'cache-control': 'no-store' });
}

let browser;
async function openApp(world, { storage = null, viewport = { width: 1280, height: 900 }, scale = 1 } = {}) {
  browser ||= await chromium.launch({ args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
  let base = '';
  const server = http.createServer((req, res) => {
    const relayed = /^\/~(allorigins|corsproxy|codetabs)/.test(req.url) && req.method === 'GET';
    if (!relayed) return answer(world, base, req, res);
    world.inFlight++; world.maxInFlight = Math.max(world.maxInFlight, world.inFlight);
    res.on('close', () => { world.inFlight--; });
    if (world.latency) setTimeout(() => answer(world, base, req, res), world.latency); else answer(world, base, req, res);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;

  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, acceptDownloads: true });
  if (storage) await context.addInitScript((s) => { if (!localStorage.getItem('__seeded')) { Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))); localStorage.setItem('__seeded', '1'); } }, storage);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/');

  const app = {
    page, world, errors, base,
    fill: (values) => page.evaluate((v) => Object.entries(v).forEach(([id, value]) => {
      const el = document.getElementById(id);
      if (!el) throw new Error(`no field #${id}`);
      el.value = value; el.dispatchEvent(new Event('change', { bubbles: true }));
    }), values),
    async start({ url, depth, perf = 'local', keywords = '', competitors = [], timeout, ...fields }) {
      await app.fill({ 'target-url': url, 'perf-source': perf, 'industry-kw': keywords, ...(depth ? { 'audit-depth': depth } : {}), ...fields });
      await page.evaluate((list) => document.querySelectorAll('.competitor-url').forEach((i, n) => { i.value = list[n] || ''; }), competitors);
      await page.evaluate(() => document.getElementById('run-audit').click());
    },
    async finished(timeout = 20000) {
      await page.waitForFunction(() => !document.getElementById('run-audit').disabled, null, { timeout });
      return app.look();
    },
    async audit(opts) { await app.start(opts); return app.finished(opts.timeout); },
    look: () => page.evaluate(() => ({
      report: !document.getElementById('report').hidden,
      status: document.getElementById('status-text').textContent,
      log: [...document.querySelectorAll('#progress-log li')].map((l) => l.textContent.trim()),
      error: (() => { const e = document.getElementById('audit-error'); return e && !e.hidden ? e.innerText : ''; })(),
      score: parseInt(document.getElementById('kpi-score').textContent, 10),
      todos: [...document.querySelectorAll('#actions-list .action-card')].map((c) => `${c.dataset.priority} ${c.querySelector('h4').textContent}`),
    })),
    text: (selector) => page.evaluate((s) => { const e = document.querySelector(s); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, selector),
    /* Audit a page straight through the engine and hand back the raw result. */
    analyze: (url, opts = {}) => page.evaluate(async ([u, o]) => {
      const { analyzer, checks } = window.SERPSCOPE;
      const a = await analyzer.auditSite(u, { usePsi: false, fetchMoz: false, ...o });
      delete a._rawHtml;
      return { ...a, todos: (checks ? checks.todos(a) : analyzer.generateActions(a)).map((x) => ({ priority: x.priority, title: x.title, problem: x.problem })) };
    }, [url, opts]),
    /* Everything in the saved-audit database. Doesn't create it if nothing was saved. */
    history: () => page.evaluate(async () => {
      if (!(await indexedDB.databases()).some((d) => d.name === 'serpscope_v1')) return [];
      return new Promise((done, fail) => {
        const open = indexedDB.open('serpscope_v1');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => { const all = open.result.transaction('audits').objectStore('audits').getAll(); all.onsuccess = () => { open.result.close(); done(all.result); }; };
      });
    }),
    async close() { await context.close(); server.closeAllConnections?.(); await new Promise((done) => server.close(done)); },
  };
  return app;
}

async function closeBrowser() { if (browser) await browser.close(); browser = null; }

/* A page with nothing wrong with it. Override any part. */
const SENTENCE = 'Our driving school offers patient, certified instructors for nervous beginners. ';
function html({ title = 'Driving Lessons in San Ramon for Beginners', desc = 'Patient, certified driving instructors in San Ramon. Lessons follow real test routes and we publish our pass rates every month.', url = 'https://shop.test/', lang = 'en', head = '', canonical = url, h1 = 'Driving Lessons in San Ramon', body = null, robots = '' } = {}) {
  const text = body ?? `<h1>${h1}</h1>\n${Array.from({ length: 6 }, (_, i) => `<h2>Part ${i + 1}</h2>\n<p>${SENTENCE.repeat(9)}</p>\n<p><a href="/lesson-${i}">Lesson type ${i}</a> and <a href="/area-${i}">area ${i}</a></p>`).join('\n')}<ul><li>One</li><li>Two</li></ul>`;
  return `<!doctype html><html${lang ? ` lang="${lang}"` : ''}><head><meta charset="utf-8">${title == null ? '' : `<title>${title}</title>`}${desc ? `<meta name="description" content="${desc}">` : ''}<meta name="viewport" content="width=device-width, initial-scale=1">${canonical ? `<link rel="canonical" href="${canonical}">` : ''}${robots}${head}</head><body>${text}</body></html>`;
}

module.exports = { createWorld, openApp, closeBrowser, html, SENTENCE, ROOT, REF };
