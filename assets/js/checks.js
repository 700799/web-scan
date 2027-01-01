/* ===========================================================
 * SERPSCOPE — Every check, in one place.
 *
 * A check says what it found, how much it counts and what to do
 * about it. The score, the report and the to-do list are all made
 * from the same checks, so they can't contradict each other.
 *
 *   pass   full marks
 *   warn   half marks
 *   fail   no marks
 *   info   shown but not scored: it's neither good nor bad, or it
 *          couldn't be measured
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  // Raise this when scores stop being comparable with the ones before.
  const SCORING_VERSION = 2;
  const WEIGHTS = { onpage: 0.30, technical: 0.30, content: 0.25, offpage: 0.15 };
  const LABELS = { onpage: 'On-Page', technical: 'Technical', content: 'Content', offpage: 'Off-Page', a11y: 'Accessibility', wordpress: 'WordPress' };
  const MARKS = { pass: 1, warn: 0.5, fail: 0 };
  // A page Google can't index can't do well, however good the rest is.
  const NOT_INDEXABLE_CAP = 49;

  const count = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  const sample = (items, max = 3) => items.slice(0, max).join(', ') + (items.length > max ? ` and ${items.length - max} more` : '');
  const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] || '');

  // Chinese, Japanese and Korean characters take up about twice the room.
  const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60\uffe0-\uffe6]/;
  const width = (text) => [...text].reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0);
  const characters = (text) => count([...text].length, 'character');

  // `problem` is the check's own finding unless a to-do words it differently.
  const todo = (priority, impact, effort, title, fix, steps, extra) => ({ priority, impact, effort, title, fix, steps, ...extra });
  const QUICK = { quickwin: true };

  function onPage(a, s, add) {
    const VAGUE = /^(home|home ?page|welcome|untitled( document)?|index|new page|my (web)?site|my wordpress blog)$/i;
    if (!s.title) {
      add(20, 'fail', 'Title', 'The page has no <title>, so Google makes one up from text it finds.', { value: 'missing',
        todo: todo('P0', 95, '15 min', 'Write a page title', 'Add a title of up to about 60 characters that says what the page offers.',
          ['Put <title>…</title> in the page’s <head>', 'Lead with the words people would search for', 'Give every page its own title'], QUICK) });
    } else if (VAGUE.test(s.title)) {
      add(20, 'warn', 'Title', `“${s.title}” doesn’t say what the page is about.`, { value: characters(s.title),
        todo: todo('P1', 85, '15 min', 'Say what the page offers in its title', 'Name the product, service or topic, and the place if that matters.',
          ['Lead with the words people would search for', 'Add your name at the end, as in “Driving Lessons in San Ramon | Brand”'], QUICK) });
    } else if (width(s.title) > 65) {
      add(20, 'warn', 'Title', `“${s.title}” is ${characters(s.title)} long. Google usually shows about 60, so the end gets cut off.`, { value: characters(s.title),
        todo: todo('P3', 50, '15 min', 'Shorten the title', 'Cut it to about 60 characters, with the important words first.', ['Drop repeated words and filler', 'Keep your name at the end'], QUICK) });
    } else if (width(s.title) < 15) {
      add(20, 'warn', 'Title', `“${s.title}” is only ${characters(s.title)} long, so there’s room to say more.`, { value: characters(s.title),
        todo: todo('P3', 50, '15 min', 'Say more in the title', 'Use up to about 60 characters to say what the page offers and where.', ['Add what makes the page worth a click', 'Add the place if you serve one'], QUICK) });
    } else {
      add(20, 'pass', 'Title', `“${s.title}”`, { value: characters(s.title) });
    }

    const desc = `“${s.metaDesc}”`;
    if (!s.metaDesc) {
      add(10, 'fail', 'Meta description', 'There isn’t one, so Google picks a snippet from the page’s text.', { value: 'missing',
        todo: todo('P2', 65, '20 min', 'Write a meta description', 'Add one or two sentences, up to about 155 characters, that give someone a reason to click.',
          ['Add <meta name="description" content="…"> to the <head>', 'Say what the page offers and for whom', 'Write a different one for each page'], QUICK) });
    } else if (width(s.metaDesc) > 165 || width(s.metaDesc) < 50) {
      const long = width(s.metaDesc) > 165;
      add(10, 'warn', 'Meta description', `${desc} is ${characters(s.metaDesc)} long. ${long ? 'Google usually shows about 155, so the end gets cut off.' : 'There’s room for about 155.'}`, { value: characters(s.metaDesc),
        todo: todo('P3', 40, '15 min', `${long ? 'Shorten' : 'Say more in'} the meta description`, 'Aim for one or two sentences, up to about 155 characters.', [long ? 'Put the most useful part first' : 'Add what makes the page worth a click'], QUICK) });
    } else {
      add(10, 'pass', 'Meta description', desc, { value: characters(s.metaDesc) });
    }

    const h1 = s.headings.h1;
    if (h1.length) add(10, 'pass', 'Main heading (H1)', `“${h1[0]}”${h1.length > 1 ? ` and ${h1.length - 1} more. Google is fine with several, as long as the main one is clear.` : ''}`, { value: h1.length });
    else if (s.needsJs) add(10, 'info', 'Main heading (H1)', 'Not in the HTML. It may appear once scripts have run.');
    else {
      add(10, 'fail', 'Main heading (H1)', 'The page has no H1 heading.', { value: 'missing',
        todo: todo('P1', 75, '15 min', 'Add a main heading', 'Put the page’s visible headline in an <h1> that says what the page is about.', ['Find the headline visitors see first', 'Change its tag to <h1>', 'Style it with CSS'], QUICK) });
    }

    const img = s.images;
    if (!img.total) add(10, 'info', 'Image descriptions', s.needsJs ? 'No images in the HTML.' : 'There are no images.');
    else if (!img.missingAlt) add(10, 'pass', 'Image descriptions', `All ${count(img.total, 'image')} have alt text or are marked as decorative.`, { value: img.total });
    else {
      add(10, img.missingAlt / img.total <= 0.2 ? 'warn' : 'fail', 'Image descriptions', `${img.missingAlt} of ${count(img.total, 'image')} ${img.missingAlt > 1 ? 'have' : 'has'} no description (alt text)${img.missingAltExamples.length ? `: ${sample(img.missingAltExamples)}` : ''}.`, { value: `${img.missingAlt} missing`,
        todo: todo('P2', 55, '1–2 hrs', 'Describe your images', 'Give each image that carries information a short alt text. Give pure decoration alt="".',
          ['Write what the image shows in a few words', 'Include the product or place name where it’s natural', 'Use alt="" for backgrounds and ornaments']) });
    }

    const { canonical, checks } = a.index;
    const aboutCanonical = checks.find((c) => c.title === 'Canonical').detail;
    const broken = { conflict: ['Keep a single canonical tag', 'Remove the extras so only this page’s own address is left.'],
      'in-body': ['Move the canonical tag into the <head>', 'Put it in the <head>. A stray <div> or <img> up there can also end the head early.'],
      invalid: ['Fix the canonical tag', 'Use the page’s full address, starting with https://.'] }[canonical.state];
    if (broken) add(8, 'warn', 'Canonical', aboutCanonical, { value: 'broken', todo: todo('P2', 60, '30 min', broken[0], broken[1], ['Check which plugin or template adds the tag', 'View the page’s source to confirm the fix'], QUICK) });
    else if (canonical.state === 'none') {
      add(8, 'warn', 'Canonical', aboutCanonical, { value: 'missing',
        todo: todo('P3', 45, '30 min', 'Add a canonical tag', 'Add <link rel="canonical" href="…"> with the page’s own full address, so copies with tracking codes or www all count as one page.', ['Pick one form of the address (https, with or without www)', 'Add the tag to every page’s <head>'], QUICK) });
    } else add(8, { self: 'pass', 'without-parameters': 'pass', 'home-elsewhere': 'info' }[canonical.state] || 'fail', 'Canonical', aboutCanonical, { value: canonical.state === 'self' ? 'this page' : '' });

    const preview = ['og:title', 'og:description', 'og:image'].filter((k) => !s.og[k]);
    if (!preview.length) add(4, 'pass', 'Link previews', 'The title, description and image for shared links are all set.');
    else {
      add(4, 'warn', 'Link previews', `${list(preview)} ${preview.length > 1 ? 'are' : 'is'} missing, so links shared in chats and on social media may look bare.`, { value: `${3 - preview.length} of 3`,
        todo: todo('P3', 35, '30 min', 'Complete the link preview tags', `Add ${list(preview)} to the <head>.`, ['Use an image of about 1200 × 630 pixels', 'Paste the link into a chat to see the result'], QUICK) });
    }

    const internal = s.links.internal;
    if (internal >= 3) add(8, 'pass', 'Links to your own pages', `${count(internal, 'link')} to other pages on this site.`, { value: internal });
    else if (s.needsJs) add(8, 'info', 'Links to your own pages', 'Not in the HTML. They may appear once scripts have run.');
    else {
      add(8, internal ? 'warn' : 'fail', 'Links to your own pages', `The page has ${internal ? `only ${count(internal, 'link')}` : 'no links'} to other pages on this site, so they’re harder to find from here.`, { value: internal,
        todo: todo('P2', 60, '1 hr', 'Link to more of your own pages', 'Link to the pages a visitor would want next, using words that describe them. Skip this if it’s your only page.', ['Add your main pages to the menu', 'Link to related pages from the text']) });
    }

    const vague = s.structure.genericAnchors;
    if (vague <= 2) add(4, 'pass', 'Link text', 'Links say where they lead.');
    else {
      add(4, 'warn', 'Link text', `${vague} links only say things like “read more” or “click here”.`, { value: vague,
        todo: todo('P3', 35, '1 hr', 'Say where your links lead', 'Name the page in the link, as in “Read more about parking practice”.', ['Search the page for “read more” and “click here”', 'Reword each link to name its page']) });
    }

    const sd = s.schema;
    if (sd.errors.length) {
      const [e] = sd.errors;
      add(8, 'fail', 'Structured data', `${count(sd.errors.length, 'block')} can’t be read, so Google ignores ${sd.errors.length > 1 ? 'them' : 'it'}. ${e.message}${e.near ? `, near: ${e.near}` : ''}`, { value: 'broken',
        todo: todo('P1', 70, '30 min', 'Fix the broken structured data', 'Correct the JSON where the error points, often a missing comma, quote or bracket.', ['Open the page’s source and find the block', 'Fix the JSON', 'Confirm with Google’s Rich Results Test: search.google.com/test/rich-results'], QUICK) });
    } else if (sd.incomplete.length) {
      const gaps = sd.incomplete.map((i) => `${i.type}${i.name ? ` “${i.name}”` : ''} has no ${list(i.missing)}`);
      add(8, 'warn', 'Structured data', `${sample(gaps)}. Google needs ${gaps.length > 1 || sd.incomplete[0].missing.length > 1 ? 'those' : 'that'} for a rich result.`, { value: 'incomplete',
        todo: todo('P2', 55, '1 hr', 'Complete the structured data', 'Fill in the missing properties, using facts that are also visible on the page.', ['Add the properties to the JSON-LD', 'Confirm with Google’s Rich Results Test: search.google.com/test/rich-results']) });
    } else if (sd.types.length) add(8, 'pass', 'Structured data', sample(sd.types, 6), { value: count(sd.types.length, 'type') });
    else {
      add(8, 'warn', 'Structured data', 'There’s none. It can add extras to a search result, such as prices, star ratings or opening hours.', { value: 'none',
        todo: todo('P3', 45, '2 hrs', 'Add structured data', 'Describe the page with the type that fits it, such as LocalBusiness, Product or Article.', ['Pick one type that matches the page', 'Add it as JSON-LD', 'Confirm with Google’s Rich Results Test: search.google.com/test/rich-results']) });
    }

    add(2, s.hasFavicon ? 'pass' : 'info', 'Site icon', s.hasFavicon ? 'The page links to an icon.' : 'No icon is linked. Browsers then look for /favicon.ico.');
    add(0, 'info', 'X (Twitter) card', s.twitter['twitter:card'] ? `Set to “${s.twitter['twitter:card']}”.` : 'Not set. X then uses the link preview tags above.');
    add(0, 'info', 'Languages', s.hreflang.length ? `hreflang tags for ${sample(s.hreflang, 8)}.` : 'No hreflang tags. They’re only needed when a page has translations.');
  }

  function technical(a, s, add) {
    if (s.isHttps) add(15, 'pass', 'HTTPS', 'The page loads over a secure connection.');
    else {
      add(15, 'fail', 'HTTPS', 'The address starts with http://, and browsers label such pages “Not secure”.', {
        todo: todo('P0', 90, '2–4 hrs', 'Move the site to HTTPS', 'Get a certificate (most hosts include a free one) and send every http:// address to https://. If that already happens, audit the https:// address instead.',
          ['Turn on HTTPS at your host', 'Redirect http:// to https:// with a 301', 'Update links and the sitemap']) });
    }

    const { verdict, checks, canonical } = a.index;
    const blocks = checks.filter((c) => c.fix);
    const doubts = checks.filter((c) => c.doubt);
    if (verdict === 'no') {
      add(20, 'fail', 'Google can index this page', blocks.map((c) => c.detail).join(' '), { value: 'no',
        todo: todo('P0', 100, '15 min', 'Let Google index this page', `${blocks.map((c) => c.fix).join(' ')} If you’re keeping it out of Google on purpose, leave it as it is.`,
          ['Make the change above', 'Run this audit again to confirm', 'Ask Google to recrawl the page with URL Inspection in Search Console'], QUICK) });
    } else if (verdict === 'yes') add(20, 'pass', 'Google can index this page', 'Nothing keeps it out.', { value: 'yes' });
    else {
      add(20, doubts.some((c) => c.status === 'warn') ? 'warn' : 'info', 'Google can index this page', doubts.map((c) => c.detail).join(' '), { value: 'probably',
        todo: canonical.state === 'home-elsewhere' ? todo('P2', 60, '15 min', 'Check the homepage’s main address', 'If visitors aren’t sent there automatically, point the canonical tag at the homepage instead.', ['Open the homepage in a private window', 'See whether the address changes'], QUICK) : null });
    }

    const { robots, sitemap } = a.site;
    if (robots.state === 'found') add(4, 'pass', 'robots.txt', 'Found and readable.');
    else if (robots.state === 'missing') add(4, 'info', 'robots.txt', 'There isn’t one, so crawlers may read everything. That’s fine.');
    else if (robots.state === 'invalid') {
      add(4, 'warn', 'robots.txt', '/robots.txt answers with something other than crawler rules, so crawlers ignore it.', {
        todo: todo('P3', 35, '20 min', 'Replace /robots.txt with a real one', 'Serve a plain text file with your rules, or answer 404 if you don’t need any.', ['Create robots.txt with “User-agent: *” and “Disallow:”', 'Add a Sitemap: line'], QUICK) });
    } else if (robots.state === 'error') {
      add(4, 'fail', 'robots.txt', `/robots.txt answers with an error (${robots.status}). Google can stop crawling a site while that lasts.`, {
        todo: todo('P1', 85, '30 min', 'Fix the robots.txt error', 'Make /robots.txt answer normally. A 404 is fine if you don’t need the file.', ['Open /robots.txt in your browser', 'Check the server’s error log', 'Recheck it in Search Console under Settings › robots.txt'], QUICK) });
    } else add(4, 'info', 'robots.txt', 'Couldn’t be read.', { value: 'not checked' });

    if (sitemap.state === 'found') add(6, 'pass', 'Sitemap', `Found at ${sitemap.url}`);
    else if (sitemap.state === 'broken') {
      add(6, 'fail', 'Sitemap', `robots.txt points to ${sitemap.url}, but there’s no sitemap there${sitemap.status && sitemap.status !== 200 ? ` (it answers ${sitemap.status})` : ''}.`, {
        todo: todo('P2', 55, '30 min', 'Fix the sitemap address', 'Correct the Sitemap: line in robots.txt, or put the sitemap back.', ['Find your sitemap’s real address', 'Update robots.txt', 'Submit it in Search Console under Sitemaps'], QUICK) });
    } else if (sitemap.state === 'missing') {
      const wp = s.wordpress.isWordPress;
      add(6, 'warn', 'Sitemap', 'robots.txt doesn’t name one, and there’s none at the usual addresses.', {
        todo: todo('P3', 45, '1 hr', 'Publish a sitemap', wp ? 'WordPress makes one at /wp-sitemap.xml unless a plugin or setting turns it off.' : 'Publish sitemap.xml with your pages’ addresses. Most site builders and SEO plugins can make it for you.',
          [wp ? 'Check Settings › Reading isn’t set to discourage search engines' : 'Generate the sitemap', 'Add a Sitemap: line to robots.txt', 'Submit it in Search Console under Sitemaps']) });
    } else add(6, 'info', 'Sitemap', 'Couldn’t be checked.', { value: 'not checked' });

    const perf = a.perf?.performance;
    const timed = perf != null;
    if (timed) {
      add(25, perf >= 90 ? 'pass' : perf >= 50 ? 'warn' : 'fail', 'Speed', `Google’s mobile test gives it ${perf} out of 100. The main content took ${a.perf.lcp || '?'} to appear, and the layout-shift score was ${a.perf.cls || '?'}.`, { key: 'speed', marks: perf / 100, value: perf,
        todo: perf >= 90 ? null : todo(perf < 50 ? 'P1' : 'P2', perf < 50 ? 80 : 60, '1–3 days', 'Make the page faster', 'Start with the biggest items under “Performance blockers” below.', ['Compress and resize large images', 'Load scripts the first screen doesn’t need later', 'Run the audit again to compare']) });
    } else add(25, 'info', 'Speed', a.speedNote || 'Not measured in this audit.', { key: 'speed', value: 'not measured' });

    if (/width\s*=\s*device-width/i.test(s.viewport)) add(12, 'pass', 'Fits phone screens', 'The page sets a mobile viewport.');
    else {
      add(12, 'fail', 'Fits phone screens', s.viewport ? `The viewport tag says “${s.viewport}” instead of following the screen’s width.` : 'There’s no viewport tag, so phones show a shrunken desktop page.', {
        todo: todo('P1', 85, '10 min', 'Make the page fit phone screens', 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the <head>.', ['Add the tag to your template', 'Open the page on a phone', 'Fix anything wider than the screen'], QUICK) });
    }

    const { blocked, upgraded } = s.mixed;
    if (!s.isHttps) add(8, 'info', 'Insecure files', 'Only matters on HTTPS pages.');
    else if (!blocked.length && !upgraded.length) add(8, 'pass', 'Insecure files', 'Everything the page loads comes over HTTPS.');
    else {
      const all = [...blocked, ...upgraded];
      add(8, blocked.length ? 'fail' : 'warn', 'Insecure files', blocked.length ? `Browsers block ${count(blocked.length, 'file')} that the page asks for without HTTPS: ${sample(blocked)}` : `${count(upgraded.length, 'image or media file', 'image or media files')} without HTTPS: ${sample(upgraded)}. Browsers try HTTPS instead, and leave the file out if that fails.`, { value: all.length,
        todo: todo(blocked.length ? 'P1' : 'P3', blocked.length ? 80 : 40, '1 hr', blocked.length ? 'Load blocked files over HTTPS' : 'Load images over HTTPS', 'Change http:// to https:// in the page’s code.', ['Search your templates and content for http://', 'Check that each file opens over https://'], QUICK) });
    }

    const kb = Math.round(s.htmlSize / 1024);
    if (kb <= 1024) add(4, 'pass', 'HTML size', 'Well within the 2 MB Google reads per page.', { value: `${kb} KB` });
    else {
      add(4, kb > 2048 ? 'fail' : 'warn', 'HTML size', kb > 2048 ? 'Google reads the first 2 MB of a page and ignores the rest.' : 'That’s heavy, and Google stops reading at 2 MB.', { value: `${(kb / 1024).toFixed(1)} MB`,
        todo: todo(kb > 2048 ? 'P1' : 'P3', kb > 2048 ? 80 : 40, '2–4 hrs', 'Shrink the HTML', 'Move large scripts, styles and embedded images out of the page into their own files.', ['Look for long inline <script>, <style> and data: images', 'Move them to separate files'], { problem: `The HTML alone is ${(kb / 1024).toFixed(1)} MB. Google reads the first 2 MB of a page and ignores the rest.` }) });
    }

    // Only stand-ins: once the speed test has run, it has judged these for real.
    const guess = (status) => (timed ? 'info' : status);
    const blocking = s.hints.renderBlockingJs;
    add(4, guess(blocking > 3 ? 'warn' : 'pass'), 'Scripts that hold up the page', blocking ? `${count(blocking, 'script')} in the <head> must load before anything shows.` : 'None.', { value: blocking,
      todo: timed || blocking <= 3 ? null : todo('P2', 55, '2 hrs', 'Let the page show before its scripts load', 'Add defer to scripts in the <head> that the first screen doesn’t need.', ['Add defer to each <script src>', 'Check that menus, forms and sliders still work']) });
    const unsized = img(s).total - img(s).dimensioned;
    if (img(s).total) {
      add(4, guess(unsized / img(s).total > 0.2 ? 'warn' : 'pass'), 'Images that reserve their space', unsized ? `${unsized} of ${count(img(s).total, 'image')} have no width and height, so the page can jump as they load.` : 'All of them have a width and height.', { value: unsized || 'all',
        todo: timed || unsized / img(s).total <= 0.2 ? null : todo('P3', 45, '1–2 hrs', 'Set image sizes', 'Add width and height to each <img>. CSS can still scale them.', ['Add the image’s real width and height', 'Keep “height: auto” in your CSS']) });
      add(0, 'info', 'Image formats', `${img(s).modern} of ${img(s).total} are WebP or AVIF, and ${img(s).lazy} load only when needed.`);
    }
  }
  const img = (s) => s.images;

  function content(a, s, add) {
    if (s.needsJs) {
      add(20, 'fail', 'Readable without JavaScript', `The HTML holds ${s.wordCount ? `only ${count(s.wordCount, 'word')}` : 'no text'}, and scripts add the rest. Google runs them, but later and not always. Most AI crawlers don’t.`, { value: 'no',
        todo: todo('P1', 85, '1–3 days', 'Put the page’s text in the HTML', 'Turn on server-side rendering or static export, so the page arrives with its text in place.', ['Look up “server-side rendering” or “static export” in your framework’s docs', 'View the page’s source and check that the text is there']) });
      add(30, 'info', 'Amount of text', 'Can’t be judged, because scripts add the text.', { value: 'not measured' });
      return;
    }
    add(20, 'pass', 'Readable without JavaScript', 'The text is in the HTML, where every crawler can read it.');

    const words = s.wordCount;
    if (words >= 300) add(30, 'pass', 'Amount of text', 'Menus and footers aren’t counted.', { value: count(words, 'word') });
    else {
      add(30, words >= 100 ? 'warn' : 'fail', 'Amount of text', `The page has ${count(words, 'word')} of its own. Google has no minimum, but pages this short seldom answer a search well.`, { value: count(words, 'word'),
        todo: todo('P2', words >= 100 ? 55 : 65, '2–4 hrs', 'Say more on this page', 'Answer what a visitor would ask: what you offer, for whom, where, at what price and how to start.', ['List the questions customers ask you', 'Answer each one in a short section', 'Add real photos, prices or examples']) });
    }

    const subs = s.headings.h2.length + s.headings.h3.length;
    if (words < 300) add(15, 'info', 'Subheadings', `${count(subs, 'subheading')}. A page this short doesn’t need many.`, { value: subs });
    else if (subs >= words / 600) add(15, 'pass', 'Subheadings', `${count(subs, 'subheading')} break up the text.`, { value: subs });
    else {
      add(15, subs ? 'warn' : 'fail', 'Subheadings', `${count(words, 'word')} with ${subs ? `only ${count(subs, 'subheading')}` : 'no subheadings'} is hard to scan.`, { value: subs,
        todo: todo('P2', 50, '1 hr', 'Break up the text with subheadings', 'Add an <h2> above each topic that says what the section covers.', ['Mark where the topic changes', 'Write a short, specific heading for each part']) });
    }

    const f = s.flesch;
    if (f == null) add(10, 'info', 'Ease of reading', 'Only scored for pages with enough English text.', { value: 'not measured' });
    else if (f >= 45) add(10, 'pass', 'Ease of reading', `${f >= 60 ? 'Plain English' : 'Fairly easy'} (Flesch score ${Math.round(f)}).`, { value: Math.round(f) });
    else {
      add(10, f >= 25 ? 'warn' : 'fail', 'Ease of reading', `${f >= 25 ? 'Hard going' : 'Very hard going'} for most readers (Flesch score ${Math.round(f)}, where 60 is plain English).`, { value: Math.round(f),
        todo: todo('P3', 35, '2 hrs', 'Make the text easier to read', 'Use shorter sentences and everyday words.', ['Split sentences of more than about 25 words', 'Swap jargon for words your customers use']) });
    }

    // Who wrote it and when matters for articles, and not for a homepage.
    const { isArticle, author, date } = s.byline;
    if (isArticle) {
      add(8, author ? 'pass' : 'warn', 'Author', author ? `Named as ${author}.` : 'The article doesn’t name its author in a way search engines can read.', {
        todo: author ? null : todo('P3', 40, '1 hr', 'Name the author', 'Show the author’s name on the article, and add it to the Article structured data.', ['Add a byline that links to a short bio', 'Add “author” to the JSON-LD']) });
      add(8, date ? 'pass' : 'warn', 'Date', date ? `Last dated ${date}.` : 'The article has no publish or update date that search engines can read.', {
        todo: date ? null : todo('P3', 40, '1 hr', 'Date the article', 'Show the date it was published or last updated, and add it to the Article structured data.', ['Show the date near the title', 'Add “datePublished” and “dateModified” to the JSON-LD'], QUICK) });
    }

    add(0, 'info', 'Pictures and video', `${count(img(s).total, 'image')} and ${count(s.structure.videos, 'video')}.`);
    const repeated = s.topKeywords.filter(([, n]) => n > 1).slice(0, 8);
    if (repeated.length) add(0, 'info', 'Most used words', repeated.map(([w, n]) => `${w} (${n})`).join(', '));
  }

  function offPage(a, s, add) {
    const moz = a.moz;
    if (moz?.da != null) {
      // Each step up gets harder, so 25 is halfway and not a quarter.
      const marks = Math.sqrt(moz.da / 100);
      add(100, marks >= 0.6 ? 'pass' : marks >= 0.4 ? 'warn' : 'fail', 'Domain Authority', `Moz’s estimate of how strong the links to this site are, out of 100.${moz.linkingDomains != null ? ` ${count(moz.linkingDomains, 'site links', 'sites link')} here.` : ''}`, { key: 'offpage', marks, value: moz.da,
        todo: marks >= 0.6 ? null : todo('P3', 50, 'ongoing', 'Earn links from other sites', 'Get listed and mentioned where your customers already look. Don’t buy links, since Google can penalise that.',
          ['Claim your profiles in local and trade directories', 'Ask partners, suppliers and clubs you belong to for a link', 'Publish something others would want to refer to']) });
    } else {
      add(100, 'info', 'Links from other sites', moz?._error ? `Moz couldn’t be reached: ${moz._error}` : 'Nothing on a page shows who links to it. Add a Moz API token in Settings to include this.', { key: 'offpage', value: 'not measured' });
    }
    add(0, 'info', 'Social profiles', s.socials.length ? `Links to ${list(s.socials)}.` : 'The page doesn’t link to any.');
    add(0, 'info', 'Links to other sites', count(s.links.external, 'link'), { value: s.links.external });
  }

  // Shown for people who use assistive tech. Not part of the SEO score.
  function accessibility(a, s, add) {
    const { inputs, labeledInputs, namelessButtons, headingOrderOk, skipLink } = s.a11y;
    const unlabeled = inputs - labeledInputs;
    if (inputs) {
      add(0, unlabeled ? 'fail' : 'pass', 'Form labels', unlabeled ? `${unlabeled} of ${count(inputs, 'form field')} ${unlabeled > 1 ? 'have' : 'has'} no label, so screen readers can’t say what to enter.` : 'Every form field has a label.', { value: `${labeledInputs} of ${inputs}`,
        todo: unlabeled ? todo('P2', 45, '1 hr', 'Label every form field', 'Tie a <label> to each field, or add an aria-label where a visible one won’t fit.', ['Add <label for="…"> with the field’s id', 'Click each label to check it selects its field']) : null });
    }
    add(0, namelessButtons ? 'warn' : 'pass', 'Button names', namelessButtons ? `${count(namelessButtons, 'button')} ${namelessButtons > 1 ? 'have' : 'has'} only an icon and no name.` : 'Every button has a name.', { value: namelessButtons || '',
      todo: namelessButtons ? todo('P3', 35, '30 min', 'Name your icon buttons', 'Add an aria-label that says what each one does, such as “Open menu”.', ['Find buttons that only hold an icon', 'Add aria-label to each'], QUICK) : null });
    add(0, headingOrderOk ? 'pass' : 'warn', 'Heading order', headingOrderOk ? 'No heading levels are skipped.' : 'Heading levels skip, for example from H1 straight to H3, which makes the page harder to navigate by ear.', {
      todo: headingOrderOk ? null : todo('P3', 25, '1 hr', 'Fix the heading order', 'Go down one level at a time, and use CSS for the size.', ['List the headings in order', 'Change the ones that skip a level']) });
    add(0, s.lang ? 'pass' : 'warn', 'Page language', s.lang ? `Set to “${s.lang}”.` : 'The <html> tag doesn’t say which language the page is in, so screen readers may mispronounce it.', {
      todo: s.lang ? null : todo('P3', 30, '5 min', 'Set the page language', 'Add lang="en", or your language’s code, to the <html> tag.', ['Edit the <html> tag in your template'], QUICK) });
    add(0, skipLink ? 'pass' : 'info', 'Skip link', skipLink ? 'Keyboard users can jump to the content.' : 'None found. It lets keyboard users jump past the menu.');
    const extras = { 'app manifest': s.pwa.manifest, 'iPhone icon': s.pwa.appleTouchIcon, 'theme colour': s.pwa.themeColor };
    const has = Object.keys(extras).filter((k) => extras[k]);
    add(0, 'info', 'Home-screen extras', has.length ? `Has ${list(has)}.` : 'None. They only matter if people add the site to their home screen.');
  }

  function wordpress(a, s, add) {
    const wp = s.wordpress;
    if (!wp.isWordPress) return;
    add(0, 'info', 'WordPress', wp.version ? `Version ${wp.version}.` : 'Detected. It doesn’t show its version.');
    if (wp.theme) add(0, 'info', 'Theme', wp.theme);
    if (wp.plugins.length) add(0, 'info', 'Plugins', `${sample(wp.plugins, 12)}. Run the Security Audit to check them for known old versions.`, { value: wp.plugins.length });
  }

  const SECTIONS = { onpage: onPage, technical, content, offpage: offPage, a11y: accessibility, wordpress };

  // Audits saved before this scoring lack some fields. Filling the gaps with
  // "unknown" lets them open without inventing results.
  function upgrade(old) {
    if (old.index) return old;
    const s = old.signals;
    let canonicals = [];
    try { canonicals = s.canonical ? [new URL(s.canonical, old.url).href] : []; } catch {}
    const signals = {
      structure: { genericAnchors: 0, videos: 0 }, hints: { renderBlockingJs: 0 }, pwa: {}, hreflang: [], socials: [],
      a11y: { inputs: 0, labeledInputs: 0, namelessButtons: 0, headingOrderOk: true },
      wordpress: { isWordPress: false, plugins: [] },
      ...s,
      needsJs: false,
      robotsTags: s.robots ? [{ agent: 'robots', content: s.robots }] : [],
      canonicals,
      flesch: /^en\b/i.test(s.lang) ? s.flesch : null,
      images: { ...s.images, missingAlt: Math.max(0, s.images.total - s.images.withAlt - (s.images.emptyAlt || 0)), missingAltExamples: [] },
      mixed: { blocked: [], upgraded: [] },
      schema: { errors: [], incomplete: [], types: s.schemaTypes || [] },
      byline: { isArticle: false, author: s.metaExtra?.author || '', date: '' },
    };
    const site = { robots: { state: old.extras?.robotsTxt ? 'found' : 'unknown' }, sitemap: { state: old.extras?.sitemap ? 'found' : 'unknown', url: 'the usual address' } };
    return { ...old, signals, site, index: SS.indexability.evaluate({ url: old.url, signals, robots: { state: 'unchecked' } }) };
  }

  // Every check for an audit: { category, status, title, detail, value, weight }
  // plus a `todo` where there's something to do.
  function run(audit) {
    const a = upgrade(audit);
    const checks = [];
    Object.entries(SECTIONS).forEach(([category, section]) => {
      section(a, a.signals, (weight, status, title, detail, extra) => checks.push({ category, weight, status, title, detail, value: '', ...extra }));
    });
    return checks;
  }

  function gradeOf(n) {
    return n >= 90 ? 'A' : n >= 80 ? 'B' : n >= 65 ? 'C' : n >= 50 ? 'D' : 'F';
  }

  // Score an audit. A category with nothing measured gets null and its weight
  // goes to the others. `without` leaves out checks by key.
  function grade(audit, without = []) {
    const checks = run(audit);
    const scored = checks.filter((c) => c.weight && c.status !== 'info' && !without.includes(c.key));
    const categories = {};
    let sum = 0, weight = 0;
    Object.entries(WEIGHTS).forEach(([key, share]) => {
      const own = scored.filter((c) => c.category === key);
      const max = own.reduce((n, c) => n + c.weight, 0);
      const score = max ? Math.round(own.reduce((n, c) => n + c.weight * (c.marks ?? MARKS[c.status]), 0) / max * 100) : null;
      categories[key] = { score, details: checks.filter((c) => c.category === key).map(({ title, status }) => ({ title, status })) };
      if (score != null) { sum += score * share; weight += share; }
    });
    const capped = audit.index?.verdict === 'no' && sum / weight > NOT_INDEXABLE_CAP;
    const composite = capped ? NOT_INDEXABLE_CAP : Math.round(sum / weight);
    // Scores compare fairly only if the same things went into them.
    const scoring = [SCORING_VERSION, ...['speed', 'offpage'].filter((key) => scored.some((c) => c.key === key))].join('+');
    return { categories, composite, grade: gradeOf(composite), capped, scoring };
  }

  // Rank several sites on equal terms: whatever wasn't measured for all of
  // them is left out for all of them.
  function compare(audits) {
    const measured = (a, key) => run(a).some((c) => c.key === key && c.status !== 'info');
    const without = ['speed', 'offpage'].filter((key) => new Set(audits.map((a) => measured(a, key))).size > 1);
    const rows = audits.map((audit) => ({ audit, host: audit.host, ...(without.length ? grade(audit, without) : { categories: audit.categories, composite: audit.composite, grade: audit.grade }) }));
    return { without, rows: rows.sort((x, y) => y.composite - x.composite) };
  }

  const ORDER = { P0: 0, P1: 1, P2: 2, P3: 3 };
  function todos(audit) {
    const own = run(audit).filter((c) => c.todo).map((c) => ({ category: LABELS[c.category], problem: c.detail, quickwin: false, ...c.todo }));
    const ai = SS.aiReadiness ? SS.aiReadiness.todos(audit.aiReadiness) : [];
    return [...own, ...ai].sort((x, y) => ORDER[x.priority] - ORDER[y.priority] || y.impact - x.impact);
  }

  SS.checks = { WEIGHTS, LABELS, run, grade, gradeOf, compare, todos, upgrade };
})(window);
