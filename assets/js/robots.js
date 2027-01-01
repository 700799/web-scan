/* ===========================================================
 * SERPSCOPE — robots.txt, read the way Google reads it (RFC 9309).
 *
 *   • Every group that names a crawler counts, merged together.
 *     "*" is only for crawlers that no group names.
 *   • Blank lines, comments and unknown lines never end a group.
 *   • The longest matching rule wins, and Allow wins a tie.
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  // "Googlebot/2.1" and "googlebot" name the same crawler.
  const crawlerName = (value) => (/^\*(\s|$)/.test(value) ? '*' : (value.match(/^[\w-]+/) || [''])[0].toLowerCase());

  function parse(text) {
    const groups = [], sitemaps = [];
    let group = null, namingCrawlers = false;
    String(text || '').split(/\r\n?|\n/).forEach((raw) => {
      const line = raw.replace(/#.*/, '');
      const colon = line.indexOf(':');
      if (colon < 0) return;
      const key = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (key === 'user-agent') {
        if (!namingCrawlers) groups.push((group = { agents: [], rules: [], delay: 0 }));
        group.agents.push(crawlerName(value));
        namingCrawlers = true;
      } else if (key === 'allow' || key === 'disallow') {
        namingCrawlers = false;
        // An empty Disallow means "nothing is off limits", so it isn't a rule.
        if (group && value) group.rules.push({ allow: key === 'allow', path: value });
      } else if (key === 'crawl-delay' && group) {
        group.delay = Math.max(group.delay, parseFloat(value) || 0);
      } else if (key === 'sitemap' && value) {
        sitemaps.push(value);
      }
    });
    return { groups, sitemaps };
  }

  // Some sites answer every address with a web page, robots.txt included.
  const looksReal = (text) => !/^\s*</.test(text) && /^\s*(#|(user-agent|allow|disallow|sitemap|crawl-delay)\s*:)/im.test(text);

  function rulesFor(robots, crawler) {
    const naming = (name) => robots.groups.filter((g) => g.agents.includes(name));
    const own = naming(crawler.toLowerCase());
    const groups = own.length ? own : naming('*');
    return {
      named: own.length > 0,
      rules: groups.flatMap((g) => g.rules),
      delay: Math.max(0, ...groups.map((g) => g.delay)),
    };
  }

  // One spelling for every path: é = %C3%A9, %e3 = %E3, %7E = ~.
  function normalPath(path) {
    return path
      .replace(/[^\x21-\x7e]+/g, (c) => { try { return encodeURIComponent(c); } catch { return c; } })
      .replace(/%[0-9a-f]{2}/gi, (hex) => {
        const c = String.fromCharCode(parseInt(hex.slice(1), 16));
        return /[\w.~-]/.test(c) ? c : hex.toUpperCase();
      });
  }

  // "*" stands for anything and a final "$" for the end of the address. Done
  // by hand because a hostile robots.txt could make a regex run for minutes.
  function matches(pattern, path) {
    const toEnd = pattern.endsWith('$');
    const parts = (toEnd ? pattern.slice(0, -1) : pattern).split('*');
    const first = parts.shift();
    if (!path.startsWith(first)) return false;
    if (!parts.length) return !toEnd || path.length === first.length;
    let at = first.length;
    const last = parts.pop();
    for (const part of parts) {
      const found = path.indexOf(part, at);
      if (found < 0) return false;
      at = found + part.length;
    }
    return toEnd ? path.endsWith(last) && path.length - last.length >= at : path.indexOf(last, at) >= 0;
  }

  // May this crawler read this address? Returns { allowed, rule }, where
  // `rule` is the line that decided it, if one did.
  function check(robots, crawler, url) {
    const { pathname, search } = new URL(url);
    if (pathname === '/robots.txt') return { allowed: true, rule: null };
    const path = normalPath(pathname + search);
    let best = null;
    rulesFor(robots, crawler).rules.forEach((rule) => {
      const pattern = normalPath(rule.path);
      if (!matches(pattern, path)) return;
      const length = pattern.length;
      if (!best || length > best.length || (length === best.length && rule.allow)) best = { ...rule, length };
    });
    return { allowed: !best || best.allow, rule: best && `${best.allow ? 'Allow' : 'Disallow'}: ${best.path}` };
  }

  SS.robots = { parse, looksReal, rulesFor, check };
})(window);
