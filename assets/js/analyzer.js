/* ===========================================================
 * SERPSCOPE — Core SEO Analyzer
 * Fully client-side. Fetches public pages through free relays and
 * reads everything the checks need from them. What the findings
 * mean, and how much they count, is decided in checks.js.
 * =========================================================== */

(function (global) {
  'use strict';

  // ── CORS proxies ────────────────────────────────────────────
  // A browser can't read other websites directly, so pages come through free
  // public relays. Each one reports the site's answer in its own way, so
  // `read` turns every reply into one shape:
  //
  //   { from, status, body, type, error }
  //     from 'site'     the audited site answered; `status` is its own status
  //     from 'relay'    the relay failed, which says nothing about the site
  //     from 'unclear'  an error that could have come from either one
  const SITE_FAULTS = /^(ENOTFOUND|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ETIMEDOUT)$|CERT|SIGNATURE|^ERR_(TLS|SSL)/;
  const PROXIES = {
    allorigins: {
      label: 'allorigins.win',
      // /get, not /raw: when a site returns an error, /raw answers 200 with an
      // empty body, so a blocked or missing page looks like a blank one.
      build: (u) => `https://api.allorigins.win/get?disableCache=true&url=${encodeURIComponent(u)}`,
      async read(r) {
        if (!r.ok) return { from: 'relay', status: r.status };
        const j = await r.json();
        const s = j?.status || {};
        if (!s.http_code) {
          const error = s.error?.code || 'no answer';
          return { from: SITE_FAULTS.test(error) ? 'site' : 'unclear', status: 0, error };
        }
        return { from: 'site', status: s.http_code, body: j.contents || '', type: s.content_type || '' };
      },
    },
    corsproxy: {
      label: 'corsproxy.io',
      build: (u) => `https://corsproxy.io/?${encodeURIComponent(u)}`,
      // Passes the site's status through, but turns requests away itself too.
      async read(r) {
        if (!r.ok) return { from: 'unclear', status: r.status };
        return { from: 'site', status: r.status, body: await r.text(), type: r.headers.get('content-type') || '' };
      },
    },
    codetabs: {
      label: 'codetabs.com',
      build: (u) => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(u)}`,
      // Answers 400 whenever the site's own answer wasn't a success.
      async read(r) {
        if (!r.ok) return { from: r.status === 400 ? 'unclear' : 'relay', status: r.status };
        return { from: 'site', status: 200, body: await r.text() };
      },
    },
  };

  // Default fallback order; the user's selected proxy is moved to
  // the front of this list at fetch time. (Direct fetch is intentionally
  // omitted — it almost always trips CORS and spams the console.)
  const PROXY_CHAIN = ['allorigins', 'corsproxy', 'codetabs'];

  // ── Helpers ─────────────────────────────────────────────────
  function normalizeUrl(input) {
    if (!input) return null;
    let u = input.trim();
    if (!u) return null;
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try { return new URL(u).href; } catch { return null; }
  }

  function domainOf(u) {
    try { return new URL(u).hostname.replace(/^www\./i, ''); } catch { return u; }
  }

  // Fetch a reply and read it under one timer, so a body that stalls halfway
  // times out too. Never cached: people re-run audits to see what changed.
  async function fetchAndRead(url, read, ms = 20000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      return await read(await fetch(url, { signal: ctrl.signal, cache: 'no-store' }));
    } finally { clearTimeout(t); }
  }

  const failureText = (e) => (e?.name === 'AbortError' ? 'timed out' : e?.message || String(e));

  // The user's preferred relay first, then the others as fallbacks.
  function orderedChain(preferred) {
    const rest = PROXY_CHAIN.filter((k) => k !== preferred);
    return preferred && PROXIES[preferred] ? [preferred, ...rest] : PROXY_CHAIN.slice();
  }

  const isMissing = (status) => status === 404 || status === 410;
  const isRefusal = (status) => [403, 406, 429, 451, 999].includes(status);

  // Some firewalls answer 200 with a "prove you're human" page.
  function isChallenge(html) {
    return /<title>\s*(just a moment\.\.\.|attention required! \| cloudflare|pardon our interruption)/i.test(html.slice(0, 4000));
  }

  // A file isn't a page, whatever its status. Trust the declared type, and
  // look at the content only when there isn't one.
  function isWebPage(type, body) {
    const t = (type || '').toLowerCase();
    if (/text\/html|application\/xhtml\+xml/.test(t)) return true;
    if (t && !t.includes('octet-stream')) return false;
    return /<(!doctype html|html|head|body|title|meta|main|div|h1|p)\b/i.test(body.slice(0, 5000));
  }

  // Work out why a page couldn't be read and say so in plain words. Anything
  // the site itself said settles it; the relays' own errors are a fallback.
  // Returns { code, friendly, hint }.
  function classifyProxyFailure(attempts) {
    const tries = attempts || [];
    const site = tries.filter((a) => a.from === 'site');
    const answered = (test) => site.find((a) => test(a.status));
    const allowHint = 'Many sites block automated visitors. If this one is yours, allow the relay in your firewall or bot protection'
      + (tries.some((a) => a.proxy === PROXIES.allorigins.label) ? ' (its user agent contains “allOrigins”)' : '') + ', then run the audit again.';
    let a;

    if (site.some((x) => x.error === 'ENOTFOUND')) {
      return { code: 'NO_SUCH_SITE', friendly: 'No website was found at this address.', hint: 'Check the spelling of the domain.' };
    }
    if ((a = site.find((x) => x.error && /CERT|SIGNATURE|TLS|SSL/.test(x.error)))) {
      return { code: 'BAD_CERTIFICATE', friendly: `The site’s security certificate has a problem (${a.error}).`, hint: 'It may be expired, incomplete or made out to another domain. Browsers can warn visitors away until it’s fixed.' };
    }
    if ((a = answered(isMissing))) {
      return { code: 'NOT_FOUND', friendly: `This page doesn’t exist. The site answered ${a.status}.`, hint: 'Check the address for typos, or audit the homepage instead.' };
    }
    if (answered((s) => s === 401)) {
      return { code: 'NEEDS_LOGIN', friendly: 'This page needs a login. The site answered 401.', hint: 'Search engines can’t read it either. Audit a public page instead.' };
    }
    if ((a = site.find((x) => x.challenge || isRefusal(x.status)))) {
      return {
        code: 'WAF_BLOCK',
        friendly: a.challenge ? 'The site refused the audit and asked for proof of a human visitor.' : `The site refused the audit. It answered ${a.status}.`,
        hint: allowHint,
      };
    }
    if ((a = answered((s) => s >= 500))) {
      return { code: 'SITE_ERROR', friendly: `The site had a server error. It answered ${a.status}.`, hint: 'The fault is on the site itself, so visitors and Google may see it too. Try again in a few minutes.' };
    }
    if ((a = site.find((x) => x.error))) {
      return { code: 'SITE_DOWN', friendly: `The site didn’t respond (${a.error}).`, hint: 'It may be down. Open it in your browser to check, then try again.' };
    }
    if (site.some((x) => x.ok)) {
      return { code: 'EMPTY_PAGE', friendly: 'The site sent back an empty page.', hint: 'If it looks normal in your browser, the site may be hiding its content from automated visitors.' };
    }

    if (tries.some((x) => x.from === 'unclear' && isRefusal(x.status))) {
      return { code: 'WAF_BLOCK', friendly: 'The site probably refused the audit.', hint: allowHint };
    }
    if (tries.length && tries.every((x) => x.error === 'timed out')) {
      return { code: 'ALL_TIMEOUT', friendly: 'The page took too long to arrive through every relay.', hint: 'The site may be slow, or the relays busy. Try again in a minute.' };
    }
    if (tries.length && tries.every((x) => x.from === 'relay')) {
      return { code: 'PROXY_DOWN', friendly: 'The free relay services aren’t responding right now.', hint: 'This isn’t a problem with the site. Try again in a few minutes.' };
    }
    return { code: 'CHAIN_FAILED', friendly: 'None of the relays could read the page.', hint: 'The site may be down, or may be refusing automated visitors. Open it in your browser to check.' };
  }

  // One attempt, in words: "allorigins.win: the site answered 403".
  function describeAttempt(a) {
    const what = a.status || a.error || 'no answer';
    if (a.from === 'site') {
      if (a.challenge) return `${a.proxy}: the site asked for proof of a human visitor`;
      if (a.error) return `${a.proxy}: couldn’t reach the site (${a.error})`;
      return `${a.proxy}: the site answered ${a.status}${a.ok && !a.bytes ? ' with an empty page' : ''}`;
    }
    return a.from === 'relay' ? `${a.proxy}: the relay itself failed (${what})` : `${a.proxy}: ${what} (from the site or the relay, it doesn’t say which)`;
  }

  // Ask each relay in turn until one delivers the page. A short reply is kept
  // in case nothing fuller turns up; an empty one never counts as a page.
  async function fetchThroughChain(url, chain, opts = {}) {
    const onTry = opts.onTry || (() => {});
    const timeoutMs = opts.timeoutMs || 18000;
    const minBytes = opts.minBytes ?? 100;
    const attempts = [];
    let best = null;

    for (let i = 0; i < chain.length; i++) {
      const proxy = PROXIES[chain[i]];
      if (!proxy) continue;
      onTry({ try: i + 1, of: chain.length, proxy: proxy.label, url });
      const started = performance.now();
      let reply;
      try {
        reply = await fetchAndRead(proxy.build(url), proxy.read, timeoutMs);
      } catch (e) {
        // A timeout could be a slow site or a slow relay.
        reply = { from: e?.name === 'AbortError' ? 'unclear' : 'relay', status: 0, error: failureText(e) };
      }
      const ms = performance.now() - started;
      const body = reply.body || '';
      const challenge = isChallenge(body);
      const ok = reply.from === 'site' && reply.status >= 200 && reply.status < 300 && !challenge;
      attempts.push({ proxy: proxy.label, from: reply.from, status: reply.status, error: reply.error, ms, bytes: body.length, challenge, ok });

      if (ok && body.trim()) {
        const page = { ok: true, html: body, type: reply.type || '', status: reply.status, ms, via: proxy.label, attempts };
        if (body.length >= minBytes) return page;
        if (!best || body.length > best.html.length) best = page;
      }
      // A missing page or domain is missing for everyone. Any other answer may
      // only be about this relay, so the next one gets a turn.
      if (reply.from === 'site' && (isMissing(reply.status) || reply.error === 'ENOTFOUND')) break;
    }

    if (best) return best;
    return { ok: false, status: attempts.find((a) => a.from === 'site' && a.status)?.status || 0, ms: 0, via: null, attempts };
  }

  async function fetchPage(url, proxyKey = 'allorigins', opts = {}) {
    const res = await fetchThroughChain(url, orderedChain(proxyKey), {
      timeoutMs: 18000,
      minBytes: 100,
      onTry: opts.onTry,
    });
    let problem = null;
    if (!res.ok) problem = classifyProxyFailure(res.attempts);
    else if (!isWebPage(res.type, res.html)) {
      const kind = res.type ? ` (${res.type.split(';')[0].trim()})` : '';
      problem = { code: 'NOT_A_PAGE', friendly: `This address is a file${kind}, not a web page.`, hint: 'Enter the address of a page, such as the homepage.' };
    }
    if (problem) {
      throw Object.assign(new Error(problem.friendly), { ...problem, status: res.status, attempts: res.attempts });
    }
    return {
      html: res.html, ms: res.ms, finalUrl: url, status: res.status,
      via: res.via, attempts: res.attempts,
    };
  }

  async function probeHead(url, proxyKey = 'allorigins') {
    // Probe a path via the proxy chain. Returns { ok, status, size, text, type }.
    // Cap to first 2 proxies — robots.txt / sitemap probes are nice-to-have
    // and shouldn't blow the audit budget.
    const chain = orderedChain(proxyKey).slice(0, 2);
    const res = await fetchThroughChain(url, chain, { timeoutMs: 7000, minBytes: 1 });
    return {
      ok: res.ok,
      status: res.status,
      size: res.html ? res.html.length : 0,
      text: res.html || '',
      type: res.type || '',
      via: res.via,
    };
  }

  // Response headers. Only some relays pass them on, and allOrigins isn't one
  // of them. `complete` means we're sure we saw what the site sent: without
  // it, a missing header proves nothing.
  const HEADER_SOURCES = {
    codetabs: {
      build: (u) => `https://api.codetabs.com/v1/headers/?domain=${encodeURIComponent(u)}`,
      // A list that starts each redirect hop with its status line, either as
      // { "HTTP/2 200": "", "Server": "nginx" } or as { name, value } pairs.
      // Only the last hop is the page itself.
      async read(r) {
        const headers = new Map(), redirects = [];
        let status = 0;
        const endHop = () => {
          if (status >= 300 && status < 400 && headers.has('location')) { redirects.push(headers.get('location')); headers.clear(); }
        };
        const list = r.ok ? await r.json() : [];
        (Array.isArray(list) ? list : [list]).forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const pairs = 'name' in item && 'value' in item ? [[item.name, item.value]] : Object.entries(item);
          if (pairs.some(([k]) => /^http\/\d/i.test(k))) { endHop(); headers.clear(); }
          pairs.forEach(([k, v]) => {
            const line = /^(?:http\/[\d.]+|status)\b\s*(.*)$/i.exec(String(k).trim());
            if (line) status = parseInt((`${line[1]} ${v}`.match(/\b\d{3}\b/) || [])[0], 10) || status;
            else headers.set(String(k).trim().toLowerCase(), String(v));
          });
        });
        endHop();
        return { status, headers, redirects, complete: headers.size > 0 };
      },
    },
    corsproxy: {
      build: PROXIES.corsproxy.build,
      // Browsers hide headers a relay doesn't expose, and the relay adds some
      // of its own, so these on their own don't show that we saw the site's.
      async read(r) {
        const headers = new Map();
        r.headers.forEach((v, k) => headers.set(k.toLowerCase(), v));
        const provesNothing = /^(cache-control|content-.*|expires|last-modified|pragma|date|vary|age|server|via|nel|report-to|alt-svc|priority|connection|keep-alive|transfer-encoding|cf-.*|access-control-.*)$/;
        return { status: r.status, headers, complete: r.ok && [...headers.keys()].some((k) => !provesNothing.test(k) || k === 'content-security-policy') };
      },
    },
  };

  // Fetch the site's response headers. Returns { ok, status, headers: Map, via,
  // finalUrl }; `ok` is false when no relay would show them, which is not the
  // same as the site not sending them. `finalUrl` is where redirects ended up.
  async function fetchHeaders(url) {
    const attempts = [];
    let finalUrl = url;
    for (const key of ['codetabs', 'corsproxy']) {
      const { label } = PROXIES[key];
      try {
        const { status, headers, complete, redirects = [] } = await fetchAndRead(HEADER_SOURCES[key].build(url), HEADER_SOURCES[key].read, 12000);
        finalUrl = redirects.reduce((from, to) => new URL(to, from).href, finalUrl);
        attempts.push({ proxy: label, status, headerCount: headers.size });
        if (complete) return { ok: true, status, headers, via: label, finalUrl, attempts };
      } catch (e) {
        attempts.push({ proxy: label, status: 0, error: failureText(e) });
      }
    }
    return { ok: false, status: 0, headers: new Map(), via: null, finalUrl, attempts };
  }

  // ── Reading a page ──────────────────────────────────────────
  // <noscript> only shows when scripts are off. Parsed as it stands, its
  // contents count as part of the page, and a tracking pixel in there ends the
  // <head> early. As a <template> it's inert.
  function parseHtml(html) {
    const inert = html.replace(/<noscript\b/gi, '<template data-noscript').replace(/<\/noscript\b/gi, '</template');
    return new DOMParser().parseFromString(inert, 'text/html');
  }

  const attr = (el, name) => (el?.getAttribute(name) || '').trim();
  const squeeze = (text) => text.replace(/\s+/g, ' ').trim();
  const isSite = (host, domain) => host === domain || host.endsWith('.' + domain);

  const BLOCKS = new Set('ADDRESS ARTICLE ASIDE BLOCKQUOTE BR BUTTON DD DETAILS DIALOG DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OL OPTION P PRE SECTION SUMMARY TABLE TD TH TR UL'.split(' '));

  const NOT_TEXT = 'script, style, template, svg, select, datalist, textarea, iframe, object, video, audio, canvas';

  // Text with a line per block, so "<li>One</li><li>Two</li>" is two words.
  function readText(root, skip) {
    let out = '';
    (function walk(node) {
      node.childNodes.forEach((child) => {
        if (child.nodeType === 3) out += child.data.replace(/\s+/g, ' ');
        if (child.nodeType !== 1 || child.matches(NOT_TEXT) || skip?.(child)) return;
        const block = BLOCKS.has(child.tagName);
        if (block) out += '\n';
        walk(child);
        if (block) out += '\n';
      });
    })(root);
    return out.split('\n').map((line) => line.trim()).filter(Boolean).join('\n');
  }

  // Menus and the page's own header and footer repeat on every page. A header
  // with the main heading in it is an introduction, so that one counts.
  const isRepeated = (el) => el.matches('nav, [role="navigation" i]')
    || (el.matches('header, footer') && !el.closest('article, main, section') && !el.querySelector('h1'));

  // Thai, Chinese, Japanese and a few others don't put spaces between words.
  const UNSPACED = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
  function wordsIn(text) {
    if (UNSPACED.test(text) && global.Intl?.Segmenter) {
      return [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)].filter((s) => s.isWordLike).map((s) => s.segment);
    }
    return text.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu) || [];
  }

  const COMMON = new Set('the a an of to and or in on for is are was were be by with as at from this that it its i you we our your their they he she his her can will would should could may might do does did have has had but not no if so than then about into out up down over under more most some any all one two also just only my me us them what which who whose how when where why'.split(' '));

  function countSyllables(word) {
    word = word.toLowerCase().replace(/[^a-z]/g, '');
    if (word.length <= 3) return 1;
    word = word.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
    return (word.match(/[aeiouy]{1,2}/g) || ['']).length;
  }

  // Flesch reading ease, or null unless there's enough English prose to judge.
  // Headings, menus and lists aren't sentences, so they're left out.
  function readingEase(text, words) {
    const isEnglish = words.filter((w) => COMMON.has(w.toLowerCase())).length > words.length * 0.2;
    const prose = text.split('\n').filter((line) => /[.!?]["'”’)]*$/.test(line)).join('\n');
    const own = wordsIn(prose);
    if (!isEnglish || own.length < 100) return null;
    const sentences = prose.split(/[.!?]+["'”’)]*(?=\s|$)/).filter((s) => s.trim()).length;
    return 206.835 - 1.015 * (own.length / sentences) - 84.6 * (own.reduce((n, w) => n + countSyllables(w), 0) / own.length);
  }

  // Files the page loads, sorted by what browsers do when one starts with
  // http:// on a secure page. Plain links aren't files the page loads.
  const BLOCKED_IF_INSECURE = [['script', 'src'], ['link[rel~="stylesheet" i]', 'href'], ['link[rel~="preload" i]', 'href'], ['link[rel~="modulepreload" i]', 'href'], ['iframe', 'src'], ['object', 'data']];
  const UPGRADED_IF_INSECURE = [['img, video, audio, source', 'src'], ['img, source', 'srcset'], ['video', 'poster'], ['link[rel~="icon" i]', 'href']];
  function insecureFiles(doc, sources) {
    const found = sources.flatMap(([selector, name]) => [...doc.querySelectorAll(selector)]
      .flatMap((el) => (name === 'srcset' ? attr(el, name).split(/,\s+/) : [attr(el, name)]))
      .map((u) => u.trim().split(/\s/)[0]).filter((u) => /^http:/i.test(u)));
    return [...new Set(found)];
  }

  function readImages(doc) {
    const isPixel = (i) => (attr(i, 'width') === '1' && attr(i, 'height') === '1') || /display\s*:\s*none/i.test(attr(i, 'style')); // visitor tracking
    const imgs = [...doc.querySelectorAll('img')].filter((i) => !isPixel(i));
    const nameless = (el) => !el.textContent.trim() && !attr(el, 'aria-label') && !attr(el, 'aria-labelledby') && !attr(el, 'title');
    const missing = imgs.filter((i) => {
      if (attr(i, 'alt') || attr(i, 'aria-label') || attr(i, 'aria-labelledby')) return false;
      // alt="" marks decoration. But a link with nothing else in it needs a name.
      const link = i.closest('a[href]');
      if (link && nameless(link) && ![...link.querySelectorAll('img')].some((x) => attr(x, 'alt'))) return true;
      return !i.hasAttribute('alt') && !i.matches('[role="presentation" i], [role="none" i], [aria-hidden="true" i]');
    });
    const fileName = (i) => {
      const src = [attr(i, 'data-src'), attr(i, 'src')].find((u) => u && !u.startsWith('data:')) || '';
      const name = src.split(/[?#]/)[0].split('/').pop();
      try { return decodeURIComponent(name).slice(0, 60); } catch { return name.slice(0, 60); }
    };
    const isModern = (i) => /\.(webp|avif)([?#]|$)/i.test(attr(i, 'src')) || !!i.closest('picture')?.querySelector('source[type="image/webp" i], source[type="image/avif" i]');
    return {
      total: imgs.length,
      missingAlt: missing.length,
      missingAltExamples: [...new Set(missing.map(fileName).filter(Boolean))].slice(0, 5),
      lazy: imgs.filter((i) => attr(i, 'loading').toLowerCase() === 'lazy').length,
      modern: imgs.filter(isModern).length,
      dimensioned: imgs.filter((i) => (attr(i, 'width') && attr(i, 'height')) || /aspect-ratio|width\s*:[^;]+;.*height\s*:/i.test(attr(i, 'style'))).length,
    };
  }

  // Who wrote the page and when, from places search engines read.
  function readByline(doc, schema) {
    const meta = (name) => attr(doc.querySelector(`meta[property="${name}" i], meta[name="${name}" i]`), 'content');
    const nameOf = (v) => (Array.isArray(v) ? v.map(nameOf).filter(Boolean).join(', ') : typeof v === 'string' ? v : v?.name || '');
    const isLink = (v) => /^https?:/i.test(v);
    // Plugins call ordinary pages og:type "article" too, but only give real
    // articles a publishing date.
    const isArticle = schema.types.some((t) => /(Article|BlogPosting)$/.test(t)) || (/^article$/i.test(meta('og:type')) && !!meta('article:published_time'));
    const author = [nameOf(schema.first('author')), meta('author'), meta('article:author'), squeeze(doc.querySelector('[rel~="author" i], [itemprop="author" i]')?.textContent || '')].find((v) => v && !isLink(v)) || '';
    const date = [schema.first('dateModified'), schema.first('datePublished'), meta('article:modified_time'), meta('article:published_time'), isArticle && attr(doc.querySelector('time[datetime]'), 'datetime')].find((v) => v && !isNaN(Date.parse(v)));
    return { isArticle, author: author.slice(0, 80), date: date ? new Date(date).toISOString().slice(0, 10) : '' };
  }

  // Judged by files and tags WordPress itself adds. The word in an article, or
  // a link to wordpress.org, proves nothing.
  function readWordPress(doc) {
    const files = [...doc.querySelectorAll('script[src], link[rel~="stylesheet" i]')].map((el) => attr(el, 'src') || attr(el, 'href'));
    const generator = [...doc.querySelectorAll('meta[name="generator" i]')].map((m) => attr(m, 'content')).find((g) => /^wordpress\b/i.test(g)) || null;
    const named = (folder) => [...new Set(files.map((f) => (f.match(new RegExp(`/wp-content/${folder}/([\\w.-]+)/`)) || [])[1]).filter(Boolean))];
    return {
      isWordPress: !!generator || !!doc.querySelector('link[rel="https://api.w.org/"]') || files.some((f) => /\/wp-(content|includes)\//.test(f)),
      generator,
      version: (generator?.match(/([\d.]+)/) || [])[1] || null,
      theme: named('themes')[0] || null,
      plugins: named('plugins'),
    };
  }

  const SOCIAL = { 'facebook.com': 'Facebook', 'instagram.com': 'Instagram', 'linkedin.com': 'LinkedIn', 'youtube.com': 'YouTube', 'x.com': 'X', 'twitter.com': 'X', 'tiktok.com': 'TikTok', 'pinterest.com': 'Pinterest', 'github.com': 'GitHub', 'threads.net': 'Threads', 'bsky.app': 'Bluesky' };
  const APP_ROOTS = '#root, #app, #__next, #__nuxt, #___gatsby, #svelte, app-root, [ng-app], [ng-version], [data-reactroot]';
  const VAGUE_LINK = /^(click here|here|read more|learn more|more|more info|details|continue reading|link|this|go)\W*$/i;

  // Everything the checks need to know about a page. Plain data, so it can be
  // saved and opened again later.
  function extractSignals(html, url, { upgradesInsecure = false } = {}) {
    const doc = parseHtml(html);
    const all = (selector) => [...doc.querySelectorAll(selector)];
    const meta = (name) => attr(doc.querySelector(`meta[name="${name}" i]`), 'content');
    const pageUrl = new URL(url);
    const host = domainOf(url);
    const isHttps = pageUrl.protocol === 'https:';
    let base = url;
    try { base = new URL(attr(doc.querySelector('base[href]'), 'href'), url).href; } catch {}
    const absolute = (href) => { try { return new URL(href, base).href; } catch { return href; } };

    // What search engines are told about this page
    const canonicalLinks = all('link[rel~="canonical" i]').filter((l) => attr(l, 'href'));
    const inHead = canonicalLinks.filter((l) => doc.head.contains(l));
    const robotsTags = all('meta[name="robots" i], meta[name="googlebot" i]').map((m) => ({ agent: attr(m, 'name').toLowerCase(), content: attr(m, 'content') }));

    // Text
    const headings = {};
    ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].forEach((tag) => {
      headings[tag] = all(tag).map((h) => squeeze(readText(h)) || attr(h.querySelector('img[alt]'), 'alt')).filter(Boolean);
    });
    const levels = all('h1, h2, h3, h4, h5, h6').map((h) => +h.tagName[1]);
    const text = readText(doc.body, isRepeated);
    const words = wordsIn(text);
    const counts = new Map();
    words.map((w) => w.toLowerCase()).filter((w) => !COMMON.has(w) && !/^[\d.,-]+$/.test(w) && w.length > (UNSPACED.test(w) ? 1 : 2)).forEach((w) => counts.set(w, (counts.get(w) || 0) + 1));

    // A page that arrives as an empty shell for scripts to fill
    const emptyRoot = all(APP_ROOTS).some((el) => wordsIn(readText(el)).length < 10);
    const asksForJs = all('template[data-noscript]').some((t) => /(enable|need|require|activate|turn on)[^]{0,80}javascript/i.test(t.content.textContent));
    const needsJs = words.length < 50 && !!doc.querySelector('script') && (emptyRoot || !words.length || (asksForJs && words.length < 20));

    // Links
    const internal = new Set(), nofollow = [];
    let external = 0;
    const socials = new Set();
    const here = pageUrl.href.split('#')[0];
    all('a[href]').forEach((a) => {
      let to;
      try { to = new URL(attr(a, 'href'), base); } catch { return; }
      if (!/^https?:$/.test(to.protocol)) return;
      to.hash = '';
      if (/nofollow/i.test(attr(a, 'rel'))) nofollow.push(to.href);
      if (domainOf(to.href) === host) { if (to.href !== here) internal.add(to.href); return; }
      external++;
      const social = Object.keys(SOCIAL).find((domain) => isSite(domainOf(to.href), domain));
      if (social && !/^\/(sharer?|intent|shareArticle|pin\/create)\b/i.test(to.pathname)) socials.add(SOCIAL[social]);
    });

    // Link previews
    const og = {}, twitter = {};
    all('meta[property^="og:" i], meta[name^="og:" i]').forEach((m) => { og[(attr(m, 'property') || attr(m, 'name')).toLowerCase()] ||= attr(m, 'content'); });
    all('meta[name^="twitter:" i], meta[property^="twitter:" i]').forEach((m) => { twitter[(attr(m, 'name') || attr(m, 'property')).toLowerCase()] ||= attr(m, 'content'); });

    const { first, ...schema } = global.SERPSCOPE.schemaCheck.read(doc);

    // Form fields and buttons
    const fields = all('input:not([type="hidden" i]):not([type="submit" i]):not([type="button" i]):not([type="reset" i]):not([type="image" i]), select, textarea');
    const labelled = new Set(all('label[for]').map((l) => attr(l, 'for')));
    const hasName = (el) => !!(attr(el, 'aria-label') || attr(el, 'aria-labelledby') || attr(el, 'title'));

    const loadsInsecure = isHttps && !upgradesInsecure && !all('meta[http-equiv="Content-Security-Policy" i]').some((m) => /upgrade-insecure-requests/i.test(attr(m, 'content')));
    const isScript = (s) => /^$|javascript|ecmascript/i.test(attr(s, 'type'));

    return {
      url, host, isHttps,
      title: squeeze(doc.title),
      metaDesc: squeeze(meta('description')),
      lang: attr(doc.documentElement, 'lang'),
      viewport: meta('viewport'),
      robotsTags,
      canonicals: inHead.map((l) => absolute(attr(l, 'href'))),
      canonicalInBody: !inHead.length && canonicalLinks.length > 0,
      hreflang: all('link[rel~="alternate" i][hreflang]').map((l) => attr(l, 'hreflang')),
      headings,
      wordCount: words.length,
      needsJs,
      flesch: readingEase(text, words),
      topKeywords: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 15),
      byline: readByline(doc, { ...schema, first }),
      links: { internal: internal.size, external, nofollow: nofollow.length },
      internalLinks: [...internal],
      socials: [...socials],
      images: readImages(doc),
      og, twitter, schema,
      mixed: { blocked: loadsInsecure ? insecureFiles(doc, BLOCKED_IF_INSECURE) : [], upgraded: loadsInsecure ? insecureFiles(doc, UPGRADED_IF_INSECURE) : [] },
      htmlSize: new TextEncoder().encode(html).length,
      hasFavicon: !!doc.querySelector('link[rel~="icon" i]'),
      hints: { renderBlockingJs: [...doc.head.querySelectorAll('script[src]')].filter((s) => isScript(s) && !s.hasAttribute('async') && !s.hasAttribute('defer')).length },
      structure: {
        genericAnchors: all('a[href]').filter((a) => !attr(a, 'aria-label') && VAGUE_LINK.test(squeeze(a.textContent))).length,
        videos: all('video, iframe[src*="youtube" i], iframe[src*="vimeo" i]').length,
      },
      a11y: {
        inputs: fields.length,
        labeledInputs: fields.filter((f) => hasName(f) || f.closest('label') || labelled.has(attr(f, 'id'))).length,
        namelessButtons: all('button').filter((b) => !b.textContent.trim() && !hasName(b) && !b.querySelector('img[alt]:not([alt=""])')).length,
        headingOrderOk: levels.every((level, i) => !i || level - levels[i - 1] <= 1),
        skipLink: !!doc.querySelector('a[href^="#"][class*="skip" i], a[href="#main" i], a[href="#content" i], a[href="#main-content" i]'),
      },
      pwa: { manifest: !!doc.querySelector('link[rel~="manifest" i]'), appleTouchIcon: !!doc.querySelector('link[rel~="apple-touch-icon" i]'), themeColor: !!meta('theme-color') },
      wordpress: readWordPress(doc),
    };
  }

  // ── robots.txt and sitemap ──────────────────────────────────
  // "unknown" means we failed to look, which never counts against the site.
  async function readRobots(origin, proxyKey) {
    const R = global.SERPSCOPE.robots;
    const r = await probeHead(origin + '/robots.txt', proxyKey);
    if (r.ok && !R.looksReal(r.text)) return { state: 'invalid' };
    if (r.ok) return { state: 'found', rules: R.parse(r.text) };
    // An empty file sets no rules, the same as having none.
    if (isMissing(r.status) || r.status === 200) return { state: 'missing' };
    return { state: r.status >= 500 && !isRefusal(r.status) ? 'error' : 'unknown', status: r.status };
  }

  async function findSitemap(origin, listed, isWordPress, proxyKey) {
    const isSitemap = (url, r) => r.ok && (/<(urlset|sitemapindex|rss|feed)\b/i.test(r.text) || /^\s*https?:\/\/\S+/.test(r.text) || /\.gz($|\?)/i.test(url));
    const usual = ['/sitemap.xml', '/sitemap_index.xml', ...(isWordPress ? ['/wp-sitemap.xml'] : [])];
    let broken = null, sure = true;
    for (const path of listed.length ? listed.slice(0, 3) : usual) {
      let url;
      try { url = new URL(path, origin).href; } catch { broken ||= { url: path, status: 0 }; continue; }
      const r = await probeHead(url, proxyKey);
      if (isSitemap(url, r)) return { state: 'found', url };
      broken ||= { url, status: r.status };
      if (!r.ok && !isMissing(r.status) && r.status !== 200) sure = false;
    }
    if (!sure) return { state: 'unknown' };
    return listed.length ? { state: 'broken', ...broken } : { state: 'missing' };
  }

  // What a page's whole site has in common. The crawl reads it once and hands
  // it to every page's audit.
  async function readSiteFiles(origin, { proxy, isWordPress = false } = {}) {
    const robots = await readRobots(origin, proxy);
    const sitemap = await findSitemap(origin, robots.rules?.sitemaps || [], isWordPress, proxy);
    return { robots, sitemap };
  }

  // ── PSI (lightweight summary derived from full Lighthouse) ──
  function summarizePsi(lhBundle) {
    const m = lhBundle?.mobile || lhBundle?.desktop;
    if (!m) return null;
    return {
      performance: m.scores.performance,
      seo: m.scores.seo,
      lcp: m.metrics.lcp?.displayValue,
      cls: m.metrics.cls?.displayValue,
      fcp: m.metrics.fcp?.displayValue,
      tbt: m.metrics.tbt?.displayValue,
      inp: m.metrics.inp?.displayValue,
      ttfb: m.metrics.ttfb?.displayValue,
    };
  }

  // ── Master audit ────────────────────────────────────────────
  // Options: proxy, psiKey, usePsi, fetchMoz, mozRich, onProgress, plus
  //   main: false   a competitor or crawled page, which skips what only the
  //                 main report shows (headers and AI readiness)
  //   site          robots.txt and sitemap, if the caller has read them already
  async function auditSite(url, opts = {}) {
    const SS = global.SERPSCOPE;
    const proxyKey = opts.proxy || 'allorigins';
    const main = opts.main !== false;
    const say = (phase, msg, level) => opts.onProgress?.({ phase, msg, level });

    say('fetch', `Fetching ${url}`);
    const page = await fetchPage(url, proxyKey, {
      onTry: ({ try: n, of, proxy }) => {
        if (n === 1) say('fetch', `   → via ${proxy}`);
        else say('fetch', `   → falling back to ${proxy} (attempt ${n}/${of})`, 'warn');
      },
    });
    say('parse', `   ✓ fetched ${(page.html.length / 1024).toFixed(1)} KB via ${page.via} in ${(page.ms / 1000).toFixed(2)}s`);

    const seen = main ? await fetchHeaders(url) : null;
    const headers = seen && { ok: seen.ok, xRobotsTag: seen.headers.get('x-robots-tag') || '' };
    const pageUrl = seen?.finalUrl || url; // after redirects, when we can see them
    const signals = extractSignals(page.html, pageUrl, { upgradesInsecure: /upgrade-insecure-requests/i.test(seen?.headers.get('content-security-policy') || '') });

    if (!opts.site) say('probe', 'Checking robots.txt and the sitemap');
    const site = opts.site || await readSiteFiles(new URL(pageUrl).origin, { proxy: proxyKey, isWordPress: signals.wordpress.isWordPress });
    const index = SS.indexability.evaluate({ url, pageUrl, signals, robots: site.robots, headers });

    // Lighthouse (full mobile + desktop via PSI)
    let lighthouse = null;
    if (opts.usePsi !== false) {
      say('psi', 'Running Lighthouse (mobile + desktop) via PSI…');
      try {
        lighthouse = await SS.lighthouse.runLighthouse(url, { apiKey: opts.psiKey || '', onProgress: (p) => say('psi', '   ' + (p.msg || '')) });
      } catch (e) {
        say('psi', '   PSI failed: ' + e.message);
      }
    }

    // Link data for the target. Competitors are looked up together in app.js,
    // which keeps the quota in check.
    let moz = null;
    if (opts.fetchMoz !== false && SS.moz?.hasToken?.()) {
      say('moz', 'Fetching Moz authority data…');
      try {
        moz = await SS.moz.lookup(url, { rich: opts.mozRich !== false });
        if (moz?.da != null) say('moz', `   ✓ DA ${moz.da} · ${moz.linkingDomains || 0} linking domains`);
      } catch (e) {
        say('moz', `   Moz lookup failed: ${e.message}`);
      }
    }

    const aiReadiness = main ? await SS.aiReadiness.analyze({
      url: pageUrl, robots: site.robots, signals, probe: (u) => probeHead(u, proxyKey),
    }) : null;

    say('score', 'Scoring signals');
    const { rules, ...robots } = site.robots; // needed only while auditing, and can be huge
    const audit = {
      url,
      host: domainOf(url),
      timestamp: Date.now(),
      signals, index, moz, aiReadiness, lighthouse,
      site: { robots, sitemap: site.sitemap },
      perf: summarizePsi(lighthouse),
      blockers: lighthouse ? SS.blockers.enumerate(lighthouse) : [],
      _rawHtml: page.html, // for the security scan. Never saved.
    };
    return Object.assign(audit, SS.checks.grade(audit));
  }

  // Expose
  global.SERPSCOPE = global.SERPSCOPE || {};
  global.SERPSCOPE.analyzer = {
    auditSite, extractSignals, readSiteFiles, normalizeUrl, domainOf,
    // Shared with the other modules that need the multi-relay fetch chain.
    _probe: probeHead,
    _fetchPage: fetchPage,
    _fetchHeaders: fetchHeaders,
    _classifyProxyFailure: classifyProxyFailure,
    describeAttempt,
  };
})(window);
