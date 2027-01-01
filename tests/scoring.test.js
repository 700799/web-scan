/* Step 2: right answers and fair scores. */
const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWorld, openApp, closeBrowser, html } = require('./harness');

let app;
const open = async (sites, opts) => { const world = createWorld(sites); app = await openApp(world, opts); return app; };
afterEach(async () => { if (app) { const { errors } = app; await app.close(); app = null; assert.deepEqual(errors, [], 'no page errors'); } });
after(closeBrowser);

const text = (body, type = 'text/plain') => ({ type, body });
const ROBOTS = 'User-agent: *\nAllow: /\nSitemap: https://shop.test/sitemap.xml\n';
const SITEMAP = text('<?xml version="1.0"?><urlset><url><loc>https://shop.test/</loc></url></urlset>', 'application/xml');
const shop = (page, extra = {}) => ({ 'https://shop.test': { '/': page, '/robots.txt': text(ROBOTS), '/sitemap.xml': SITEMAP, ...extra } });

const PLAIN = 'We teach new drivers on quiet roads. You learn at your own pace. ';
const SCHEMA = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"LocalBusiness","name":"San Ramon Driving School","address":"1 Main St, San Ramon"}</script>';
const EXTRAS = '<meta property="og:title" content="Driving Lessons"><meta property="og:description" content="Patient instructors."><meta property="og:image" content="https://shop.test/car.jpg"><link rel="icon" href="/favicon.ico">';
const BODY = `<h1>Driving Lessons in San Ramon</h1>${[1, 2, 3, 4, 5].map((n) => `<h2>Part ${n}</h2><p>${PLAIN.repeat(7)}</p><p><a href="/lesson-${n}">Lesson type ${n}</a></p>`).join('')}`;
const good = ({ head = '', schema = SCHEMA, ...over } = {}) => html({ head: EXTRAS + schema + head, body: BODY, ...over });

const titles = (audit) => audit.todos.map((t) => t.title).join(' | ');
const todo = (audit, pattern) => audit.todos.find((t) => pattern.test(t.title));

test('a well-built page has nothing to fix', async () => {
  await open(shop(good()));
  const r = await app.audit({ url: 'https://shop.test/' });
  assert.deepEqual(r.todos, []);
  assert.equal(r.score, 100);
  assert.match(await app.text('#index-verdict'), /Can Google index this page\? ?Yes/);
});

test('a page kept out of Google is called out, however it’s done', async () => {
  const ways = {
    'robots meta "noindex"': { meta: '<meta name="robots" content="noindex, follow">' },
    'robots meta "none"': { meta: '<meta name="robots" content="none">' },
    'a tag for Googlebot only': { meta: '<meta name="googlebot" content="noindex">' },
    'a second robots tag': { meta: '<meta name="robots" content="index, follow"><meta name="robots" content="noindex">' },
    'a response header': { headers: { 'X-Robots-Tag': 'noindex' } },
    'a response header for Googlebot': { headers: { 'X-Robots-Tag': 'otherbot: nofollow, googlebot: noindex' } },
    'robots.txt': { robots: 'User-agent: Googlebot\nDisallow: /\n' },
  };
  // Each gets its own site, so an answer cached for one can't stand in for another.
  const sites = {};
  const addressOf = (way) => `https://way-${Object.keys(ways).indexOf(way)}.test`;
  for (const [way, { meta, headers, robots }] of Object.entries(ways)) {
    const url = addressOf(way) + '/';
    sites[addressOf(way)] = { '/': { body: good({ url, robots: meta }), headers }, '/robots.txt': text(robots || 'User-agent: *\nAllow: /\n') };
  }
  await open(sites);
  const missed = [], uncapped = [], unsaid = [];
  for (const way of Object.keys(ways)) {
    const r = await app.audit({ url: addressOf(way) + '/' });
    if (!/^P0 .*index/.test(r.todos[0])) missed.push(way);
    if (r.score > 49) uncapped.push(`${way}: ${r.score}`);
    if (!/Can Google index this page\? ?No/.test(await app.text('#index-verdict').catch(() => ''))) unsaid.push(way);
  }
  assert.deepEqual(missed, [], 'no to-do says so');
  assert.deepEqual(uncapped, [], 'the score isn’t held down');
  assert.deepEqual(unsaid, [], 'the report’s verdict isn’t “No”');
});

test('rules meant for other crawlers don’t count against the page', async () => {
  await open(shop({ body: good({ robots: '<meta name="robots" content="max-image-preview:large"><meta name="bingbot" content="noindex">' }), headers: { 'X-Robots-Tag': 'otherbot: noindex, nofollow' } }, { '/robots.txt': text('User-agent: OtherBot\nDisallow: /\n\n' + ROBOTS) }));
  const a = await app.analyze('https://shop.test/');
  assert.equal(a.index.verdict, 'yes', JSON.stringify(a.index.checks));
});

test('a canonical tag naming another page is called out', async () => {
  await open(shop(good(), { '/lessons': good({ canonical: 'https://elsewhere.test/lessons' }), '/prices': good({ canonical: 'https://shop.test/lessons' }) }));
  for (const [url, target] of [['https://shop.test/lessons', 'https://elsewhere.test/lessons'], ['https://shop.test/prices', 'https://shop.test/lessons']]) {
    const a = await app.analyze(url);
    assert.equal(a.todos[0]?.title, 'Let Google index this page', url);
    assert.ok(a.todos[0].problem.includes(target), a.todos[0].problem);
  }
});

test('the same page spelled another way is a fine canonical', async () => {
  await open(shop(good({ canonical: 'https://www.shop.test' }), {
    '/lessons': good({ canonical: 'https://shop.test/lessons/' }), '/slash/': good({ canonical: '/slash' }), '/index.html': good({ canonical: 'https://shop.test/' }),
  }));
  for (const url of ['https://shop.test/', 'https://shop.test/?utm_source=mail', 'https://shop.test/lessons', 'https://shop.test/slash/', 'https://shop.test/index.html']) {
    const a = await app.analyze(url);
    assert.equal(a.index.canonical.state, 'self', url);
    assert.equal(a.index.verdict, 'yes', url);
  }
});

test('canonical tags Google ignores are explained', async () => {
  await open(shop(good(), {
    '/two': good({ canonical: 'https://shop.test/two', head: '<link rel="canonical" href="https://shop.test/other">' }),
    '/late': good({ canonical: '', body: BODY + '<link rel="canonical" href="https://elsewhere.test/">' }),
    '/en': good({ canonical: 'https://shop.test/en/home' }),
  }));
  assert.match(titles(await app.analyze('https://shop.test/two')), /single canonical/i);
  const late = await app.analyze('https://shop.test/late');
  assert.match(titles(late), /canonical tag into the <head>/i);
  assert.equal(late.index.verdict, 'yes', 'an ignored tag can’t send Google elsewhere');
});

test('ordinary WordPress pages raise no false alarms', async () => {
  await open(shop(good({ head: '<link rel="profile" href="http://gmpg.org/xfn/11"><link rel="shortlink" href="http://shop.test/?p=1"><link rel="https://api.w.org/" href="https://shop.test/wp-json/"><script src="/wp-content/plugins/contact-form-7/index.js?ver=5.9" defer></script>' })));
  const a = await app.analyze('https://shop.test/');
  assert.equal(titles(a), '', 'links to other pages aren’t files the page loads, and nothing shows an old version');
  assert.equal(a.signals.wordpress.isWordPress, true);
  assert.deepEqual(a.signals.wordpress.plugins, ['contact-form-7']);
});

test('a page that only mentions WordPress isn’t a WordPress site', async () => {
  await open(shop(good({ body: BODY + '<p>We moved away from wordpress last year. See /wp-content/ for nothing.</p>' })));
  assert.equal((await app.analyze('https://shop.test/')).signals.wordpress.isWordPress, false);
});

test('files loaded over http:// are named', async () => {
  await open(shop(good({ head: '<script src="http://cdn.test/app.js" defer></script>' }), { '/photos': good({ canonical: 'https://shop.test/photos', body: BODY + '<img src="http://cdn.test/car.jpg" alt="A car" width="10" height="10">' }) }));
  const blocked = todo(await app.analyze('https://shop.test/'), /over HTTPS/);
  assert.equal(blocked.priority, 'P1');
  assert.match(blocked.problem, /http:\/\/cdn\.test\/app\.js/);
  const image = todo(await app.analyze('https://shop.test/photos'), /over HTTPS/);
  assert.equal(image.priority, 'P3', 'browsers retry images over https');
});

test('decorative images don’t need alt text, and the others are named', async () => {
  const deco = '<img src="/line.svg" alt="" width="9" height="9"><img src="/dot.gif" role="presentation" width="9" height="9"><img src="/px.gif" width="1" height="1">';
  await open(shop(good({ body: BODY + deco }), { '/team': good({ canonical: 'https://shop.test/team', body: BODY + deco + '<img src="/img/maria.jpg" width="9" height="9"><a href="/book"><img src="/img/book-now.png" alt="" width="9" height="9"></a>' }) }));
  assert.equal(titles(await app.analyze('https://shop.test/')), '');
  const missing = todo(await app.analyze('https://shop.test/team'), /Describe your images/);
  assert.match(missing.problem, /maria\.jpg/);
  assert.match(missing.problem, /book-now\.png/, 'an image that is a link’s only content needs a name');
});

test('words are counted in any language and however tightly packed', async () => {
  const japanese = '初心者の方でも安心して運転を学べる教習所です。経験豊富な指導員が丁寧に教えます。'.repeat(20);
  const german = 'Unsere Fahrlehrer begleiten Fahranfänger geduldig durch die Prüfungsvorbereitung. '.repeat(40);
  await open(shop(good(), {
    '/ja': good({ canonical: 'https://shop.test/ja', lang: 'ja', body: `<h1>運転教習</h1><h2>特徴</h2><p>${japanese}</p>` }),
    '/de': good({ canonical: 'https://shop.test/de', lang: 'de', body: `<h1>Fahrschule</h1><h2>Ablauf</h2><p>${german}</p>` }),
    '/packed': good({ canonical: 'https://shop.test/packed', body: `<h1>Towns</h1><h2>List</h2><ul>${Array.from({ length: 400 }, (_, i) => `<li>Town${i}</li>`).join('')}</ul>` }),
  }));
  const ja = await app.analyze('https://shop.test/ja');
  assert.ok(ja.signals.wordCount > 300, `Japanese page: ${ja.signals.wordCount} words`);
  const de = await app.analyze('https://shop.test/de');
  assert.equal(de.signals.flesch, null, 'the reading formula only works for English');
  assert.ok(!todo(de, /easier to read/));
  const packed = await app.analyze('https://shop.test/packed');
  assert.equal(packed.signals.wordCount, 402);
  for (const a of [ja, de, packed]) assert.ok(!todo(a, /Say more on this page/), titles(a));
});

test('a page that needs JavaScript is called that, not thin', async () => {
  await open(shop(html({ body: '<div id="root"></div><script src="/app.js"></script><noscript>You need to enable JavaScript to run this app.</noscript>', head: EXTRAS + SCHEMA })));
  const a = await app.analyze('https://shop.test/');
  assert.deepEqual(a.todos.map((t) => `${t.priority} ${t.title}`), ['P1 Put the page’s text in the HTML']);
});

test('a short page is still called short', async () => {
  await open(shop(good({ body: '<h1>Driving lessons</h1><p>Call us to book a lesson today.</p><a href="/a">Prices</a><a href="/b">Areas</a><a href="/c">Team</a>' })));
  const a = await app.analyze('https://shop.test/');
  assert.match(titles(a), /Say more on this page/);
  assert.equal(a.signals.needsJs, false);
});

test('broken structured data is shown with its error', async () => {
  const broken = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Beginner course" "offers":{"price":"99"}}</script>';
  await open(shop(good({ schema: broken })));
  const t = todo(await app.analyze('https://shop.test/'), /broken structured data/);
  assert.equal(t.priority, 'P1');
  assert.match(t.problem, /Beginner course/, 'shows where the mistake is');
});

test('structured data that Google can’t use says what’s missing', async () => {
  const ld = (data) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...data })}</script>`;
  await open(shop(good({ schema: ld({ '@graph': [{ '@type': 'Product', name: 'Beginner course' }, { '@type': 'Organization', name: 'Shop' }] }) }), {
    '/ok': good({ canonical: 'https://shop.test/ok', schema: ld({ '@type': 'Product', name: 'Course', aggregateRating: { '@type': 'AggregateRating', ratingValue: 5, reviewCount: 3 } }) }),
    '/wrapped': good({ canonical: 'https://shop.test/wrapped', schema: '<script type="application/ld+json">\n<!--\n{"@type":"Dentist","name":"A","address":"B"}\n-->\n</script>' }),
  }));
  const t = todo(await app.analyze('https://shop.test/'), /Complete the structured data/);
  assert.match(t.problem, /Product “Beginner course” has no offers or review or aggregateRating/);
  assert.equal(titles(await app.analyze('https://shop.test/ok')), '');
  assert.equal(titles(await app.analyze('https://shop.test/wrapped')), '', 'an HTML comment around JSON-LD is harmless');
});

test('a site that answers every address with its homepage has no site files', async () => {
  await open({ 'https://app.test': { '*': good({ url: 'https://app.test/' }) } });
  const r = await app.audit({ url: 'https://app.test/' });
  assert.equal(r.report, true);
  assert.match(await app.text('#tech-grid'), /robots\.txt ?\/robots\.txt answers with something other than crawler rules/);
  assert.ok(r.todos.includes('P3 Publish a sitemap'), r.todos.join());
  assert.match(await app.text('#ai-readiness-content'), /llms\.txt ?An optional[^.]*\. Google Search doesn’t use it\. ?none/);
});

test('what couldn’t be measured costs nothing and says so', async () => {
  await open(shop(good(), { '/robots.txt': { status: 403, body: 'no' }, '/sitemap.xml': { status: 403, body: 'no' }, '/sitemap_index.xml': { status: 403, body: 'no' } }));
  const r = await app.audit({ url: 'https://shop.test/' });
  assert.equal(r.score, 100);
  assert.deepEqual(r.todos, []);
  assert.match(await app.text('#scorecards'), /Off-Page ?Not measured/);
  assert.match(await app.text('#index-verdict'), /Probably/, 'robots.txt might still block Google');
  assert.match(await app.text('#tech-grid'), /robots\.txt ?Couldn’t be read/);
});

test('a sitemap is found where robots.txt says it is, or reported as broken', async () => {
  const at = (line, extra) => ({ '/robots.txt': text(`User-agent: *\nDisallow:\nSitemap: ${line}\n`), '/sitemap.xml': { status: 404 }, ...extra });
  await open(shop(good(), at('https://shop.test/maps/pages.xml', { '/maps/pages.xml': SITEMAP })));
  assert.equal((await app.analyze('https://shop.test/')).site.sitemap.state, 'found');
  Object.assign(app.world.sites['https://shop.test'], at('https://shop.test/old.xml'), { '/maps/pages.xml': { status: 404 } });
  const t = todo(await app.analyze('https://shop.test/'), /Fix the sitemap address/);
  assert.match(t.problem, /old\.xml.*404/);
});

test('AI search crawlers and training crawlers are told apart', async () => {
  const robots = (names) => text(names.map((n) => `User-agent: ${n}`).join('\n') + '\nDisallow: /\n\nUser-agent: *\nAllow: /\n');
  await open(shop(good(), { '/robots.txt': robots(['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot']) }));
  const training = await app.analyze('https://shop.test/');
  assert.equal(titles(training), '', 'keeping training crawlers out is the owner’s choice');
  assert.equal(training.aiReadiness.score, 100);
  app.world.sites['https://shop.test']['/robots.txt'] = robots(['OAI-SearchBot', 'PerplexityBot']);
  const search = await app.analyze('https://shop.test/');
  assert.match(todo(search, /Let AI search read this page/).problem, /OAI-SearchBot and PerplexityBot/);
  assert.ok(search.aiReadiness.score < 100);
});

test('robots.txt is read the way Google reads it', async () => {
  await open(shop(good()));
  const cases = [
    // [robots.txt, crawler, path, allowed]
    ['User-agent: *\nDisallow: /', 'Googlebot', '/', false],
    ['User-agent: *\n\nDisallow: /private', 'Googlebot', '/private/a', false],          // a blank line doesn't end a group
    ['User-agent: a\nUser-agent: Googlebot\nDisallow: /x', 'Googlebot', '/x', false],     // several names share one group
    ['User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /', 'Googlebot', '/a', true], // its own group wins over *
    ['User-agent: Googlebot\nDisallow: /a\n\nUser-agent: Googlebot\nDisallow: /b', 'Googlebot', '/a', false], // groups merge
    ['User-agent: Googlebot-News\nDisallow: /', 'Googlebot', '/', true],                  // a different crawler
    ['User-agent: googlebot/2.1\nDisallow: /', 'Googlebot', '/', false],
    ['User-agent: *\nDisallow:', 'Googlebot', '/a', true],                                // empty means no limits
    ['User-agent: *\nDisallow: /a\nAllow: /a/b', 'Googlebot', '/a/b/c', true],            // longest match wins
    ['User-agent: *\nDisallow: /a\nAllow: /a', 'Googlebot', '/a', true],                  // a tie goes to Allow
    ['User-agent: *\nDisallow: /*.pdf$', 'Googlebot', '/file.pdf', false],
    ['User-agent: *\nDisallow: /*.pdf$', 'Googlebot', '/file.pdf?v=1', true],
    ['User-agent: *\nDisallow: /*?sort=', 'Googlebot', '/list?sort=up', false],
    ['User-agent: *\nDisallow: /$', 'Googlebot', '/a', true],
    ['User-agent: *\nDisallow: /caf%c3%a9', 'Googlebot', '/café', false],                 // one spelling for é
    ['User-agent: *\nDisallow: /Private', 'Googlebot', '/private', true],                 // paths are case-sensitive
    ['\uFEFFUSER-AGENT : * # all\r\nDISALLOW : /x # no\r\n', 'Googlebot', '/x', false],   // BOM, spaces, comments, CRLF
    ['User-agent: *\nCrawl-delay: 5\nDisallow: /x\nSitemap: https://a.test/s.xml\nDisallow: /y', 'Googlebot', '/y', false],
    ['Disallow: /', 'Googlebot', '/', true],                                               // a rule without a group is ignored
    ['User-agent: *\nDisallow: /', 'Googlebot', '/robots.txt', true],
  ];
  const wrong = await app.page.evaluate((list) => list.filter(([file, crawler, p, allowed]) => window.SERPSCOPE.robots.check(window.SERPSCOPE.robots.parse(file), crawler, 'https://a.test' + p).allowed !== allowed), cases);
  assert.deepEqual(wrong, []);
  const slow = await app.page.evaluate(() => {
    const started = performance.now();
    window.SERPSCOPE.robots.check(window.SERPSCOPE.robots.parse(`User-agent: *\nDisallow: /${'*a'.repeat(500)}b`), 'Googlebot', 'https://a.test/' + 'a'.repeat(5000));
    return performance.now() - started;
  });
  assert.ok(slow < 500, `a hostile rule took ${Math.round(slow)} ms`);
});

test('HTML in a page’s own text is shown as text', async () => {
  const evil = '&lt;img src=x onerror="window.__hacked=1"&gt;';
  const page = (url) => good({ url, title: `${evil} lessons`, desc: evil, h1: evil, body: BODY.replace('Driving Lessons', evil), schema: '<script type="application/ld+json">{"@type":"Product","name":"<img src=x onerror=window.__hacked=1>"}</script>', lang: '&quot;&gt;&lt;img src=x onerror=window.__hacked=1&gt;' });
  await open({ 'https://evil.test': { '/': page('https://evil.test/'), '/robots.txt': text(ROBOTS) } });
  await app.audit({ url: 'https://evil.test/' });
  await app.audit({ url: 'https://evil.test/' });
  await app.page.evaluate(() => document.querySelector('[data-view="history"]').click());
  await app.page.waitForSelector('#view-history tr[data-host-detail]');
  await app.page.click('#view-history tr[data-host-detail]');
  await app.page.waitForSelector('#history-detail [data-load-id]');
  assert.equal(await app.page.evaluate(() => window.__hacked), undefined);
  assert.equal(await app.page.evaluate(() => document.querySelectorAll('img[src="x"]').length), 0);
});

// ── Saved audits and comparisons ─────────────────────────────
const OLD = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'audit-from-before-scoring-2.json'), 'utf8'));
const save = (records) => app.page.evaluate((list) => new Promise((done, fail) => {
  window.SERPSCOPE.history.listAll(1).then(() => {
    const db = indexedDB.open('serpscope_v1');
    db.onerror = () => fail(db.error);
    db.onsuccess = () => { const tx = db.result.transaction('audits', 'readwrite'); list.forEach((r) => tx.objectStore('audits').put(r)); tx.oncomplete = () => { db.result.close(); done(); }; };
  });
}), records);

test('an audit saved before the scoring changed still opens', async () => {
  await open({});
  await save([OLD]);
  await app.page.evaluate(() => document.querySelector('[data-view="history"]').click());
  await app.page.click('#view-history tr[data-host-detail]');
  await app.page.click('#history-detail [data-load-id]');
  await app.page.waitForSelector('#report:not([hidden])');
  const r = await app.look();
  assert.equal(r.score, OLD.composite, 'the score it was given at the time');
  assert.match(await app.text('#report'), /older scoring/i);
  assert.ok(r.todos.includes('P2 Write a meta description'), r.todos.join());
});

test('trends only compare audits scored the same way', async () => {
  await open({ 'https://old.test': { '/': good({ url: 'https://old.test/' }), '/robots.txt': text(ROBOTS) } });
  await save([OLD]);
  await app.audit({ url: 'https://old.test/' });
  await app.page.waitForFunction(() => document.getElementById('trend-card').textContent.trim());
  assert.doesNotMatch(await app.text('#trend-card'), /▲|▼/, 'a new formula isn’t progress');
  assert.match(await app.text('#trend-card'), /scoring/i);
  await app.audit({ url: 'https://old.test/' });
  await app.page.waitForFunction(() => /2 audits/.test(document.getElementById('trend-card').textContent));
  await app.page.evaluate(() => document.querySelector('[data-view="history"]').click());
  await app.page.click('#view-history tr[data-host-detail]');
  await app.page.waitForSelector('#history-detail [data-load-id]');
  assert.match(await app.text('#history-detail'), /Scoring updated/);
});

test('sites are ranked on what was measured for all of them', async () => {
  const rival = good({ url: 'https://rival.test/' });
  const weak = good({ desc: '' });
  await open({ ...shop(weak), 'https://rival.test': { '/': rival, '/robots.txt': text(ROBOTS), '/sitemap.xml': SITEMAP } });
  // Speed is measured for the target, and refused for the rival.
  let calls = 0;
  app.world.psi = (q) => (q.get('url').includes('shop.test') ? { json: lighthouse(100) } : (calls++, { status: 429, json: { error: { code: 429, message: 'Quota exceeded' } } }));
  await app.audit({ url: 'https://shop.test/', perf: 'psi', competitors: ['rival.test'], timeout: 60000 });
  assert.ok(calls > 0, 'the rival’s speed was asked for');
  const rows = await app.page.evaluate(() => [...document.querySelectorAll('#rank-table tbody tr')].map((r) => r.children[1].textContent.trim()));
  assert.match(rows[0], /rival/, 'the rival is better on everything measured for both');
  assert.match(await app.text('#rank-note'), /speed/i);
});
const lighthouse = (score) => ({ lighthouseResult: { finalUrl: 'https://shop.test/', fetchTime: new Date().toISOString(), audits: {}, categories: { performance: { score: score / 100, auditRefs: [] }, seo: { score: 1, auditRefs: [] }, accessibility: { score: 1, auditRefs: [] }, 'best-practices': { score: 1, auditRefs: [] } } } });

test('links from other sites count only when Moz has measured them for everyone', async () => {
  const strong = (host, da) => ({ da, pa: da, spamScore: 1, linkingDomains: da * 10, externalLinks: 1, host });
  await open({ ...shop(good()), 'https://rival.test': { '/': good({ url: 'https://rival.test/' }), '/robots.txt': text(ROBOTS), '/sitemap.xml': SITEMAP } });
  const graded = await app.page.evaluate(async ([target, rival]) => {
    const { analyzer, checks } = window.SERPSCOPE;
    const audits = [];
    for (const [url, moz] of [['https://shop.test/', target], ['https://rival.test/', rival]]) {
      const a = await analyzer.auditSite(url, { usePsi: false, fetchMoz: false, main: false });
      audits.push(Object.assign(a, { moz }, checks.grade({ ...a, moz })));
    }
    const rank = (list) => { const { rows, without } = checks.compare(list); return { order: rows.map((r) => r.host), without, off: rows.map((r) => r.categories.offpage.score) }; };
    return { scores: audits.map((a) => a.categories.offpage.score), todos: checks.todos(audits[0]).map((t) => t.title), both: rank(audits), one: rank([audits[0], { ...audits[1], moz: null }]) };
  }, [strong('shop.test', 9), strong('rival.test', 49)]);
  assert.deepEqual(graded.scores, [30, 70]);
  assert.deepEqual(graded.todos, ['Earn links from other sites']);
  assert.deepEqual(graded.both.order, ['rival.test', 'shop.test']);
  assert.deepEqual(graded.one, { order: ['shop.test', 'rival.test'], without: ['offpage'], off: [null, null] });
});

test('a rule that blocks every crawler gets one to-do, not two', async () => {
  await open(shop(good(), { '/robots.txt': text('User-agent: *\nDisallow: /\n') }));
  assert.match(titles(await app.analyze('https://shop.test/')), /^Let Google index this page( \| Publish a sitemap)?$/);
});

test('the emailed report says what wasn’t measured', async () => {
  await open(shop(good({ desc: '' })));
  await app.audit({ url: 'https://shop.test/' });
  const { message } = await app.page.evaluate(() => {
    const { email, checks } = window.SERPSCOPE;
    return window.SERPSCOPE.analyzer.auditSite('https://shop.test/', { usePsi: false, fetchMoz: false }).then((a) => email.buildReportEmail(a, [], checks.todos(a)));
  });
  assert.match(message, /Off-Page +not measured/);
  assert.match(message, /\[P2\] Write a meta description/);
  assert.doesNotMatch(message, /RANK|COMPETITIVE|null|undefined|NaN/);
});

test('the CSV export is safe to open in a spreadsheet', async () => {
  await open(shop(good({ title: '=HYPERLINK("http://evil.test","Win a car now")' })));
  await app.audit({ url: 'https://shop.test/' });
  const [download] = await Promise.all([app.page.waitForEvent('download'), app.page.click('#btn-export-csv')]);
  const csv = fs.readFileSync(await download.path(), 'utf8');
  assert.match(csv, /not measured/, 'off-page');
  assert.doesNotMatch(csv, /(^|,)"?[=+@]/m);
});
