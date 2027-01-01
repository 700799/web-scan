/* ===========================================================
 * SERPSCOPE — "Can Google index this page?"
 *
 * One answer for the score, the report, the to-do list and the
 * whole-site crawl. It covers everything that can keep a page that
 * loads fine out of Google: robots.txt, a noindex in the page or its
 * headers, and a canonical tag that names another page instead.
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  const hidesPage = (rule) => rule === 'noindex' || rule === 'none';

  // X-Robots-Tag can aim rules at one crawler: "otherbot: noindex, nofollow".
  // Once a name appears, the rules after it are for that crawler.
  function headerHidesPage(value) {
    let forGoogle = true;
    return String(value || '').toLowerCase().split(',').some((part) => {
      const [, name, rule] = part.trim().match(/^(?:([\w-]+)\s*:\s*)?(.*)$/);
      if (name && !/^(max-|unavailable_after)/.test(name)) forGoogle = name === 'googlebot';
      return forGoogle && hidesPage(rule.trim());
    });
  }

  const TRACKING = /^(utm_.*|gclid|gbraid|wbraid|fbclid|msclkid|mc_[ce]id|_ga|ref)$/i;

  // The same page can go by several spellings: www or not, http or https, with
  // or without a trailing slash, index.html or tracking parameters.
  function pageKey(url) {
    const u = new URL(url);
    [...u.searchParams.keys()].filter((k) => TRACKING.test(k)).forEach((k) => u.searchParams.delete(k));
    const path = u.host.replace(/^www\./, '') + u.pathname.replace(/\/(index\.(html?|php))?$/, '');
    return { path, full: path + u.search };
  }

  const samePage = (a, b) => pageKey(a).full === pageKey(b).full;

  // What the canonical tag says, compared with the page it's on.
  function readCanonical(page, signals) {
    const targets = [...new Set(signals.canonicals)];
    if (!targets.length) return { state: signals.canonicalInBody ? 'in-body' : 'none', target: null };
    if (targets.length > 1) return { state: 'conflict', target: null, targets };
    const target = targets[0];
    let here, there;
    try { here = pageKey(page); there = pageKey(target); } catch { return { state: 'invalid', target }; }
    if (there.full === here.full) return { state: 'self', target };
    if (there.path === here.path) return { state: 'without-parameters', target };
    const site = (u) => SS.competitors.rootDomain(new URL(u).hostname);
    if (site(target) !== site(page)) return { state: 'other-site', target };
    // Homepages often send visitors on to /en/ or similar, which we can't see.
    return { state: new URL(page).pathname === '/' ? 'home-elsewhere' : 'other-page', target };
  }

  // `pageUrl` is where `url` ends up after redirects, if that's known.
  // Returns { verdict: 'yes' | 'maybe' | 'no', canonical, checks }. Each check
  // is { status, title, detail }. One that keeps the page out also has a `fix`,
  // and one that leaves the answer open has `doubt: true`.
  function evaluate({ url, pageUrl, signals, robots, headers }) {
    const page = pageUrl || url;
    const checks = [];
    const add = (status, title, detail, extra) => checks.push({ status, title, detail, ...extra });
    const block = (title, detail, fix) => add('fail', title, detail, { fix });
    const doubt = { doubt: true };

    if (!samePage(page, url)) add('info', 'Redirect', `This address sends visitors on to ${page}, so that’s the page audited here.`);

    if (robots.state === 'error') add('warn', 'robots.txt', `robots.txt answers with an error (${robots.status}). Google can stop crawling a site while that lasts.`, doubt);
    else if (robots.state === 'unknown') add('info', 'robots.txt', 'robots.txt couldn’t be read, so it could still block Google.', doubt);
    else if (robots.state === 'unchecked') add('info', 'robots.txt', 'This saved audit didn’t check whether robots.txt blocks Google.', doubt);
    else {
      const { allowed, rule } = robots.rules ? SS.robots.check(robots.rules, 'Googlebot', page) : { allowed: true };
      if (allowed) add('pass', 'robots.txt', 'Googlebot may read this page.');
      else block('robots.txt', `robots.txt keeps Googlebot away from this page (${rule}).`, `Remove or narrow “${rule}” in robots.txt.`);
    }

    const tag = signals.robotsTags.find((t) => t.content.toLowerCase().split(/[\s,]+/).some(hidesPage));
    const inHeader = headerHidesPage(headers?.xRobotsTag);
    if (tag) block('noindex', `The page’s ${tag.agent} tag says “${tag.content}”, which tells Google not to list it.`, `Take “${/none/i.test(tag.content) ? 'none' : 'noindex'}” out of <meta name="${tag.agent}">.`);
    if (inHeader) block('noindex', `The server sends “X-Robots-Tag: ${headers.xRobotsTag}”, which tells Google not to list the page.`, 'Remove that X-Robots-Tag header on the server.');
    if (!tag && !inHeader) {
      add('pass', 'noindex', headers?.ok ? 'Neither the page nor its headers say “noindex”.'
        : `The page doesn’t say “noindex”.${headers ? ' Its headers couldn’t be read, so one there would be missed.' : ''}`);
    }

    const canonical = readCanonical(page, signals);
    const { state, target } = canonical;
    const misplaced = (what) => block('Canonical', `The canonical tag names ${what}, ${target}, so Google is likely to list that one instead. If this address redirects there, audit that one.`, 'Point the canonical tag at this page’s own address.');
    if (state === 'self') add('pass', 'Canonical', 'The canonical tag names this page.');
    else if (state === 'none') add('info', 'Canonical', 'There’s no canonical tag, so Google picks the main address itself.');
    else if (state === 'without-parameters') add('info', 'Canonical', `Google is asked to list ${target}, which is this address with different parameters.`);
    else if (state === 'in-body') add('warn', 'Canonical', 'The canonical tag is outside the page’s <head>, where Google ignores it.');
    else if (state === 'conflict') add('warn', 'Canonical', `There are ${canonical.targets.length} different canonical tags, so Google is likely to ignore them all: ${canonical.targets.join(', ')}`);
    else if (state === 'invalid') add('warn', 'Canonical', `The canonical tag isn’t a valid address: ${target}`);
    else if (state === 'home-elsewhere') add('warn', 'Canonical', `The homepage names ${target} as its main address. That’s fine if visitors are sent there automatically.`, doubt);
    else misplaced(state === 'other-site' ? 'a page on another website' : 'a different page');

    return { verdict: checks.some((c) => c.fix) ? 'no' : checks.some((c) => c.doubt) ? 'maybe' : 'yes', canonical, checks };
  }

  SS.indexability = { evaluate, samePage };
})(window);
