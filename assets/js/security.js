/* ===========================================================
 * SERPSCOPE — Security audit + stack fingerprinting (drawer).
 *
 * Two halves:
 *
 *   1. fingerprint(audit) — sync, passive, no network. Reads the
 *      already-parsed `signals` + the in-memory raw HTML
 *      (`audit._rawHtml`) and detects CMS / framework / e-commerce /
 *      CDN / analytics / libraries.
 *
 *   2. scan(audit, opts, onProgress) — async, on-demand from the
 *      drawer's "Run scan" button. Fetches *response headers* via
 *      the analyzer's header-aware proxy chain, probes a small
 *      whitelist of high-signal exposed paths, and — when
 *      WordPress is detected — enumerates plugin & theme VERSIONS
 *      by re-parsing the raw HTML for `?ver=X.Y.Z`, then compares
 *      each to the latest release via the public wordpress.org
 *      API (api.wordpress.org).
 *
 * The combined result is rendered into the drawer body as a single
 * scrollable "security checklist" with status glyphs, severity
 * pills, evidence one-liners, and expandable why/fix details.
 *
 * Honest scope: client-side via CORS proxies — Set-Cookie is often
 * stripped, TLS / cipher analysis is impossible from the browser,
 * exposed-path probes are intentionally a short whitelist (10 paths)
 * to avoid scanner-like behavior. Vulnerability CVE lookups are out
 * of scope for v1 — findings flag "X versions behind" only.
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  // ── Helpers ────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function safeUrl(u) { try { return new URL(u); } catch { return null; } }
  function parseVer(v) {
    const m = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v || ''));
    if (!m) return null;
    return [parseInt(m[1], 10) || 0, parseInt(m[2], 10) || 0, parseInt(m[3], 10) || 0];
  }
  function diffTier(installed, latest) {
    if (!installed || !latest) return null;
    if (installed[0] < latest[0]) return 'major';
    if (installed[1] < latest[1]) return 'minor';
    if (installed[2] < latest[2]) return 'patch';
    if (installed[0] === latest[0] && installed[1] === latest[1] && installed[2] === latest[2]) return 'current';
    return 'ahead'; // installed > latest (pre-release / custom)
  }
  function tierSeverity(tier) {
    return { current: null, ahead: null, patch: 'P3', minor: 'P2', major: 'P1' }[tier] || null;
  }
  function tierStatus(tier) {
    return { current: 'pass', ahead: 'info', patch: 'info', minor: 'warn', major: 'fail' }[tier] || 'info';
  }
  function verStr(arr) { return arr ? arr.join('.') : '—'; }

  // ── Fingerprinting (sync, no fetch) ─────────────────────────
  // Returns { cms, framework, ecommerce, hosting, cdn, analytics, tagManagers, libraries, language }.
  // Detection is table-driven where possible; each finding cites the
  // evidence that produced it so the UI can show "saw __NEXT_DATA__".
  function fingerprint(audit) {
    const s = audit?.signals || {};
    const html = audit?._rawHtml || '';
    const lowerHtml = html.toLowerCase();
    const result = {
      cms: null, framework: null, ecommerce: null, hosting: null,
      cdn: [], analytics: [], tagManagers: [], libraries: [], language: [],
    };

    // ---- CMS ----
    if (s.wordpress?.isWordPress) {
      result.cms = { id: 'wordpress', name: 'WordPress', version: s.wordpress.version || null, evidence: s.wordpress.generator ? `<meta generator>: ${s.wordpress.generator}` : 'wp-content / wp-includes asset paths' };
    } else if (/<meta\s+name=["']generator["']\s+content=["']Drupal/i.test(html)) {
      const m = /Drupal\s+([\d.]+)/i.exec(html);
      result.cms = { id: 'drupal', name: 'Drupal', version: m?.[1] || null, evidence: '<meta generator> = Drupal' };
    } else if (/<meta\s+name=["']generator["']\s+content=["']Joomla/i.test(html)) {
      result.cms = { id: 'joomla', name: 'Joomla', version: null, evidence: '<meta generator> = Joomla' };
    } else if (/<meta\s+name=["']generator["']\s+content=["']Ghost/i.test(html)) {
      const m = /Ghost\s+([\d.]+)/i.exec(html);
      result.cms = { id: 'ghost', name: 'Ghost', version: m?.[1] || null, evidence: '<meta generator> = Ghost' };
    } else if (lowerHtml.includes('shopify.com') || lowerHtml.includes('cdn.shopify.com')) {
      result.cms = { id: 'shopify', name: 'Shopify', version: null, evidence: 'cdn.shopify.com asset references' };
    } else if (lowerHtml.includes('wixstatic.com') || /<meta\s+name=["']generator["']\s+content=["']Wix/i.test(html)) {
      result.cms = { id: 'wix', name: 'Wix', version: null, evidence: 'wixstatic.com / Wix generator meta' };
    } else if (/squarespace\.com|static1\.squarespace/i.test(html)) {
      result.cms = { id: 'squarespace', name: 'Squarespace', version: null, evidence: 'squarespace.com asset references' };
    } else if (lowerHtml.includes('webflow.com') || /<html[^>]+data-wf-page=/i.test(html)) {
      result.cms = { id: 'webflow', name: 'Webflow', version: null, evidence: 'data-wf-page attribute' };
    } else if (lowerHtml.includes('contentful.com')) {
      result.cms = { id: 'contentful', name: 'Contentful (headless)', version: null, evidence: 'contentful.com asset references' };
    }

    // ---- Framework ----
    if (/<script[^>]+id=["']__NEXT_DATA__["']/i.test(html) || lowerHtml.includes('/_next/')) {
      const m = /"buildId"\s*:\s*"([^"]+)"/.exec(html);
      result.framework = { id: 'nextjs', name: 'Next.js', version: null, evidence: `__NEXT_DATA__${m ? ` · buildId ${m[1].slice(0, 12)}` : ''}` };
    } else if (/window\.__NUXT__/.test(html)) {
      result.framework = { id: 'nuxt', name: 'Nuxt.js', version: null, evidence: '__NUXT__ runtime global' };
    } else if (lowerHtml.includes('gatsby-') || lowerHtml.includes('___gatsby')) {
      result.framework = { id: 'gatsby', name: 'Gatsby', version: null, evidence: '___gatsby DOM root / gatsby-* assets' };
    } else if (/<html[^>]+ng-version=["']([\d.]+)/i.test(html)) {
      const m = /ng-version=["']([\d.]+)/i.exec(html);
      result.framework = { id: 'angular', name: 'Angular', version: m?.[1] || null, evidence: `ng-version="${m?.[1]}"` };
    } else if (/data-reactroot|data-react-helmet/i.test(html)) {
      result.framework = { id: 'react', name: 'React', version: null, evidence: 'data-reactroot attribute' };
    } else if (/data-v-[a-f0-9]{6,}/i.test(html) || /<\w+[^>]+v-cloak/i.test(html)) {
      result.framework = { id: 'vue', name: 'Vue.js', version: null, evidence: 'data-v-* hashes / v-cloak directive' };
    } else if (/svelte-[a-z0-9]{6,}/i.test(html)) {
      result.framework = { id: 'svelte', name: 'Svelte', version: null, evidence: 'svelte-* class hashes' };
    } else if (/<astro-island|astro-slot/i.test(html)) {
      result.framework = { id: 'astro', name: 'Astro', version: null, evidence: 'astro-island elements' };
    }

    // ---- E-commerce overlay ----
    if (lowerHtml.includes('woocommerce')) {
      const m = /woocommerce[\/-]assets[^"']*\?ver=([\d.]+)/i.exec(html);
      result.ecommerce = { id: 'woocommerce', name: 'WooCommerce', version: m?.[1] || null, evidence: 'woocommerce classes / assets' };
    } else if (result.cms?.id === 'shopify') {
      result.ecommerce = { id: 'shopify', name: 'Shopify storefront', version: null, evidence: 'Shopify CMS' };
    } else if (/Mage\.Cookies|mage\/|magento_/i.test(html)) {
      result.ecommerce = { id: 'magento', name: 'Magento', version: null, evidence: 'Magento JS runtime' };
    } else if (/bigcommerce\.com\/stencil/.test(lowerHtml)) {
      result.ecommerce = { id: 'bigcommerce', name: 'BigCommerce', version: null, evidence: 'BigCommerce Stencil asset paths' };
    }

    // ---- CDN / Hosting (from asset URLs; headers added later by scan) ----
    const cdnRules = [
      { id: 'cloudflare', name: 'Cloudflare', pat: /cdnjs\.cloudflare\.com|cloudflare-ipfs|cf-ipfs/i },
      { id: 'jsdelivr',   name: 'jsDelivr',   pat: /cdn\.jsdelivr\.net/i },
      { id: 'cdnjs',      name: 'cdnjs',      pat: /cdnjs\.cloudflare\.com/i },
      { id: 'fastly',     name: 'Fastly',     pat: /fastly\.net/i },
      { id: 'akamai',     name: 'Akamai',     pat: /akamaihd\.net|edgekey\.net/i },
      { id: 'keycdn',     name: 'KeyCDN',     pat: /kxcdn\.com/i },
      { id: 'unpkg',      name: 'unpkg',      pat: /unpkg\.com/i },
    ];
    cdnRules.forEach((r) => { if (r.pat.test(html)) result.cdn.push({ id: r.id, name: r.name, evidence: 'asset CDN reference' }); });

    // ---- Analytics & tag managers ----
    const aRules = [
      { id: 'ga4',        name: 'Google Analytics 4', pat: /googletagmanager\.com\/gtag\/js\?id=G-[A-Z0-9]+/i, kind: 'analytics' },
      { id: 'ga-ua',      name: 'Google Analytics (UA)', pat: /UA-\d{4,}-\d+/i, kind: 'analytics' },
      { id: 'gtm',        name: 'Google Tag Manager',   pat: /googletagmanager\.com\/gtm\.js\?id=GTM-[A-Z0-9]+/i, kind: 'tag' },
      { id: 'plausible',  name: 'Plausible',            pat: /plausible\.io\/js\/plausible/i, kind: 'analytics' },
      { id: 'fathom',     name: 'Fathom',               pat: /cdn\.usefathom\.com/i, kind: 'analytics' },
      { id: 'matomo',     name: 'Matomo',               pat: /matomo\.js|piwik\.js/i, kind: 'analytics' },
      { id: 'hotjar',     name: 'Hotjar',               pat: /static\.hotjar\.com/i, kind: 'analytics' },
      { id: 'mixpanel',   name: 'Mixpanel',             pat: /cdn\.mxpnl\.com|mixpanel\.com/i, kind: 'analytics' },
      { id: 'segment',    name: 'Segment',              pat: /cdn\.segment\.com/i, kind: 'analytics' },
      { id: 'amplitude',  name: 'Amplitude',            pat: /cdn\.amplitude\.com/i, kind: 'analytics' },
      { id: 'fb-pixel',   name: 'Facebook Pixel',       pat: /connect\.facebook\.net\/[^"']*\/fbevents\.js/i, kind: 'analytics' },
      { id: 'tealium',    name: 'Tealium',              pat: /tags\.tiqcdn\.com/i, kind: 'tag' },
    ];
    aRules.forEach((r) => {
      if (r.pat.test(html)) {
        (r.kind === 'tag' ? result.tagManagers : result.analytics).push({ id: r.id, name: r.name, evidence: r.id });
      }
    });

    // ---- JS libraries with version (from query strings or filename) ----
    const libPatterns = [
      { name: 'jQuery',    re: /jquery@(\d+\.\d+(?:\.\d+)?)|jquery[.-]?(?:core|min)?[.-]?(\d+\.\d+(?:\.\d+)?)\.min\.js|jquery[^"']*\?ver=(\d+\.\d+(?:\.\d+)?)/i },
      { name: 'React',     re: /react[.-](?:dom\.)?(?:production\.min\.|min\.)?js\?[^"']*v=(\d+\.\d+(?:\.\d+)?)|react@(\d+\.\d+(?:\.\d+)?)/i },
      { name: 'Vue',       re: /vue[@.](\d+\.\d+(?:\.\d+)?)(?:\/dist|\.min)/i },
      { name: 'Bootstrap', re: /bootstrap[@.\-](\d+\.\d+(?:\.\d+)?)/i },
      { name: 'Lodash',    re: /lodash@(\d+\.\d+(?:\.\d+)?)|lodash[.-](\d+\.\d+(?:\.\d+)?)\.min/i },
      { name: 'Moment',    re: /moment[@.\-](\d+\.\d+(?:\.\d+)?)/i },
      { name: 'Tailwind',  re: /tailwindcss@(\d+\.\d+(?:\.\d+)?)/i },
      { name: 'Alpine.js', re: /alpinejs@(\d+\.\d+(?:\.\d+)?)|alpine\.min\.js\?[^"']*v=(\d+\.\d+(?:\.\d+)?)/i },
      { name: 'htmx',      re: /htmx\.org@(\d+\.\d+(?:\.\d+)?)|htmx[.-](\d+\.\d+(?:\.\d+)?)/i },
    ];
    libPatterns.forEach((p) => {
      const m = p.re.exec(html);
      if (m) {
        // Pick the first numeric capture group that matched.
        const ver = m.slice(1).find((g) => g && /^\d/.test(g)) || null;
        result.libraries.push({ name: p.name, version: ver, source: 'asset-url' });
      }
    });

    return result;
  }

  // ── WordPress version extraction (from raw HTML) ────────────
  // Pulls `?ver=X.Y.Z` per plugin/theme slug from every asset URL.
  // Returns { core, themes: Map(slug→ver), plugins: Map(slug→ver) }.
  function extractWpVersions(html, slugs = {}) {
    const out = { core: null, themes: new Map(), plugins: new Map() };
    if (!html) return out;

    // Core version: from generator meta, RSS link, or wp-emoji asset.
    const genMatch = /<meta\s+name=["']generator["']\s+content=["']WordPress\s+([\d.]+)/i.exec(html);
    if (genMatch) out.core = genMatch[1];
    if (!out.core) {
      const emojiMatch = /\/wp-includes\/js\/wp-emoji-release(?:\.min)?\.js\?ver=([\d.]+)/i.exec(html);
      if (emojiMatch) out.core = emojiMatch[1];
    }

    // Plugin & theme versions — single global pass over the HTML.
    // We accept any slug we encounter; the caller can filter to known.
    const pluginRe = /\/wp-content\/plugins\/([a-z0-9_-]+)\/[^"'?]*\?(?:[^"']*&)?ver=([\d.a-z-]+)/gi;
    const themeRe  = /\/wp-content\/themes\/([a-z0-9_-]+)\/[^"'?]*\?(?:[^"']*&)?ver=([\d.a-z-]+)/gi;
    let m;
    while ((m = pluginRe.exec(html))) {
      const [, slug, ver] = m;
      const prev = out.plugins.get(slug);
      // Keep the highest version we see (sites sometimes ship two).
      if (!prev || (parseVer(ver) && (!parseVer(prev) || diffTier(parseVer(prev), parseVer(ver)) === 'major' || diffTier(parseVer(prev), parseVer(ver)) === 'minor' || diffTier(parseVer(prev), parseVer(ver)) === 'patch'))) {
        out.plugins.set(slug, ver);
      }
    }
    while ((m = themeRe.exec(html))) {
      const [, slug, ver] = m;
      if (!out.themes.has(slug)) out.themes.set(slug, ver);
    }

    return out;
  }

  // ── Header checklist ───────────────────────────────────────
  const HEADER_RULES = [
    {
      id: 'hsts', name: 'Strict-Transport-Security (HSTS)', key: 'strict-transport-security', severity: 'P0',
      why: 'Without HSTS the browser will use HTTP on first visit, exposing users to downgrade attacks.',
      fix: 'Add `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload` to all HTTPS responses and submit to hstspreload.org.',
      evaluate(v) {
        if (!v) return { status: 'fail', evidence: 'header missing' };
        const ma = /max-age=(\d+)/i.exec(v)?.[1];
        const includes = /includeSubDomains/i.test(v);
        const preload  = /preload/i.test(v);
        if (!ma) return { status: 'fail', evidence: 'no max-age directive' };
        const sec = parseInt(ma, 10);
        if (sec < 15768000) return { status: 'warn', evidence: `max-age=${sec} (< 6 months)` };
        if (!includes) return { status: 'warn', evidence: `max-age=${sec} but no includeSubDomains` };
        if (!preload)  return { status: 'pass', evidence: `max-age=${sec}, includeSubDomains; preload missing` };
        return { status: 'pass', evidence: `max-age=${sec}, includeSubDomains, preload` };
      },
    },
    {
      id: 'csp', name: 'Content-Security-Policy', key: 'content-security-policy', severity: 'P0',
      why: 'CSP is the primary defense against XSS and unauthorized resource loads.',
      fix: 'Define a CSP that names specific sources for `script-src`, `style-src`, `img-src` and `default-src`. Avoid `unsafe-inline` and `*`.',
      evaluate(v) {
        if (!v) return { status: 'fail', evidence: 'header missing' };
        const unsafe = /'unsafe-inline'|'unsafe-eval'/i.test(v);
        const wildcard = /\*\s*;|\*\s*$/.test(v);
        if (unsafe) return { status: 'warn', evidence: `present but uses 'unsafe-inline'/'unsafe-eval'` };
        if (wildcard) return { status: 'warn', evidence: 'present but allows wildcard `*` sources' };
        return { status: 'pass', evidence: `${v.length} chars; strict directives` };
      },
    },
    {
      id: 'xcto', name: 'X-Content-Type-Options', key: 'x-content-type-options', severity: 'P1',
      why: 'Prevents the browser from MIME-sniffing responses away from declared types.',
      fix: 'Add `X-Content-Type-Options: nosniff` globally.',
      evaluate(v) {
        if (!v) return { status: 'fail', evidence: 'header missing' };
        if (/nosniff/i.test(v)) return { status: 'pass', evidence: 'nosniff' };
        return { status: 'warn', evidence: `unexpected value: ${v}` };
      },
    },
    {
      id: 'xfo', name: 'X-Frame-Options / frame-ancestors', key: 'x-frame-options', severity: 'P1',
      why: 'Prevents the site from being framed by other origins (clickjacking).',
      fix: 'Add `X-Frame-Options: SAMEORIGIN` OR include `frame-ancestors` in your CSP.',
      evaluate(v, headers) {
        const csp = headers.get('content-security-policy') || '';
        if (v && /(deny|sameorigin|allow-from)/i.test(v)) return { status: 'pass', evidence: v };
        if (/frame-ancestors/i.test(csp)) return { status: 'pass', evidence: 'CSP frame-ancestors' };
        return { status: 'fail', evidence: 'no X-Frame-Options and no CSP frame-ancestors' };
      },
    },
    {
      id: 'refp', name: 'Referrer-Policy', key: 'referrer-policy', severity: 'P2',
      why: 'Controls how much of the URL is leaked in the Referer header on outbound requests.',
      fix: 'Add `Referrer-Policy: strict-origin-when-cross-origin` (or `no-referrer` for stricter sites).',
      evaluate(v) {
        if (!v) return { status: 'warn', evidence: 'header missing (browsers default to strict-origin-when-cross-origin in 2026, but explicit is safer)' };
        return { status: 'pass', evidence: v };
      },
    },
    {
      id: 'permp', name: 'Permissions-Policy', key: 'permissions-policy', severity: 'P2',
      why: 'Lets you disable powerful browser features (camera, microphone, geolocation, etc.) on your origin.',
      fix: 'Add `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()` and extend as needed.',
      evaluate(v) {
        if (!v) return { status: 'warn', evidence: 'header missing' };
        return { status: 'pass', evidence: `${v.split(',').length} directive(s)` };
      },
    },
    {
      id: 'coop', name: 'Cross-Origin-Opener-Policy', key: 'cross-origin-opener-policy', severity: 'P3',
      why: 'Isolates your browsing context group from cross-origin windows (mitigates Spectre and side-channel attacks).',
      fix: 'Add `Cross-Origin-Opener-Policy: same-origin`.',
      evaluate(v) {
        if (!v) return { status: 'info', evidence: 'header missing' };
        return { status: 'pass', evidence: v };
      },
    },
    {
      id: 'corp', name: 'Cross-Origin-Resource-Policy', key: 'cross-origin-resource-policy', severity: 'P3',
      why: 'Lets the server declare which origins may load its resources.',
      fix: 'Add `Cross-Origin-Resource-Policy: same-origin` (or `same-site`) on sensitive responses.',
      evaluate(v) {
        if (!v) return { status: 'info', evidence: 'header missing' };
        return { status: 'pass', evidence: v };
      },
    },
  ];

  const DISCLOSURE_HEADERS = [
    { key: 'server',           name: 'Server',           severity: 'P3', why: 'Discloses server software & version, helping attackers target known vulns.' },
    { key: 'x-powered-by',     name: 'X-Powered-By',     severity: 'P3', why: 'Discloses backend tech (PHP, Express, etc.).' },
    { key: 'x-aspnet-version', name: 'X-AspNet-Version', severity: 'P2', why: 'Discloses exact ASP.NET version — high-value targeting signal.' },
    { key: 'x-runtime',        name: 'X-Runtime',        severity: 'P3', why: 'Discloses backend runtime (Rails, etc.) and timing data.' },
    { key: 'x-generator',      name: 'X-Generator',      severity: 'P3', why: 'Discloses CMS / generator software version.' },
  ];

  function checkHeaders(headersMap) {
    const out = [];
    if (!headersMap || headersMap.size === 0) {
      out.push({
        kind: 'header', id: 'no-headers', severity: null, status: 'info',
        title: 'Security headers not checked', evidence: 'none of the relays passed the site’s headers on',
        why: 'This says nothing about the site itself. To see its headers, run curl -I with the page’s address in a terminal.',
        fix: 'Try the scan again later.',
      });
      return out;
    }
    HEADER_RULES.forEach((r) => {
      const v = headersMap.get(r.key);
      const result = r.evaluate(v, headersMap);
      out.push({
        kind: 'header', id: r.id, severity: result.status === 'pass' ? null : r.severity,
        status: result.status, title: r.name, evidence: result.evidence, why: r.why, fix: r.fix,
      });
    });
    DISCLOSURE_HEADERS.forEach((r) => {
      const v = headersMap.get(r.key);
      if (v) {
        out.push({
          kind: 'header', id: `disc-${r.key}`, severity: r.severity, status: 'warn',
          title: `${r.name} reveals server detail`, evidence: `${r.key}: ${v}`,
          why: r.why, fix: `Configure the server to suppress the \`${r.name}\` header in responses.`,
        });
      } else {
        out.push({
          kind: 'header', id: `disc-${r.key}`, severity: null, status: 'pass',
          title: `${r.name} not disclosed`, evidence: 'header absent',
        });
      }
    });

    // Set-Cookie best-effort.
    const cookies = headersMap.get('set-cookie');
    if (cookies) {
      const missingSecure   = !/Secure/i.test(cookies);
      const missingHttpOnly = !/HttpOnly/i.test(cookies);
      const missingSameSite = !/SameSite=/i.test(cookies);
      const issues = [missingSecure && 'Secure', missingHttpOnly && 'HttpOnly', missingSameSite && 'SameSite'].filter(Boolean);
      if (issues.length) {
        out.push({
          kind: 'header', id: 'cookie-flags', severity: 'P1', status: 'warn',
          title: 'Cookie flags incomplete', evidence: `Set-Cookie missing: ${issues.join(', ')}`,
          why: 'Cookies without Secure / HttpOnly / SameSite are vulnerable to interception, XSS theft, or CSRF.',
          fix: 'Set Secure, HttpOnly, and an appropriate SameSite (Lax or Strict) on every session/auth cookie.',
        });
      } else {
        out.push({ kind: 'header', id: 'cookie-flags', severity: null, status: 'pass', title: 'Cookie flags complete', evidence: 'Secure + HttpOnly + SameSite present' });
      }
    } else {
      out.push({
        kind: 'header', id: 'cookie-flags', severity: null, status: 'info',
        title: 'Cookie flags — unverified', evidence: 'no Set-Cookie returned by the proxy',
        why: 'Most CORS proxies strip Set-Cookie. Cannot verify cookie hardening from the browser.',
      });
    }
    return out;
  }

  // ── Exposed-path probes ────────────────────────────────────
  const EXPOSED_PATHS = [
    { path: '/.git/HEAD',                   severity: 'P0', title: 'Exposed .git directory',           why: 'Exposes full source history and any secrets ever committed.', fix: 'Block /.git/ at the web server. Never deploy .git to production.', confirm: (text) => /^ref:\s+refs\//.test(text || '') },
    { path: '/.env',                        severity: 'P0', title: 'Exposed .env file',                why: 'Frequently contains database credentials, API keys, secrets.', fix: 'Block dotfiles at the web server; rotate every secret in the file immediately.', confirm: (text) => /^[A-Z_][A-Z0-9_]*\s*=/m.test(text || '') },
    { path: '/phpinfo.php',                 severity: 'P0', title: 'phpinfo() exposed',                why: 'Discloses full PHP configuration, env vars, loaded modules — high-value reconnaissance.', fix: 'Delete the phpinfo() page or move it behind auth.', confirm: (text) => /phpinfo\(\)/i.test(text || '') },
    { path: '/server-status',               severity: 'P1', title: 'Apache server-status exposed',     why: 'Discloses current requests, server health, internals.', fix: 'Restrict mod_status to localhost or remove entirely.', confirm: (text) => /Apache Server Status/i.test(text || '') },
    { path: '/.DS_Store',                   severity: 'P3', title: '.DS_Store file exposed',           why: 'Discloses macOS directory listing — minor reconnaissance.', fix: 'Block dotfiles at the web server; clean .DS_Store from the deployed build.', confirm: (text) => /Bud1/.test(text || '') },
    { path: '/xmlrpc.php',                  severity: 'P2', title: 'WordPress XML-RPC enabled',        why: 'XML-RPC is a known DDoS amplification and credential-stuffing surface.', fix: 'Disable XML-RPC unless required (or rate-limit at the WAF/edge).', confirm: (text) => /XML-RPC server/i.test(text || ''), wpOnly: true },
    { path: '/wp-login.php',                severity: null, title: 'WordPress login page',             why: 'Informational — confirms WordPress.', fix: 'Add IP allowlisting, 2FA, or a custom login slug for hardening.', confirm: (text) => /wp-login|wp-submit/i.test(text || ''), wpOnly: true, infoOnly: true },
    { path: '/wp-json/',                    severity: null, title: 'WordPress REST API exposed',       why: 'Informational — WP REST is on by default. Confirm /wp-json/wp/v2/users does not leak usernames.', fix: 'Disable user-enumeration endpoints if not needed; rate-limit at the edge.', confirm: (text) => /^\{/.test(text || ''), wpOnly: true, infoOnly: true },
    { path: '/.well-known/security.txt',    severity: null, title: 'security.txt published',           why: 'Positive signal — provides a clear contact for vulnerability reports.', fix: null, confirm: (text) => /Contact:/i.test(text || ''), positive: true },
    { path: '/robots.txt',                  severity: null, title: 'robots.txt present',               why: 'Informational.', fix: null, confirm: () => true, infoOnly: true },
  ];

  async function probeExposedPaths(origin, isWordPress, probe, onProgress) {
    const out = [];
    const targets = EXPOSED_PATHS.filter((p) => !p.wpOnly || isWordPress);
    const results = await Promise.allSettled(targets.map((p) => probe(origin + p.path).then((r) => ({ ...p, _res: r }))));
    onProgress?.({ phase: 'paths', done: targets.length, total: targets.length });
    results.forEach((r) => {
      if (r.status !== 'fulfilled') return;
      const p = r.value;
      const res = p._res;
      const found = !!res?.ok && p.confirm(res.text || '');
      let status, severity = null, evidence;
      if (!res?.status) {
        status = 'info';
        evidence = 'couldn’t be checked';
      } else if (p.positive) {
        status = found ? 'pass' : 'info';
        evidence = found ? `HTTP ${res.status} · ${res.size} bytes` : `not present (HTTP ${res?.status || 0})`;
        if (!found) severity = 'P3';
      } else if (p.infoOnly) {
        status = found ? 'info' : 'info';
        evidence = found ? `HTTP ${res.status}` : `HTTP ${res?.status || 0}`;
      } else {
        status = found ? (p.severity === 'P0' ? 'fail' : 'warn') : 'pass';
        evidence = found
          ? `HTTP ${res.status} · ${res.size} bytes · content confirmed`
          : `not exposed (HTTP ${res?.status || 0})`;
        if (found) severity = p.severity;
      }
      out.push({
        kind: 'path', id: `path${p.path}`, severity, status,
        title: p.title, path: p.path, evidence, why: p.why, fix: p.fix,
      });
    });
    return out;
  }

  // ── WordPress version enumeration ──────────────────────────
  // Fetches plugin/theme/core info from api.wordpress.org via _probe.
  async function fetchWpResource(url, probe) {
    try {
      const res = await probe(url);
      if (!res?.ok || !res.text) return null;
      // _probe returns text; the API responds with JSON.
      try { return JSON.parse(res.text); } catch { return null; }
    } catch { return null; }
  }

  async function scanWordPress(audit, versions, probe, onProgress) {
    const out = { core: null, plugins: [], themes: [] };
    const isWp = audit?.signals?.wordpress?.isWordPress;
    if (!isWp) return out;

    // Core version: prefer the parsed value (more reliable).
    const installedCore = versions.core || audit.signals.wordpress.version || null;
    onProgress?.({ phase: 'wp-core', msg: 'Checking WordPress core version…' });
    const versionCheck = await fetchWpResource('https://api.wordpress.org/core/version-check/1.7/', probe);
    const latestCore = versionCheck?.offers?.[0]?.version || null;
    const installedV = parseVer(installedCore);
    const latestV = parseVer(latestCore);
    const tier = diffTier(installedV, latestV);
    out.core = {
      installed: installedCore, latest: latestCore,
      tier, status: tierStatus(tier), severity: tierSeverity(tier),
    };

    // Plugins — cap to 25 to bound proxy fetches.
    const knownSlugs = Array.from(versions.plugins.keys()).slice(0, 25);
    // Also include slugs the analyzer surfaced even without a `?ver=` (we'll
    // know latest but not installed).
    (audit.signals.wordpress.plugins || []).forEach((slug) => {
      if (knownSlugs.length < 25 && !knownSlugs.includes(slug)) knownSlugs.push(slug);
    });
    onProgress?.({ phase: 'wp-plugins', msg: `Looking up ${knownSlugs.length} WordPress plugin(s)…` });

    const pluginResults = await Promise.allSettled(knownSlugs.map(async (slug) => {
      const installed = versions.plugins.get(slug) || null;
      const data = await fetchWpResource(`https://api.wordpress.org/plugins/info/1.0/${encodeURIComponent(slug)}.json`, probe);
      const latest = data?.version || null;
      const t = diffTier(parseVer(installed), parseVer(latest));
      return {
        slug, name: data?.name || slug,
        installed, latest,
        tier: t, status: tierStatus(t), severity: tierSeverity(t),
        lastUpdated: data?.last_updated || null,
        activeInstalls: data?.active_installs || null,
        homepage: data?.homepage || null,
      };
    }));
    out.plugins = pluginResults.filter((r) => r.status === 'fulfilled').map((r) => r.value);

    // Theme (single).
    const themeSlug = audit.signals.wordpress.theme;
    if (themeSlug) {
      const installedThemeVer = versions.themes.get(themeSlug) || null;
      onProgress?.({ phase: 'wp-theme', msg: `Looking up theme "${themeSlug}"…` });
      const data = await fetchWpResource(`https://api.wordpress.org/themes/info/1.1/?action=theme_information&request[slug]=${encodeURIComponent(themeSlug)}`, probe);
      const latest = data?.version || null;
      const t = diffTier(parseVer(installedThemeVer), parseVer(latest));
      out.themes.push({
        slug: themeSlug, name: data?.name || themeSlug,
        installed: installedThemeVer, latest,
        tier: t, status: tierStatus(t), severity: tierSeverity(t),
        lastUpdated: data?.last_updated || null,
      });
    }
    return out;
  }

  // ── Top-level orchestrator ─────────────────────────────────
  async function scan(audit, opts = {}, onProgress = () => {}) {
    const A = SS.analyzer;
    if (!A?._fetchHeaders || !A?._probe) throw new Error('Analyzer engine not available');
    const origin = safeUrl(audit.url)?.origin || '';
    const proxyKey = opts.proxy || 'allorigins';
    const probe = (u) => A._probe(u, proxyKey);

    onProgress({ phase: 'headers', msg: 'Fetching response headers…' });
    const headersResult = await A._fetchHeaders(audit.url);

    onProgress({ phase: 'paths', msg: 'Probing exposed paths…' });
    const isWp = !!audit.signals?.wordpress?.isWordPress;
    const pathResults = await probeExposedPaths(origin, isWp, probe, onProgress);

    // Re-parse the cached raw HTML for plugin/theme versions.
    const versions = extractWpVersions(audit._rawHtml || '', audit.signals?.wordpress || {});

    let wp = null;
    if (isWp) {
      wp = await scanWordPress(audit, versions, probe, onProgress);
    }

    onProgress({ phase: 'done' });
    return {
      origin,
      ranAt: Date.now(),
      headers: {
        via: headersResult.via,
        status: headersResult.status,
        count: headersResult.headers?.size || 0,
        findings: checkHeaders(headersResult.ok ? headersResult.headers : null),
      },
      paths: pathResults,
      wp,
      versions: {
        coreFromHtml: versions.core,
        plugins: Object.fromEntries(versions.plugins),
        themes: Object.fromEntries(versions.themes),
      },
    };
  }

  // ── Scoring ────────────────────────────────────────────────
  function computeScore(scanResult) {
    if (!scanResult) return null;
    const all = [].concat(scanResult.headers?.findings || [], scanResult.paths || []);
    let critical = 0, warn = 0, pass = 0, info = 0;
    all.forEach((f) => {
      if (f.status === 'fail') critical++;
      else if (f.status === 'warn') warn++;
      else if (f.status === 'pass') pass++;
      else info++;
    });
    // WP-outdated also counts against the score.
    if (scanResult.wp) {
      const wpItems = [].concat(scanResult.wp.core ? [scanResult.wp.core] : [], scanResult.wp.plugins, scanResult.wp.themes);
      wpItems.forEach((it) => {
        if (it.status === 'fail') critical++;
        else if (it.status === 'warn') warn++;
        else if (it.status === 'pass') pass++;
      });
    }
    const total = critical + warn + pass;
    const raw = total === 0 ? 0 : (pass * 100 + warn * 50) / total;
    return { score: Math.round(raw), critical, warn, pass, info };
  }

  // ── Render: checklist UI inside the drawer body ────────────
  function statusGlyph(status) {
    return { pass: '✓', warn: '!', fail: '✗', info: '◦' }[status] || '◦';
  }
  function sevPill(sev) {
    if (!sev) return '';
    return `<span class="pill ${sev.toLowerCase()}">${sev}</span>`;
  }

  function checklistRow({ status, severity, title, evidence, why, fix }, idx) {
    const hasDetails = (why || fix);
    const glyph = statusGlyph(status);
    const detailsHtml = hasDetails
      ? `<details class="sec-row-details"><summary>Details</summary>
           ${why ? `<p><strong>Why it matters.</strong> ${esc(why)}</p>` : ''}
           ${fix ? `<p><strong>Fix.</strong> ${esc(fix)}</p>` : ''}
         </details>`
      : '';
    return `<div class="sec-row sec-${status}" data-i="${idx}">
      <span class="sec-glyph">${glyph}</span>
      <div class="sec-row-body">
        <div class="sec-row-head">
          ${sevPill(severity)}
          <strong>${esc(title)}</strong>
        </div>
        <div class="sec-row-evidence">${esc(evidence || '')}</div>
        ${detailsHtml}
      </div>
    </div>`;
  }

  function renderSection(id, title, rows, summary) {
    if (!rows || !rows.length) return '';
    return `<section class="sec-section" id="sec-section-${id}">
      <header class="sec-section-head">
        <h3>${esc(title)}</h3>
        <span class="muted small">${esc(summary || '')}</span>
      </header>
      ${rows.map(checklistRow).join('')}
    </section>`;
  }

  function renderFingerprintRows(fp) {
    const rows = [];
    const add = (title, name, evidence) => rows.push({ status: 'info', title, evidence: `${name || '—'}${evidence ? ' · ' + evidence : ''}` });
    add('CMS', fp.cms ? `${fp.cms.name}${fp.cms.version ? ` ${fp.cms.version}` : ''}` : 'not detected', fp.cms?.evidence);
    add('Framework', fp.framework ? `${fp.framework.name}${fp.framework.version ? ` ${fp.framework.version}` : ''}` : 'not detected', fp.framework?.evidence);
    if (fp.ecommerce) add('E-commerce', `${fp.ecommerce.name}${fp.ecommerce.version ? ` ${fp.ecommerce.version}` : ''}`, fp.ecommerce.evidence);
    if (fp.cdn.length)        add('CDN',         fp.cdn.map((c) => c.name).join(', '),         fp.cdn.length + ' detected');
    if (fp.analytics.length)  add('Analytics',   fp.analytics.map((a) => a.name).join(', '),   '');
    if (fp.tagManagers.length) add('Tag managers', fp.tagManagers.map((a) => a.name).join(', '), '');
    if (fp.libraries.length)  add('Libraries',   fp.libraries.map((l) => `${l.name}${l.version ? ` ${l.version}` : ''}`).join(', '), '');
    return rows;
  }

  function renderWpRows(wp) {
    if (!wp) return [];
    const rows = [];
    if (wp.core) {
      const tierLabel = { current: 'current', patch: 'patch behind', minor: 'minor behind', major: 'major behind', ahead: 'ahead' }[wp.core.tier] || '—';
      rows.push({
        status: wp.core.status, severity: wp.core.severity,
        title: `WordPress core ${verStr(parseVer(wp.core.installed))}`,
        evidence: wp.core.latest ? `latest ${wp.core.latest} (${tierLabel})` : 'latest version unknown',
        why: wp.core.tier === 'major' ? 'Major-version-behind WP cores miss security patches that often get back-ported only briefly.' : null,
        fix: wp.core.tier !== 'current' ? 'Update WordPress in wp-admin → Updates. Take a backup first.' : null,
      });
    }
    wp.plugins.forEach((p) => {
      const tierLabel = { current: 'current', patch: 'patch behind', minor: 'minor behind', major: 'major behind', ahead: 'ahead of public release' }[p.tier] || 'unknown';
      const evidence = p.installed
        ? `${p.installed} · latest ${p.latest || '?'} · ${tierLabel}${p.activeInstalls ? ` · ${p.activeInstalls.toLocaleString()}+ installs` : ''}`
        : `installed version not in HTML · latest ${p.latest || '?'}`;
      rows.push({
        status: p.installed ? p.status : 'info', severity: p.installed ? p.severity : null,
        title: `Plugin: ${p.name}`,
        evidence,
        why: p.tier === 'major' || p.tier === 'minor' ? 'Plugins are the #1 WordPress attack vector — outdated plugins are routinely exploited en masse.' : null,
        fix: p.tier === 'major' || p.tier === 'minor' || p.tier === 'patch' ? `Update “${p.name}” in wp-admin → Plugins. Test on staging first if it's customized.` : null,
      });
    });
    wp.themes.forEach((t) => {
      const tierLabel = { current: 'current', patch: 'patch behind', minor: 'minor behind', major: 'major behind' }[t.tier] || 'unknown';
      rows.push({
        status: t.installed ? t.status : 'info', severity: t.installed ? t.severity : null,
        title: `Theme: ${t.name}`,
        evidence: t.installed ? `${t.installed} · latest ${t.latest || '?'} · ${tierLabel}` : 'installed version not in HTML',
        fix: t.tier && t.tier !== 'current' && t.tier !== 'ahead' ? `Update the “${t.name}” theme. Make sure customizations are in a child theme first.` : null,
      });
    });
    return rows;
  }

  function renderScoreBanner(score, fp) {
    if (!score) {
      return `<div class="sec-banner sec-banner-idle">
        <div class="sec-banner-fp">
          <span class="muted small">Detected stack:</span>
          <strong>${esc(fp.cms?.name || 'unknown CMS')}</strong>${fp.framework ? ` · ${esc(fp.framework.name)}` : ''}${fp.ecommerce ? ` · ${esc(fp.ecommerce.name)}` : ''}
        </div>
        <span class="muted small">Click <strong>Run scan</strong> to populate the rest of the checklist.</span>
      </div>`;
    }
    return `<div class="sec-banner">
      <div class="sec-score"><span class="sec-score-num">${score.score}</span><span class="sec-score-of">/ 100</span></div>
      <div class="sec-counts">
        <span class="sec-count sec-count-bad">${score.critical} critical</span>
        <span class="sec-count sec-count-warn">${score.warn} warn</span>
        <span class="sec-count sec-count-good">${score.pass} pass</span>
        <span class="sec-count sec-count-info">${score.info} info</span>
      </div>
    </div>`;
  }

  function renderToc(sections) {
    return `<nav class="sec-toc">${sections.map((s) => `<a href="#sec-section-${s.id}">${esc(s.label)}</a>`).join(' · ')}</nav>`;
  }

  function render(audit, scanResult, root) {
    if (!root) return;
    const fp = fingerprint(audit);
    const score = scanResult ? computeScore(scanResult) : null;
    const headerRows  = scanResult ? (scanResult.headers?.findings || []) : [];
    const pathRows    = scanResult ? (scanResult.paths || [])             : [];
    const wpRows      = scanResult ? renderWpRows(scanResult.wp)          : [];
    const fpRows      = renderFingerprintRows(fp);

    const sections = [
      { id: 'fingerprint', label: 'Stack', rows: fpRows },
    ];
    if (scanResult) {
      sections.push({ id: 'headers', label: 'Headers', rows: headerRows });
      sections.push({ id: 'paths',   label: 'Exposed paths', rows: pathRows });
      if (wpRows.length) sections.push({ id: 'wp', label: 'WordPress', rows: wpRows });
    }

    const headerSummary = scanResult ? `${scanResult.headers.count} headers via ${esc(scanResult.headers.via || '?')}` : '';
    const pathSummary = scanResult ? `${pathRows.filter((r) => r.status === 'fail').length} critical · ${pathRows.filter((r) => r.status === 'warn').length} warn · ${pathRows.filter((r) => r.status === 'pass').length} clean` : '';
    const wpSummary = scanResult?.wp ? `core ${verStr(parseVer(scanResult.wp.core?.installed))} · ${scanResult.wp.plugins.length} plugin(s) · ${scanResult.wp.themes.length} theme(s)` : '';

    root.innerHTML = `
      ${renderScoreBanner(score, fp)}
      ${renderToc(sections)}
      ${renderSection('fingerprint', 'Stack & fingerprint', fpRows, scanResult ? 'identified from HTML + headers' : 'identified from HTML (passive)')}
      ${scanResult ? renderSection('headers', 'HTTP response headers', headerRows, headerSummary) : ''}
      ${scanResult ? renderSection('paths',   'Exposed paths',         pathRows,   pathSummary) : ''}
      ${scanResult && wpRows.length ? renderSection('wp', 'WordPress stack — versions vs latest', wpRows, wpSummary) : ''}
      <p class="muted small sec-disclaimer">Passive client-side audit. Browsers can't analyze TLS/cipher suites; CORS proxies often strip Set-Cookie. Exposed-path probes are limited to a 10-path whitelist to avoid scanner-like behavior. Always confirm flagged findings directly (e.g. <code>curl -I</code>).</p>
    `;
  }

  // Public surface
  SS.security = { fingerprint, extractWpVersions, scan, render, parseRobotsHeaders: null /* placeholder */, HEADER_RULES, EXPOSED_PATHS };
})(window);
