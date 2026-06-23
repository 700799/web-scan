/* ===========================================================
 * SERPSCOPE — AI / Agentic crawler readiness.
 *
 * Surfaces how AI agents and LLM tooling can access the site:
 *
 *   • Per-bot robots.txt evaluation for ~14 known AI crawlers
 *     (GPTBot, ClaudeBot, PerplexityBot, Google-Extended, ...).
 *     Parses robots.txt into User-Agent groups and applies
 *     longest-match-wins precedence for Allow vs Disallow.
 *   • Probes for emerging AI-discovery manifests:
 *         /llms.txt           Anthropic/Mintlify proposal
 *         /llms-full.txt      same, full content variant
 *         /ai.txt             content-licensing declaration
 *         /.well-known/ai-plugin.json   OpenAI plugin manifest
 *         /.well-known/mcp.json         Model Context Protocol
 *         /.well-known/security.txt     RFC 9116
 *   • LLM-friendly structured-data scoring from the schema types
 *     the analyzer already extracted (Article, FAQPage, HowTo, ...).
 *
 * Reuses `SERPSCOPE.analyzer._probe` for manifest fetches — no new
 * proxy logic. Score is a peer signal; it does NOT blend into the
 * composite headline score (preserves history trend lines).
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  // ── Bot taxonomy ────────────────────────────────────────────
  // `id` is the canonical lowercased User-Agent token. `label` is
  // the display name. `category`:
  //   • search   — drives Google/Bing AI Overviews (high value)
  //   • assistant — answers user queries with citations
  //   • training  — scrapes for model training (user may want to opt out)
  const AI_BOTS = [
    { id: 'gptbot',              label: 'GPTBot',              vendor: 'OpenAI',     category: 'training'  },
    { id: 'chatgpt-user',        label: 'ChatGPT-User',        vendor: 'OpenAI',     category: 'assistant' },
    { id: 'oai-searchbot',       label: 'OAI-SearchBot',       vendor: 'OpenAI',     category: 'search'    },
    { id: 'claudebot',           label: 'ClaudeBot',           vendor: 'Anthropic',  category: 'training'  },
    { id: 'claude-user',         label: 'Claude-User',         vendor: 'Anthropic',  category: 'assistant' },
    { id: 'claude-searchbot',    label: 'Claude-SearchBot',    vendor: 'Anthropic',  category: 'search'    },
    { id: 'anthropic-ai',        label: 'anthropic-ai',        vendor: 'Anthropic',  category: 'training'  },
    { id: 'perplexitybot',       label: 'PerplexityBot',       vendor: 'Perplexity', category: 'search'    },
    { id: 'perplexity-user',     label: 'Perplexity-User',     vendor: 'Perplexity', category: 'assistant' },
    { id: 'google-extended',     label: 'Google-Extended',     vendor: 'Google',     category: 'search'    },
    { id: 'applebot-extended',   label: 'Applebot-Extended',   vendor: 'Apple',      category: 'training'  },
    { id: 'ccbot',               label: 'CCBot',               vendor: 'Common Crawl', category: 'training' },
    { id: 'bytespider',          label: 'Bytespider',          vendor: 'ByteDance',  category: 'training'  },
    { id: 'amazonbot',           label: 'Amazonbot',           vendor: 'Amazon',     category: 'assistant' },
    { id: 'meta-externalagent',  label: 'Meta-ExternalAgent',  vendor: 'Meta',       category: 'training'  },
    { id: 'cohere-ai',           label: 'cohere-ai',           vendor: 'Cohere',     category: 'training'  },
  ];

  // Major AI search/assistant bots whose root-block is a P0 issue
  // (these directly drive AI Overviews / answer engines).
  const CRITICAL_BOTS = new Set(['gptbot', 'claudebot', 'perplexitybot', 'google-extended', 'oai-searchbot']);

  // Schemas that LLMs actively cite / surface in answer panels.
  const LLM_FRIENDLY_SCHEMAS = ['Article', 'NewsArticle', 'BlogPosting', 'FAQPage', 'HowTo', 'Product', 'Organization', 'BreadcrumbList', 'Recipe', 'Course', 'JobPosting', 'LocalBusiness'];

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function lower(s) { return String(s || '').toLowerCase().trim(); }

  // ── robots.txt parser ──────────────────────────────────────
  // Splits the body into groups (consecutive User-agent lines share
  // one rule block). Strips comments. Lowercases UA tokens for match.
  function parseRobots(text) {
    const out = { groups: [], sitemaps: [] };
    if (!text) return out;
    const lines = text.split(/\r?\n/);
    let current = null;
    let collectingUAs = false;
    for (let raw of lines) {
      const hash = raw.indexOf('#');
      if (hash >= 0) raw = raw.slice(0, hash);
      const line = raw.trim();
      if (!line) {
        // Blank line ends a group.
        if (current) { out.groups.push(current); current = null; collectingUAs = false; }
        continue;
      }
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const directive = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();

      if (directive === 'user-agent') {
        // A User-agent line after a directive (not after UAs) starts a NEW group.
        if (current && !collectingUAs) { out.groups.push(current); current = null; }
        if (!current) current = { userAgents: [], allows: [], disallows: [], crawlDelay: null };
        if (value) current.userAgents.push(lower(value));
        collectingUAs = true;
      } else if (directive === 'disallow') {
        if (!current) current = { userAgents: [], allows: [], disallows: [], crawlDelay: null };
        current.disallows.push(value); // empty string = "no rule" / allow
        collectingUAs = false;
      } else if (directive === 'allow') {
        if (!current) current = { userAgents: [], allows: [], disallows: [], crawlDelay: null };
        current.allows.push(value);
        collectingUAs = false;
      } else if (directive === 'crawl-delay') {
        if (current) current.crawlDelay = parseInt(value, 10) || null;
        collectingUAs = false;
      } else if (directive === 'sitemap') {
        if (value) out.sitemaps.push(value);
        collectingUAs = false;
      }
    }
    if (current) out.groups.push(current);
    return out;
  }

  // Evaluate a single bot against parsed groups. Returns:
  //   'allow'              — no blocking rules apply
  //   'disallow-root'      — blocked at /
  //   'disallow-partial'   — blocked on some paths only
  //   'no-rule'            — no group covers this bot (= allow by default,
  //                          but separately surfaced so the user sees it)
  function evaluateBot(botId, parsed) {
    const lid = lower(botId);
    // Specific group first; longest-match (most-specific UA) wins if multiple.
    const specific = parsed.groups.find((g) => g.userAgents.some((ua) => ua === lid));
    const fallback = parsed.groups.find((g) => g.userAgents.some((ua) => ua === '*'));
    const group = specific || fallback;
    if (!group) return { status: 'no-rule', matched: null };
    const ds = group.disallows.filter((s) => s !== '');
    if (ds.length === 0) return { status: 'allow', matched: group.userAgents.join(', ') };
    // Allow rule that equals or contains "/" overrides root block per Google's grammar.
    const allowsRoot = group.allows.some((a) => a === '/' || a === '/*');
    if (ds.some((d) => d === '/' || d === '/*') && !allowsRoot) {
      return { status: 'disallow-root', matched: group.userAgents.join(', ') };
    }
    return { status: 'disallow-partial', matched: group.userAgents.join(', '), disallows: ds.slice(0, 5) };
  }

  // ── Manifest probes ────────────────────────────────────────
  const MANIFEST_PATHS = [
    { key: 'llmsTxt',     path: '/llms.txt',                       label: 'llms.txt' },
    { key: 'llmsFullTxt', path: '/llms-full.txt',                  label: 'llms-full.txt' },
    { key: 'aiTxt',       path: '/ai.txt',                         label: 'ai.txt' },
    { key: 'aiPlugin',    path: '/.well-known/ai-plugin.json',     label: 'ai-plugin.json' },
    { key: 'mcp',         path: '/.well-known/mcp.json',           label: 'mcp.json' },
    { key: 'securityTxt', path: '/.well-known/security.txt',       label: 'security.txt' },
  ];

  async function probeManifests(origin, probe) {
    const files = {};
    const results = await Promise.allSettled(
      MANIFEST_PATHS.map((m) => probe(origin + m.path).then((r) => ({ key: m.key, label: m.label, path: m.path, ...r })))
    );
    results.forEach((r, i) => {
      const meta = MANIFEST_PATHS[i];
      const v = r.status === 'fulfilled' ? r.value : null;
      files[meta.key] = v && v.ok && v.size > 0
        ? { found: true, status: v.status, size: v.size, label: meta.label, path: meta.path, preview: (v.text || '').slice(0, 240) }
        : { found: false, status: v?.status || 0, label: meta.label, path: meta.path };
    });
    return files;
  }

  // Try to extract any "endpoint"/"server"/"api"/"url" string out of an
  // ai-plugin or mcp manifest preview so we can surface where the agent
  // would actually call.
  function extractManifestUrls(file) {
    if (!file?.preview) return [];
    const urls = new Set();
    const re = /"(?:url|api_url|server_url|endpoint|server|base_url|baseUrl)"\s*:\s*"([^"]+)"/gi;
    let m;
    while ((m = re.exec(file.preview))) urls.add(m[1]);
    return Array.from(urls).slice(0, 5);
  }

  // ── Schema scoring ─────────────────────────────────────────
  function schemaHits(signals) {
    const all = signals?.schemaTypes || [];
    const seen = new Set(all.map((t) => String(t).trim()));
    const hits = LLM_FRIENDLY_SCHEMAS.filter((t) => seen.has(t));
    return { hits, all };
  }

  // ── Scoring ────────────────────────────────────────────────
  // Peer score, NOT blended into composite. See header comment for rationale.
  function scoreReadiness(parts) {
    const { bots, files, schema, sitemap } = parts;
    // Bot access — 35 pts. Penalize root-blocks heavily; partial-blocks lightly.
    const access = bots.reduce((sum, b) => {
      if (b.status === 'disallow-root') return sum + 0;
      if (b.status === 'disallow-partial') return sum + 0.7;
      return sum + 1;
    }, 0) / bots.length;
    const botAccess = Math.round(access * 35);

    // llms manifest — 20 pts (15 for llms.txt, +5 for llms-full.txt).
    let llmsManifest = 0;
    if (files.llmsTxt?.found) llmsManifest += 15;
    if (files.llmsFullTxt?.found) llmsManifest += 5;

    // Schema — 25 pts (full at 4+ types).
    const schemaPts = Math.min(25, schema.hits.length * 6 + (schema.hits.length >= 4 ? 1 : 0));

    // Agent well-knowns — 10 pts (ai-plugin / mcp / security.txt presence).
    let wellKnown = 0;
    if (files.aiPlugin?.found) wellKnown += 4;
    if (files.mcp?.found) wellKnown += 4;
    if (files.securityTxt?.found) wellKnown += 2;

    // Sitemap discoverability — 10 pts.
    const sitemapPts = sitemap ? 10 : 0;

    const total = botAccess + llmsManifest + schemaPts + wellKnown + sitemapPts;
    return { score: Math.round(total), breakdown: { botAccess, llmsManifest, schema: schemaPts, wellKnown, sitemap: sitemapPts } };
  }

  // ── Top-level orchestrator ─────────────────────────────────
  async function analyze({ robotsText, origin, probe, signals, sitemapFound }) {
    const parsed = parseRobots(robotsText || '');
    const bots = AI_BOTS.map((b) => {
      const ev = evaluateBot(b.id, parsed);
      return { ...b, status: ev.status, matchedGroup: ev.matched, disallows: ev.disallows };
    });
    const files = probe ? await probeManifests(origin, probe) : {};
    const schema = schemaHits(signals);
    const sitemap = !!sitemapFound || parsed.sitemaps.length > 0;

    const { score, breakdown } = scoreReadiness({ bots, files, schema, sitemap });

    return {
      score,
      breakdown,
      bots,
      files,
      schema,
      mcp: {
        plugin: files.aiPlugin?.found ? { ...files.aiPlugin, endpoints: extractManifestUrls(files.aiPlugin) } : null,
        mcp:    files.mcp?.found     ? { ...files.mcp,     endpoints: extractManifestUrls(files.mcp) }     : null,
      },
      robotsParsed: { groupCount: parsed.groups.length, sitemaps: parsed.sitemaps.slice(0, 10) },
    };
  }

  // ── Action items (matches analyzer.generateActions shape) ───
  function generateActions(ai) {
    if (!ai) return [];
    const out = [];
    const push = (priority, title, problem, fix, steps, effort, impact, quickwin) =>
      out.push({ priority, category: 'AI Readiness', title, problem, fix, steps, effort, impact, quickwin: !!quickwin });

    const blockedCritical = ai.bots.filter((b) => CRITICAL_BOTS.has(b.id) && b.status === 'disallow-root');
    if (blockedCritical.length >= 3) {
      push('P0', 'Major AI crawlers blocked',
        `${blockedCritical.length} major AI crawlers (${blockedCritical.map((b) => b.label).join(', ')}) are disallowed at root in robots.txt. Your content will not appear in AI answer engines.`,
        'Allow at least the search-class AI bots (Google-Extended, GPTBot, ClaudeBot, PerplexityBot) so your site is eligible for AI Overviews and citations.',
        ['Open robots.txt', 'Remove or scope the User-agent: <bot> Disallow: / rules', 'Verify with each vendor’s documentation', 'Re-validate via Google Search Console URL Inspection'],
        '30 min', 90, true);
    } else if (blockedCritical.length > 0) {
      push('P1', `${blockedCritical[0].label} blocked from indexing`,
        `${blockedCritical[0].label} is disallowed at root in robots.txt; your content will not surface via ${blockedCritical[0].vendor}’s AI features.`,
        `Allow ${blockedCritical[0].label} unless you specifically intend to opt out.`,
        ['Edit robots.txt', `Remove the Disallow: / under User-agent: ${blockedCritical[0].label}`, 'Confirm with the vendor’s public crawler docs'],
        '15 min', 70, true);
    }

    if (!ai.files.llmsTxt?.found) {
      push('P1', 'Add an llms.txt manifest',
        'No /llms.txt found. This emerging convention (Anthropic / Mintlify proposal) lets you publish a curated, plain-text summary of your site for LLM consumption — helping agents quote you accurately.',
        'Publish a short Markdown summary at /llms.txt with sections for your most important docs/pages. Optional /llms-full.txt for the full content corpus.',
        ['Draft a 1–2 page Markdown overview of the site’s key information', 'Save at the document root as /llms.txt', 'Reference important sub-pages with absolute URLs', 'See https://llmstxt.org for the proposal'],
        '30 min', 55, true);
    } else if (!ai.files.llmsFullTxt?.found) {
      push('P3', 'Consider adding llms-full.txt',
        'You ship /llms.txt but not /llms-full.txt. The full variant lets LLMs ingest your entire reference corpus in one fetch.',
        'Publish /llms-full.txt with the concatenated text of your top-level documentation.',
        ['Concatenate your key docs as plain Markdown', 'Save as /llms-full.txt at the document root'],
        '1 hr', 35);
    }

    if (!ai.files.aiPlugin?.found && !ai.files.mcp?.found) {
      push('P3', 'No agent-tooling manifest detected',
        'Neither /.well-known/ai-plugin.json (OpenAI plugin) nor /.well-known/mcp.json (Model Context Protocol) is published. Agentic tools cannot automatically discover any structured API surface your site exposes.',
        'If your site exposes a useful API, publish an MCP server manifest at /.well-known/mcp.json describing endpoints, auth, and capabilities. Optional and only relevant if you want agents to be able to call into your service.',
        ['Decide which endpoints to expose to agents', 'Author the MCP manifest', 'Serve at /.well-known/mcp.json with CORS open for agent clients'],
        '1–2 days', 30);
    }

    if (!ai.files.aiTxt?.found) {
      push('P3', 'Add ai.txt to declare AI content licensing',
        'No /ai.txt found. The Spawning ai.txt convention lets you publish your stance on AI training/inference use of your content.',
        'Publish a short /ai.txt declaring whether your content may be used for AI training, inference, or both.',
        ['Choose your policy (allow / disallow / partial)', 'Author /ai.txt per spawning.ai/ai-txt'],
        '20 min', 30, true);
    }

    if (ai.schema.hits.length === 0) {
      push('P2', 'Add LLM-citable structured data',
        'No LLM-friendly schema types detected (Article, FAQPage, HowTo, Product, Organization, ...). Without structured data, LLMs have less confidence quoting and attributing your content.',
        'Add JSON-LD schema appropriate to each page type — Article for posts, FAQPage for FAQs, Product for catalog pages, Organization at the site level.',
        ['Pick a schema for your most-trafficked page types', 'Generate JSON-LD blocks', 'Validate with Google’s Rich Results Test', 'Add to the page <head>'],
        '2–3 hrs', 65);
    } else if (ai.schema.hits.length < 3) {
      push('P3', `Expand schema coverage (currently ${ai.schema.hits.length} LLM-friendly types)`,
        `Detected: ${ai.schema.hits.join(', ')}. Adding more page-appropriate schemas (e.g., FAQPage, HowTo, BreadcrumbList) improves LLM grounding.`,
        'Add the missing schema types to relevant templates.',
        ['Audit which page types lack schema', 'Add JSON-LD with the appropriate type', 'Validate'],
        '1 hr', 45);
    }

    if (!ai.files.securityTxt?.found) {
      push('P3', 'Publish security.txt for responsible disclosure',
        'No /.well-known/security.txt found (RFC 9116). Researchers and automated agents have no clear contact for security reports.',
        'Publish a security.txt with at minimum a Contact: email or URL and an Expires: date.',
        ['Compose a short security.txt per RFC 9116', 'Place at /.well-known/security.txt', 'Generator: securitytxt.org'],
        '15 min', 35, true);
    }

    const trainingOpen = ai.bots.filter((b) => b.category === 'training' && (b.status === 'allow' || b.status === 'no-rule'));
    if (trainingOpen.length >= 4) {
      push('P3', 'Training-data scrapers wide open',
        `${trainingOpen.length} training-class crawlers (${trainingOpen.slice(0, 4).map((b) => b.label).join(', ')}${trainingOpen.length > 4 ? ', ...' : ''}) have no rules in robots.txt. If you want to opt out of LLM training, add Disallow: / for these.`,
        'Decide on your training-data policy; add User-agent rules in robots.txt for the bots you wish to exclude.',
        ['Document your training-data policy', 'For each excluded bot, add User-agent: <Bot> + Disallow: /', 'Verify with the vendor’s docs'],
        '20 min', 25);
    }

    return out;
  }

  // ── Render ─────────────────────────────────────────────────
  function statusGlyph(status) {
    if (status === 'allow') return { glyph: '✓', cls: 'pass' };
    if (status === 'no-rule') return { glyph: '◦', cls: 'info' };
    if (status === 'disallow-partial') return { glyph: '!', cls: 'warn' };
    return { glyph: '✗', cls: 'fail' };
  }
  function statusLabel(status) {
    return { 'allow': 'Allowed', 'no-rule': 'Allowed (no rule)', 'disallow-partial': 'Partial block', 'disallow-root': 'Blocked at root' }[status] || status;
  }

  function renderBots(bots) {
    const rows = bots.map((b) => {
      const { glyph, cls } = statusGlyph(b.status);
      const detail = b.disallows
        ? `${esc(b.vendor)} · ${esc(b.category)} · blocks <code>${b.disallows.map(esc).join('</code>, <code>')}</code>`
        : `${esc(b.vendor)} · ${esc(b.category)}`;
      return `<div class="audit-item ${cls}">
        <span class="audit-icon">${glyph}</span>
        <div class="audit-body">
          <div class="audit-title">${esc(b.label)}</div>
          <div class="audit-detail">${detail}</div>
        </div>
        <span class="audit-value">${esc(statusLabel(b.status))}</span>
      </div>`;
    }).join('');
    return `<div class="audit-grid">${rows}</div>`;
  }

  function renderFiles(files) {
    const rows = MANIFEST_PATHS.map((m) => {
      const f = files[m.key];
      if (!f) return '';
      const cls = f.found ? 'pass' : (m.key === 'llmsTxt' || m.key === 'securityTxt' ? 'warn' : 'info');
      const glyph = f.found ? '✓' : (cls === 'warn' ? '!' : '◦');
      return `<div class="audit-item ${cls}">
        <span class="audit-icon">${glyph}</span>
        <div class="audit-body">
          <div class="audit-title">${esc(m.label)}</div>
          <div class="audit-detail"><code>${esc(m.path)}</code></div>
        </div>
        <span class="audit-value">${f.found ? esc(f.size + ' B') : 'absent'}</span>
      </div>`;
    }).join('');
    return `<div class="audit-grid">${rows}</div>`;
  }

  function renderMcp(ai) {
    const items = [];
    if (ai.mcp.plugin) items.push({ label: 'OpenAI ai-plugin', path: ai.mcp.plugin.path, endpoints: ai.mcp.plugin.endpoints });
    if (ai.mcp.mcp)    items.push({ label: 'MCP server',       path: ai.mcp.mcp.path,    endpoints: ai.mcp.mcp.endpoints });
    if (!items.length) return `<p class="muted small">No agent-tooling manifests detected. Sites that want to expose tools to LLM agents can publish /.well-known/ai-plugin.json or /.well-known/mcp.json.</p>`;
    return `<ul class="ai-mcp-list">${items.map((it) =>
      `<li><strong>${esc(it.label)}</strong> <span class="muted">at ${esc(it.path)}</span>${
        it.endpoints && it.endpoints.length ? `<ul class="ai-mcp-endpoints">${it.endpoints.map((e) => `<li><code>${esc(e)}</code></li>`).join('')}</ul>` : ''
      }</li>`).join('')}</ul>`;
  }

  function renderSchema(schema) {
    if (!schema.hits.length) {
      const all = schema.all.length ? `<span class="muted small">Detected non-LLM schemas: ${schema.all.slice(0, 5).map(esc).join(', ')}${schema.all.length > 5 ? ', …' : ''}</span>` : '';
      return `<p class="muted small">No LLM-friendly schema types detected. Consider adding Article / FAQPage / HowTo / Product / Organization JSON-LD.</p>${all}`;
    }
    return `<div class="ai-schema-chips">${schema.hits.map((t) => `<span class="ai-schema-chip">${esc(t)}</span>`).join('')}</div>`;
  }

  function render(ai, root) {
    if (!root) return;
    if (!ai) { root.innerHTML = `<p class="muted small">Run an audit to populate AI crawler readiness.</p>`; return; }
    const breakdownTooltip = `Bot access ${ai.breakdown.botAccess}/35 · llms.txt ${ai.breakdown.llmsManifest}/20 · schema ${ai.breakdown.schema}/25 · well-knowns ${ai.breakdown.wellKnown}/10 · sitemap ${ai.breakdown.sitemap}/10`;
    const badge = document.getElementById('ai-readiness-score');
    if (badge) {
      badge.textContent = `${ai.score} / 100`;
      badge.title = breakdownTooltip;
      badge.className = 'badge ' + (ai.score >= 80 ? 'good' : ai.score >= 50 ? 'warn' : 'bad');
    }
    root.innerHTML = `
      <div class="ai-section">
        <h4>AI crawler access · robots.txt rules</h4>
        ${renderBots(ai.bots)}
      </div>
      <div class="ai-section">
        <h4>Agent-discovery manifests</h4>
        ${renderFiles(ai.files)}
      </div>
      <div class="ai-section">
        <h4>MCP / agent-tooling endpoints</h4>
        ${renderMcp(ai)}
      </div>
      <div class="ai-section">
        <h4>LLM-friendly structured data</h4>
        ${renderSchema(ai.schema)}
      </div>
      <p class="muted small ai-disclaimer">/llms.txt and /.well-known/mcp.json are emerging conventions, not yet standardized. AI bot User-Agent tokens may evolve — verify against each vendor’s public crawler docs.</p>`;
  }

  SS.aiReadiness = { analyze, render, generateActions, parseRobots, evaluateBot, AI_BOTS };
})(window);
