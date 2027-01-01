/* ===========================================================
 * SERPSCOPE — AI search readiness.
 *
 * Two things decide whether AI search can use a page: its crawler
 * may read the page, and the text is there without running scripts.
 * The score covers those two and isn't part of the SEO score.
 *
 * Crawlers that collect training data are listed separately. Letting
 * them in is the owner's choice and doesn't affect search.
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  const CRAWLERS = [
    { job: 'search', name: 'Googlebot', owner: 'Google', use: 'Google Search, AI Overviews and AI Mode' },
    { job: 'search', name: 'Bingbot', owner: 'Microsoft', use: 'Bing and Copilot' },
    { job: 'search', name: 'OAI-SearchBot', owner: 'OpenAI', use: 'ChatGPT search' },
    { job: 'search', name: 'ChatGPT-User', owner: 'OpenAI', use: 'pages ChatGPT opens for someone' },
    { job: 'search', name: 'PerplexityBot', owner: 'Perplexity', use: 'Perplexity answers' },
    { job: 'search', name: 'Claude-SearchBot', owner: 'Anthropic', use: 'Claude’s web search' },
    { job: 'search', name: 'Claude-User', owner: 'Anthropic', use: 'pages Claude opens for someone' },
    { job: 'search', name: 'Applebot', owner: 'Apple', use: 'Siri, Spotlight and Safari' },
    { job: 'training', name: 'GPTBot', owner: 'OpenAI' },
    { job: 'training', name: 'ClaudeBot', owner: 'Anthropic' },
    { job: 'training', name: 'Google-Extended', owner: 'Google', use: 'Gemini, not Google Search' },
    { job: 'training', name: 'Applebot-Extended', owner: 'Apple' },
    { job: 'training', name: 'Meta-ExternalAgent', owner: 'Meta' },
    { job: 'training', name: 'Amazonbot', owner: 'Amazon' },
    { job: 'training', name: 'Bytespider', owner: 'ByteDance' },
    { job: 'training', name: 'CCBot', owner: 'Common Crawl' },
  ];

  async function analyze({ url, robots, signals, probe }) {
    const known = robots.state !== 'unknown' && robots.state !== 'error';
    const crawlers = CRAWLERS.map((c) => ({ ...c, ...(robots.rules ? SS.robots.check(robots.rules, c.name, url) : { allowed: true, rule: null }) }));
    const search = crawlers.filter((c) => c.job === 'search');
    const readable = !signals.needsJs;
    // An optional file, so it's shown but never scored. Sites that answer every
    // address with a web page don't count as having one.
    const file = await probe(new URL('/llms.txt', url).href).catch(() => ({ ok: false }));
    const llmsTxt = !!file.ok && !/^\s*</.test(file.text) && /^#\s+\S/m.test(file.text);
    const score = known ? Math.round(search.filter((c) => c.allowed).length / search.length * 60) + (readable ? 40 : 0) : null;
    return { version: 2, score, known, crawlers, readable, llmsTxt };
  }

  function todos(ai) {
    if (!ai?.known || ai.version !== 2) return [];
    // If the same rule keeps Googlebot out, there's already a to-do about it.
    const { rule } = ai.crawlers.find((c) => c.name === 'Googlebot');
    const blocked = ai.crawlers.filter((c) => c.job === 'search' && !c.allowed && c.rule !== rule);
    if (!blocked.length) return [];
    const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]);
    return [{
      priority: 'P1', category: 'AI Readiness', impact: 65, effort: '15 min', quickwin: true,
      title: 'Let AI search read this page',
      problem: `robots.txt keeps ${list(blocked.map((c) => c.name))} away (${[...new Set(blocked.map((c) => c.rule))].join(', ')}), so this page can’t appear in ${list([...new Set(blocked.map((c) => c.use))])}.`,
      fix: `Allow ${blocked.length > 1 ? 'them' : 'it'} in robots.txt, unless the block is on purpose. You can still keep training crawlers out.`,
      steps: [`Add a “User-agent:” group for ${blocked.length > 1 ? 'each one' : 'it'} with “Allow: /”`, 'Keep separate groups for the training crawlers you want to block', 'Run this audit again to confirm'],
    }];
  }

  // ── Report panel ───────────────────────────────────────────
  const section = (title, note, items) => `<div class="ai-section"><h4>${title}</h4>${note ? `<p class="muted small">${note}</p>` : ''}<div class="audit-grid">${items.map(SS.renderer.auditItemHtml).join('')}</div></div>`;

  function render(ai, root) {
    if (!root) return;
    const badge = document.getElementById('ai-readiness-score');
    const current = ai?.version === 2;
    if (badge) {
      const score = current ? ai.score : null;
      badge.textContent = score == null ? 'Not measured' : `${score} / 100`;
      badge.className = 'badge ' + (score == null ? 'subtle' : score >= 80 ? 'good' : score >= 50 ? 'warn' : 'bad');
    }
    if (!current) {
      root.innerHTML = `<p class="muted small">${ai ? 'This saved audit used older AI checks. Run a new audit to see the current ones.' : 'Not measured in this audit.'}</p>`;
      return;
    }
    const crawlers = (job, judge) => ai.crawlers.filter((c) => c.job === job).map((c) => ({
      status: ai.known && judge ? (c.allowed ? 'pass' : 'fail') : 'info',
      title: c.name,
      detail: [c.owner, c.use, !c.allowed && c.rule].filter(Boolean).join(' · '),
      value: !ai.known ? 'not checked' : c.allowed ? 'allowed' : 'blocked',
    }));
    root.innerHTML = (ai.known ? '' : '<p class="muted small">robots.txt couldn’t be read, so we can’t say which crawlers may visit.</p>')
      + section('Crawlers that put pages in AI answers', 'Each needs access before its service can show and link to this page.', crawlers('search', true))
      + section('The page itself', '', [
        { status: ai.readable ? 'pass' : 'fail', title: 'Readable without JavaScript', value: ai.readable ? 'yes' : 'no',
          detail: ai.readable ? 'The text is in the HTML, so AI crawlers can read it.' : 'Scripts add the text, and most AI crawlers don’t run scripts.' },
        { status: 'info', title: 'llms.txt', detail: 'An optional summary for AI tools. Google Search doesn’t use it.', value: ai.llmsTxt ? 'found' : 'none' },
      ])
      + section('Crawlers that collect training data', 'Your choice. Blocking these doesn’t affect search, and it isn’t scored.', crawlers('training', false));
  }

  SS.aiReadiness = { analyze, todos, render };
})(window);
