/* Step 1: the report says what really happened when a page is fetched. */
const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createWorld, openApp, closeBrowser, html } = require('./harness');

let app;
const open = async (sites, opts) => { const world = createWorld(sites); app = await openApp(world, opts); return app; };
afterEach(async () => { if (app) { const { errors } = app; await app.close(); app = null; assert.deepEqual(errors, [], 'no page errors'); } });
after(closeBrowser);

const ROBOTS = 'User-agent: *\nAllow: /\nSitemap: https://shop.test/sitemap.xml\n';
const shop = (extra = {}) => ({ 'https://shop.test': { '/': html(), '/robots.txt': { type: 'text/plain', body: ROBOTS }, '/sitemap.xml': { type: 'application/xml', body: '<urlset><url><loc>https://shop.test/</loc></url></urlset>' }, ...extra } });

test('a healthy page gets a report', async () => {
  await open(shop());
  const r = await app.audit({ url: 'https://shop.test/' });
  assert.equal(r.report, true);
  assert.equal(r.error, '');
  assert.ok(r.score >= 50, `score was ${r.score}`);
});

test('a site that refuses the audit shows an error, never a score', async () => {
  await open({ 'https://blocked.test': { '*': { status: 403, body: '<h1>Access denied</h1>' } } });
  const r = await app.audit({ url: 'https://blocked.test/' });
  assert.equal(r.report, false, 'no report for a page nobody could read');
  assert.match(r.error, /refused/i);
  assert.match(r.error, /403/);
  assert.equal((await app.history()).length, 0, 'nothing saved to history');
});

test('a page that does not exist shows an error, never a score', async () => {
  await open(shop());
  const r = await app.audit({ url: 'https://shop.test/no-such-page' });
  assert.equal(r.report, false);
  assert.match(r.error, /doesn.t exist/i);
  assert.equal(app.world.requests('/no-such-page').length, 1, 'a clear 404 needs no second opinion');
});

test('a server error, an empty page and a security challenge are each named', async () => {
  await open({
    'https://broken.test': { '*': { status: 500, body: 'oops' } },
    'https://empty.test': { '*': { body: '' } },
    'https://challenge.test': { '*': { body: '<!doctype html><html><head><title>Just a moment...</title></head><body>Checking your browser before you continue. This will only take a few seconds.</body></html>' } },
  });
  assert.match((await app.audit({ url: 'https://broken.test/' })).error, /server error.*500/is);
  assert.match((await app.audit({ url: 'https://empty.test/' })).error, /empty/i);
  assert.match((await app.audit({ url: 'https://challenge.test/' })).error, /refused/i);
});

test('a PDF or an image is not scored as a web page', async () => {
  await open(shop({ '/menu.pdf': { type: 'application/pdf', body: '%PDF-1.7 ' + 'x'.repeat(400) }, '/photo.jpg': { type: 'image/jpeg', body: 'x'.repeat(400) } }));
  for (const path of ['/menu.pdf', '/photo.jpg']) {
    const r = await app.audit({ url: `https://shop.test${path}` });
    assert.equal(r.report, false, path);
    assert.match(r.error, /not a web page/i, path);
  }
});

test('auditing again after a fix shows the fix', async () => {
  await open(shop({ '/': html({ title: 'The old title, before it was fixed' }) }));
  await app.audit({ url: 'https://shop.test/' });
  assert.match(await app.text('#onpage-grid'), /The old title/);
  app.world.sites['https://shop.test']['/'] = html({ title: 'The new title, after the fix' });
  await app.audit({ url: 'https://shop.test/' });
  assert.match(await app.text('#onpage-grid'), /The new title/);
});

test('if one relay is down the next one is used', async () => {
  await open(shop());
  app.world.down.add('allorigins');
  const r = await app.audit({ url: 'https://shop.test/' });
  assert.equal(r.report, true);
  app.world.down.add('corsproxy').add('codetabs');
  const failed = await app.audit({ url: 'https://shop.test/' });
  assert.equal(failed.report, false);
  assert.match(failed.error, /relay/i);
});

test('AI readiness checks the audited site, once', async () => {
  await open({ ...shop({ '/llms.txt': { type: 'text/plain', body: '# Shop\n\n> Driving lessons in San Ramon.\n' } }), 'https://rival.test': { '/': html({ url: 'https://rival.test/' }) } });
  await app.audit({ url: 'https://shop.test/', competitors: ['rival.test'] });
  const elsewhere = app.world.requests().filter((u) => !/^https:\/\/(shop|rival)\.test\//.test(u));
  assert.deepEqual(elsewhere, [], 'only the sites being audited are contacted');
  assert.equal(app.world.requests('/llms.txt').length, 1);
  const passes = await app.page.evaluate(() => [...document.querySelectorAll('#ai-readiness-content .audit-item.pass')].map((e) => e.textContent));
  assert.ok(passes.some((t) => t.includes('/llms.txt')), 'the site\u2019s llms.txt is reported as present');
});

test('a full site crawl ends in a report', async () => {
  await open(shop({ '/sitemap.xml': { type: 'application/xml', body: '<urlset><url><loc>https://shop.test/</loc></url><url><loc>https://shop.test/about</loc></url></urlset>' }, '/about': html({ title: 'About our driving school in San Ramon', url: 'https://shop.test/about' }) }));
  const r = await app.audit({ url: 'https://shop.test/', depth: 'deep', timeout: 60000 });
  assert.equal(r.report, true);
  assert.match(await app.text('#site-crawl-body'), /\/about/);
  assert.ok(app.world.requests('/llms.txt').length <= 1, 'site-wide files are not fetched again for every page');
});

test('an unexpected error never leaves the app locked', async () => {
  await open(shop());
  await app.page.evaluate(() => { window.SERPSCOPE.renderer.renderHero = () => { throw new Error('boom'); }; });
  const r = await app.audit({ url: 'https://shop.test/' });
  assert.match(r.error, /inside SERPSCOPE, not on the site/);
  assert.match(await app.text('#audit-error-details'), /boom/);
  assert.equal(r.report, false);
});

test('saved history and the JSON export leave out the page source', async () => {
  await open(shop());
  await app.audit({ url: 'https://shop.test/' });
  const saved = await app.history();
  assert.equal(saved.length, 1);
  assert.equal(JSON.stringify(saved).includes('_rawHtml'), false);
  const [download] = await Promise.all([app.page.waitForEvent('download'), app.page.evaluate(() => document.getElementById('btn-export-json').click())]);
  const exported = fs.readFileSync(await download.path(), 'utf8');
  assert.equal(exported.includes('_rawHtml'), false);
  assert.equal(JSON.parse(exported).target.host, 'shop.test');
});

test('the header check reads either reply format, and moves on when a relay shows no headers', async () => {
  const headers = { 'strict-transport-security': 'max-age=63072000; includeSubDomains', 'x-content-type-options': 'nosniff' };
  await open(shop({ '/': { body: html(), headers }, '/plain': html() }));
  const read = (url) => app.page.evaluate(async (u) => { const x = await window.SERPSCOPE.analyzer._fetchHeaders(u); return { ok: x.ok, via: x.via, status: x.status, hsts: x.headers.get('strict-transport-security') ?? null, location: x.headers.get('location') ?? null }; }, url);
  const expected = { ok: true, status: 200, hsts: headers['strict-transport-security'], location: null };
  assert.deepEqual(await read('https://shop.test/'), { ...expected, via: 'codetabs.com' });
  app.world.headerShape = 'pairs';
  assert.deepEqual(await read('https://shop.test/'), { ...expected, via: 'codetabs.com' });
  app.world.down.add('codetabs');
  assert.deepEqual(await read('https://shop.test/'), { ...expected, via: 'corsproxy.io' });
  // corsproxy passed nothing on that came from the site, so nothing is known.
  assert.equal((await read('https://shop.test/plain')).ok, false);
});

test('a scheduled audit that fails emails nobody', async () => {
  await open({ ...shop(), 'https://blocked.test': { '*': { status: 403, body: 'no' } } });
  await app.audit({ url: 'https://shop.test/' });
  await app.page.evaluate(() => {
    const S = window.SERPSCOPE;
    window.__mails = [];
    S.email.sendEmail = async (m) => { window.__mails.push(m.subject); };
    const s = S.scheduler.add({ name: 'weekly', url: 'https://blocked.test/', freq: 'weekly', time: '09:00', emails: ['someone@example.test'], comps: [] });
    S.scheduler.update(s.id, { nextRun: 1 });
  });
  // The app looks for due audits five seconds after it loads.
  await app.page.waitForFunction(() => window.SERPSCOPE.scheduler.load()[0].nextRun > Date.now(), null, { timeout: 15000 });
  const { mails, status } = await app.page.evaluate(() => ({ mails: window.__mails, status: window.SERPSCOPE.scheduler.load()[0].lastStatus }));
  assert.deepEqual(mails, []);
  assert.match(status, /FAIL.*refused/);
});

test('a competitor that could not be read is named in the report', async () => {
  await open({ ...shop(), 'https://rival.test': { '*': { status: 403, body: 'no' } } });
  const r = await app.audit({ url: 'https://shop.test/', competitors: ['rival.test', 'missing.test'] });
  assert.equal(r.report, true);
  const note = await app.text('#comp-skipped');
  assert.match(note, /rival\.test/);
  assert.match(note, /missing\.test/);
  assert.match(await app.text('.hero-kpis'), /no competitors compared/);
});
