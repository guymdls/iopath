/**
 * SuiteKit — Unified Glossary Linkifier, Popover, Deep Explainer Drawer,
 * Big Picture Primers, Guided Cross-App Journey Bar & Connected-Topics Engine.
 * Classic browser script (attaches window.SuiteKit) & Node-testable.
 */
(function (global) {
  'use strict';

  var STORAGE_LINKS_KEY = 'sk_term_links_v1';
  var STORAGE_PRIMER_PREFIX = 'sk_primer_closed_';

  var DOMAIN_LABELS = {
    flash: 'Flash & FTL',
    nvme: 'NVMe Protocol',
    system: 'System & Interconnect',
    ai: 'AI Stack & Serving',
    ocp: 'OCP & Reliability'
  };

  var PILLAR_COLORS = {
    all: '#2563EB',
    classic: '#2563EB',
    'ai-hw': '#0D9488',
    'io-path': '#4F46E5',
    specs: '#059669',
    'ai-stack': '#7C3AED'
  };

  var APP_LABELS = {
    archstack: 'ArchStack',
    speclab: 'SpecLab',
    aistack: 'AIStack',
    iopath: 'IOPath',
    ssd3d: 'NVMe 3D Lab',
    hub: 'Hub'
  };

  var state = {
    termsById: {},
    termsList: [],
    matchers: [],       // sorted longest-first: { text, lower, id, domain, caseSensitive }
    byExactLower: {},   // fast lookup for exact <code> matches
    initialized: false,
    linksEnabled: true,
    drawerOpen: false,
    currentTermId: null,
    historyStack: [],
    popTimer: null,
    popHideTimer: null,
    popTermId: null,
    els: {}
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isWordChar(ch) {
    if (!ch) return false;
    var c = ch.charCodeAt(0);
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
  }

  function formatInlineCode(raw) {
    return esc(raw).replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  function compileGlossary(list) {
    state.termsById = {};
    state.termsList = Array.isArray(list) ? list.slice() : [];
    state.matchers = [];
    state.byExactLower = {};

    var seenPhrase = {};
    for (var i = 0; i < state.termsList.length; i++) {
      var entry = state.termsList[i];
      if (!entry || !entry.id) continue;
      state.termsById[entry.id] = entry;

      var phrases = [];
      if (!entry.exactOnly && entry.term) {
        phrases.push(entry.term);
      }
      if (Array.isArray(entry.aliases)) {
        for (var j = 0; j < entry.aliases.length; j++) {
          if (entry.aliases[j]) phrases.push(entry.aliases[j]);
        }
      }

      for (var k = 0; k < phrases.length; k++) {
        var p = String(phrases[k]).trim();
        if (!p || p.length < 2) continue;
        // Acronyms <= 4 chars (all uppercase/digits/hyphen) default case-sensitive unless overridden
        var isShortAcronym = p.length <= 4 && p === p.toUpperCase() && /[A-Z]/.test(p);
        var cs = typeof entry.caseSensitive === 'boolean' ? (isShortAcronym ? entry.caseSensitive : false) : isShortAcronym;
        var key = (cs ? 'CS:' : 'CI:') + (cs ? p : p.toLowerCase());
        if (seenPhrase[key]) continue;
        seenPhrase[key] = true;
        var item = { text: p, lower: p.toLowerCase(), id: entry.id, domain: entry.domain || 'system', caseSensitive: cs };
        state.matchers.push(item);
        if (!state.byExactLower[item.lower] || cs) {
          state.byExactLower[item.lower] = item;
        }
      }
    }

    // Longest-first guarantees NVMe-MI beats NVMe, KV-Cache beats KV, PCIe Gen6 beats PCIe
    state.matchers.sort(function (a, b) {
      if (b.text.length !== a.text.length) return b.text.length - a.text.length;
      return (b.caseSensitive ? 1 : 0) - (a.caseSensitive ? 1 : 0);
    });
  }

  function findExactMatch(text) {
    var trimmed = String(text || '').trim();
    if (!trimmed) return null;
    var low = trimmed.toLowerCase();
    var m = state.byExactLower[low];
    if (!m) return null;
    if (m.caseSensitive && trimmed !== m.text) return null;
    return m;
  }

  function wrapTermHtml(displayHtml, id, domain, isCode) {
    var cls = isCode ? 'sk-term sk-term-code' : 'sk-term';
    return '<button type="button" class="' + cls + '" data-sk-term="' + esc(id) + '" data-sk-domain="' + esc(domain) + '">' + displayHtml + '</button>';
  }

  function linkifyPlainSegment(text, seenIds, firstOnly) {
    if (!text || text.length < 2 || !state.matchers.length) return text;

    // Protect URLs in plain text from partial matching
    var urlRe = /https?:\/\/[^\s<>"']+/g;
    var urlRanges = [];
    var um;
    while ((um = urlRe.exec(text)) !== null) {
      urlRanges.push([um.index, um.index + um[0].length]);
    }
    function inUrl(idx, end) {
      for (var u = 0; u < urlRanges.length; u++) {
        if (idx < urlRanges[u][1] && end > urlRanges[u][0]) return true;
      }
      return false;
    }

    var textLower = text.toLowerCase();
    var occupied = new Uint8Array(text.length);
    var hits = [];

    for (var mi = 0; mi < state.matchers.length; mi++) {
      var m = state.matchers[mi];
      if (firstOnly && seenIds[m.id]) continue;
      var needle = m.caseSensitive ? m.text : m.lower;
      var hay = m.caseSensitive ? text : textLower;
      var len = needle.length;
      var pos = 0;

      while (pos <= hay.length - len) {
        var idx = hay.indexOf(needle, pos);
        if (idx === -1) break;
        var end = idx + len;
        pos = idx + 1;

        // Check word boundaries at start & end
        var prevCh = idx > 0 ? text.charAt(idx - 1) : '';
        var nextCh = end < text.length ? text.charAt(end) : '';
        var startIsWord = isWordChar(needle.charAt(0));
        var endIsWord = isWordChar(needle.charAt(len - 1));
        if (startIsWord && isWordChar(prevCh)) continue;
        if (endIsWord && isWordChar(nextCh)) continue;
        // Avoid matching inside hyphenated identifier tokens like `my-waf-test` unless the matcher itself contains `-`
        if (prevCh === '-' && m.text.indexOf('-') === -1 && isWordChar(idx > 1 ? text.charAt(idx - 2) : '')) continue;
        if (nextCh === '-' && m.text.indexOf('-') === -1 && isWordChar(end + 1 < text.length ? text.charAt(end + 1) : '')) continue;
        // Avoid matching inside HTML entities (&amp;, &#39;, &lt;)
        if (prevCh === '&' || nextCh === ';') continue;
        if (inUrl(idx, end)) continue;

        var overlap = false;
        for (var k = idx; k < end; k++) {
          if (occupied[k]) { overlap = true; break; }
        }
        if (overlap) continue;

        for (var k2 = idx; k2 < end; k2++) occupied[k2] = 1;
        hits.push({ start: idx, end: end, id: m.id, domain: m.domain });
        if (firstOnly) {
          seenIds[m.id] = true;
          break;
        }
      }
    }

    if (!hits.length) return text;
    hits.sort(function (a, b) { return a.start - b.start; });

    var out = '';
    var cursor = 0;
    for (var h = 0; h < hits.length; h++) {
      var hit = hits[h];
      if (hit.start > cursor) out += text.slice(cursor, hit.start);
      out += wrapTermHtml(text.slice(hit.start, hit.end), hit.id, hit.domain, false);
      cursor = hit.end;
    }
    if (cursor < text.length) out += text.slice(cursor);
    return out;
  }

  /**
   * HTML-safe glossary linkifier.
   * Runs AFTER host app escapeHtml + backtick-><code> conversion.
   * Never touches tag attributes, anchors, buttons, scripts, styles, SVGs, or already-linked terms.
   */
  function linkify(html, opts) {
    if (!html || typeof html !== 'string') return html || '';
    if (!state.matchers.length && global.SUITE_GLOSSARY_TERMS) {
      compileGlossary(global.SUITE_GLOSSARY_TERMS);
    }
    if (!state.matchers.length) return html;

    var options = opts || {};
    var firstOnly = options.firstOnly !== false;
    var seenIds = {};
    if (options.excludeId) seenIds[options.excludeId] = true;

    var skipTags = { a: 1, button: 1, script: 1, style: 1, svg: 1, textarea: 1, input: 1, select: 1, option: 1 };
    var tokens = html.split(/(<[^>]+>)/g);
    var skipDepth = 0;
    var out = [];

    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (!tok) continue;

      if (tok.charAt(0) === '<' && tok.charAt(tok.length - 1) === '>') {
        // Check for exact <code>TERM</code> pattern when not inside a skipped element
        if (skipDepth === 0 && /^<code(?:\s[^>]*)?>$/i.test(tok) && i + 2 < tokens.length && /^<\/code>$/i.test(tokens[i + 2])) {
          var codeText = tokens[i + 1];
          var exact = findExactMatch(codeText);
          if (exact && (!firstOnly || !seenIds[exact.id])) {
            if (firstOnly) seenIds[exact.id] = true;
            out.push(wrapTermHtml(tok + codeText + tokens[i + 2], exact.id, exact.domain, true));
            i += 2;
            continue;
          }
          // Not an exact term match — keep <code> intact without partial linking inside code snippets
          out.push(tok, codeText, tokens[i + 2]);
          i += 2;
          continue;
        }

        var tagMatch = tok.match(/^<\s*(\/?)\s*([a-zA-Z0-9]+)/);
        if (tagMatch) {
          var isClose = tagMatch[1] === '/';
          var tagName = tagMatch[2].toLowerCase();
          var isSelfClose = /\/>$/.test(tok);
          if (!isClose) {
            var existingTerm = tok.match(/data-sk-term="([^"]+)"/);
            if (existingTerm && firstOnly) seenIds[existingTerm[1]] = true;
          }
          if (skipTags[tagName] && !isSelfClose) {
            if (isClose) {
              skipDepth = Math.max(0, skipDepth - 1);
            } else {
              skipDepth++;
            }
          }
        }
        out.push(tok);
      } else {
        if (skipDepth > 0) {
          out.push(tok);
        } else {
          out.push(linkifyPlainSegment(tok, seenIds, firstOnly));
        }
      }
    }

    return out.join('');
  }

  /* ── URL Resolution (works on GitHub Pages HTTPS and local preview) ──── */
  function resolveUrl(url) {
    if (!url) return '#';
    return url;
  }

  function getGlossaryUrl(termId) {
    var base = 'https://guymdls.github.io/glossary/';
    try {
      if (global.location && (global.location.hostname === '127.0.0.1' || global.location.hostname === 'localhost')) {
        if (global.location.pathname.indexOf('/archstack/') !== -1 || global.location.pathname.indexOf('/ssd-3d/') !== -1 || global.location.pathname.indexOf('/glossary/') !== -1) {
          base = '../glossary/index.html';
        } else if (global.location.pathname === '/' || global.location.pathname === '/index.html') {
          base = './glossary/index.html';
        }
      }
    } catch (e) {}
    return termId ? base + '?term=' + encodeURIComponent(termId) : base;
  }

  /* ── Term Links Persistence ──────────────────────────────────────────── */
  function loadLinksPref() {
    try {
      var v = global.localStorage && global.localStorage.getItem(STORAGE_LINKS_KEY);
      if (v === 'off') state.linksEnabled = false;
    } catch (e) {}
    applyLinksPref();
  }

  function applyLinksPref() {
    if (typeof document === 'undefined' || !document.body) return;
    document.body.classList.toggle('sk-links-off', !state.linksEnabled);
    var btns = document.querySelectorAll('[data-sk-toggle-links]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('is-active', state.linksEnabled);
      btns[i].setAttribute('aria-pressed', state.linksEnabled ? 'true' : 'false');
      btns[i].textContent = state.linksEnabled ? 'Terms: On' : 'Terms: Off';
    }
  }

  function toggleLinks() {
    state.linksEnabled = !state.linksEnabled;
    try {
      if (global.localStorage) {
        global.localStorage.setItem(STORAGE_LINKS_KEY, state.linksEnabled ? 'on' : 'off');
      }
    } catch (e) {}
    applyLinksPref();
    if (!state.linksEnabled) hidePopover(true);
  }

  /* ── DOM Creation (Popover + Drawer) ─────────────────────────────────── */
  function ensureOverlays() {
    if (typeof document === 'undefined' || state.els.drawer) return;

    var pop = document.createElement('div');
    pop.className = 'sk-popover';
    pop.setAttribute('role', 'tooltip');
    pop.setAttribute('aria-hidden', 'true');
    pop.innerHTML =
      '<div class="sk-pop-head">' +
      '  <span class="sk-pop-title" id="sk-pop-title"></span>' +
      '  <span class="sk-badge" id="sk-pop-badge"></span>' +
      '</div>' +
      '<div class="sk-pop-full" id="sk-pop-full"></div>' +
      '<p class="sk-pop-one" id="sk-pop-one"></p>' +
      '<div class="sk-pop-foot">' +
      '  <span style="color:#64748B;">Click term for deep dive</span>' +
      '  <button type="button" class="sk-pop-cta" id="sk-pop-open">Open full explainer →</button>' +
      '</div>';
    document.body.appendChild(pop);

    var backdrop = document.createElement('div');
    backdrop.className = 'sk-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.appendChild(backdrop);

    var drawer = document.createElement('aside');
    drawer.className = 'sk-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-labelledby', 'sk-drawer-term');
    drawer.setAttribute('aria-hidden', 'true');
    drawer.innerHTML =
      '<div class="sk-drawer-top">' +
      '  <div class="sk-drawer-nav">' +
      '    <div class="sk-drawer-nav-left">' +
      '      <button type="button" class="sk-btn-ghost" id="sk-drawer-back" hidden>← Back</button>' +
      '      <span class="sk-badge" id="sk-drawer-badge"></span>' +
      '    </div>' +
      '    <div class="sk-drawer-nav-right">' +
      '      <button type="button" class="sk-btn-ghost" id="sk-drawer-copy" title="Copy direct link to this explainer">Copy link</button>' +
      '      <a class="sk-btn-ghost" id="sk-drawer-all" target="_blank" rel="noopener noreferrer">All terms ↗</a>' +
      '      <button type="button" class="sk-btn-ghost" id="sk-drawer-close" aria-label="Close explainer">✕ Esc</button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="sk-drawer-title-row">' +
      '    <h2 class="sk-drawer-term" id="sk-drawer-term"></h2>' +
      '    <span class="sk-drawer-fullname" id="sk-drawer-fullname"></span>' +
      '  </div>' +
      '</div>' +
      '<div class="sk-drawer-body" id="sk-drawer-body"></div>';
    document.body.appendChild(drawer);

    state.els = {
      pop: pop,
      popTitle: pop.querySelector('#sk-pop-title'),
      popBadge: pop.querySelector('#sk-pop-badge'),
      popFull: pop.querySelector('#sk-pop-full'),
      popOne: pop.querySelector('#sk-pop-one'),
      popOpen: pop.querySelector('#sk-pop-open'),
      backdrop: backdrop,
      drawer: drawer,
      drawerBack: drawer.querySelector('#sk-drawer-back'),
      drawerBadge: drawer.querySelector('#sk-drawer-badge'),
      drawerCopy: drawer.querySelector('#sk-drawer-copy'),
      drawerAll: drawer.querySelector('#sk-drawer-all'),
      drawerClose: drawer.querySelector('#sk-drawer-close'),
      drawerTerm: drawer.querySelector('#sk-drawer-term'),
      drawerFull: drawer.querySelector('#sk-drawer-fullname'),
      drawerBody: drawer.querySelector('#sk-drawer-body')
    };

    pop.addEventListener('mouseenter', function () {
      if (state.popHideTimer) { clearTimeout(state.popHideTimer); state.popHideTimer = null; }
    });
    pop.addEventListener('mouseleave', function () {
      scheduleHidePopover();
    });
    state.els.popOpen.addEventListener('click', function () {
      if (state.popTermId) openTerm(state.popTermId);
    });
    backdrop.addEventListener('click', closeDrawer);
    state.els.drawerClose.addEventListener('click', closeDrawer);
    state.els.drawerBack.addEventListener('click', function () {
      if (state.historyStack.length) {
        var prev = state.historyStack.pop();
        openTerm(prev, { fromHistory: true });
      }
    });
    state.els.drawerCopy.addEventListener('click', function () {
      if (!state.currentTermId) return;
      var url = getShareableTermUrl(state.currentTermId);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () {
          state.els.drawerCopy.textContent = 'Copied!';
          setTimeout(function () { state.els.drawerCopy.textContent = 'Copy link'; }, 1400);
        }).catch(function () {});
      }
    });
  }

  function getShareableTermUrl(termId) {
    try {
      var u = new URL(global.location.href);
      u.searchParams.set('term', termId);
      return u.toString();
    } catch (e) {
      return getGlossaryUrl(termId);
    }
  }

  function showPopover(targetEl, termId) {
    if (!state.linksEnabled || state.drawerOpen) return;
    var entry = state.termsById[termId];
    if (!entry) return;
    ensureOverlays();

    state.popTermId = termId;
    state.els.popTitle.textContent = entry.term;
    state.els.popBadge.textContent = DOMAIN_LABELS[entry.domain] || entry.domain;
    state.els.popBadge.className = 'sk-badge sk-badge-' + (entry.domain || 'system');
    state.els.popFull.textContent = entry.fullName && entry.fullName !== entry.term ? entry.fullName : '';
    state.els.popFull.style.display = state.els.popFull.textContent ? 'block' : 'none';
    state.els.popOne.textContent = entry.oneLine || '';

    var rect = targetEl.getBoundingClientRect();
    var pop = state.els.pop;
    pop.style.left = '0px';
    pop.style.top = '0px';
    pop.classList.add('is-open');
    pop.setAttribute('aria-hidden', 'false');

    var pw = pop.offsetWidth || 320;
    var ph = pop.offsetHeight || 150;
    var vw = global.innerWidth || 1200;
    var vh = global.innerHeight || 800;

    var left = Math.max(12, Math.min(rect.left, vw - pw - 12));
    var top = rect.bottom + 8;
    if (top + ph > vh - 12 && rect.top - ph - 8 > 12) {
      top = rect.top - ph - 8;
    }
    pop.style.left = left + 'px';
    pop.style.top = Math.max(12, top) + 'px';
  }

  function scheduleHidePopover() {
    if (state.popTimer) { clearTimeout(state.popTimer); state.popTimer = null; }
    state.popHideTimer = setTimeout(function () { hidePopover(true); }, 160);
  }

  function hidePopover(immediate) {
    if (state.popTimer) { clearTimeout(state.popTimer); state.popTimer = null; }
    if (state.popHideTimer && immediate) { clearTimeout(state.popHideTimer); state.popHideTimer = null; }
    if (state.els.pop) {
      state.els.pop.classList.remove('is-open');
      state.els.pop.setAttribute('aria-hidden', 'true');
    }
  }

  function openTerm(termId, opts) {
    var entry = state.termsById[termId];
    if (!entry) return;
    ensureOverlays();
    hidePopover(true);

    var options = opts || {};
    if (!options.fromHistory && state.drawerOpen && state.currentTermId && state.currentTermId !== termId) {
      state.historyStack.push(state.currentTermId);
    } else if (!state.drawerOpen) {
      state.historyStack = [];
    }

    state.currentTermId = termId;
    state.drawerOpen = true;

    state.els.drawerBack.hidden = state.historyStack.length === 0;
    state.els.drawerBadge.textContent = DOMAIN_LABELS[entry.domain] || entry.domain;
    state.els.drawerBadge.className = 'sk-badge sk-badge-' + (entry.domain || 'system');
    state.els.drawerAll.href = getGlossaryUrl(termId);
    state.els.drawerTerm.textContent = entry.term;
    state.els.drawerFull.textContent = entry.fullName && entry.fullName !== entry.term ? entry.fullName : '';

    var bodyHtml = '';
    bodyHtml += '<p class="sk-oneline">' + formatInlineCode(entry.oneLine || '') + '</p>';

    if (entry.bigPicture) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">The Big Picture</h3><p>' + linkify(formatInlineCode(entry.bigPicture), { excludeId: termId }) + '</p></section>';
    }

    var diag = entry.diagram && global.SUITE_DIAGRAMS ? global.SUITE_DIAGRAMS.get(entry.diagram) : null;
    if (diag) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">Visual Schematic</h3><div class="sk-diagram-box">' + diag.svg + '<div class="sk-diagram-cap">' + esc(diag.caption) + '</div></div></section>';
    }

    if (Array.isArray(entry.howItWorks) && entry.howItWorks.length) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">How It Works</h3><ol class="sk-steps">';
      for (var i = 0; i < entry.howItWorks.length; i++) {
        bodyHtml += '<li>' + linkify(formatInlineCode(entry.howItWorks[i]), { excludeId: termId }) + '</li>';
      }
      bodyHtml += '</ol></section>';
    }

    if (entry.formula) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">Key Formula / Quantitative Rule</h3><div class="sk-formula">' + formatInlineCode(entry.formula) + '</div></section>';
    }

    if (entry.example) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">Worked Example</h3><div class="sk-example">' + linkify(formatInlineCode(entry.example), { excludeId: termId }) + '</div></section>';
    }

    if (entry.whyItMatters) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">Why It Matters</h3><p>' + linkify(formatInlineCode(entry.whyItMatters), { excludeId: termId }) + '</p></section>';
    }

    if (Array.isArray(entry.levers) && entry.levers.length) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">Engineering Levers &amp; Trade-Offs</h3><div class="sk-levers">';
      for (var l = 0; l < entry.levers.length; l++) {
        bodyHtml += '<span class="sk-lever-pill">' + formatInlineCode(entry.levers[l]) + '</span>';
      }
      bodyHtml += '</div></section>';
    }

    if (Array.isArray(entry.related) && entry.related.length) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">Related Terms (Click to Explore)</h3><div class="sk-related-row">';
      for (var r = 0; r < entry.related.length; r++) {
        var rel = state.termsById[entry.related[r]];
        if (!rel) continue;
        bodyHtml += '<button type="button" class="sk-rel-chip" data-sk-term="' + esc(rel.id) + '">' + esc(rel.term) + '</button>';
      }
      bodyHtml += '</div></section>';
    }

    // See it across the suite (auto-indexed by tools/build-kit.js)
    var idx = global.SUITE_INDEX;
    var appearances = idx && idx.termAppearances ? idx.termAppearances[termId] : null;
    if (Array.isArray(appearances) && appearances.length) {
      bodyHtml += '<section class="sk-sec"><h3 class="sk-sec-label">See It Across the Suite (' + appearances.length + ')</h3><div class="sk-see-list">';
      var limit = Math.min(appearances.length, 8);
      for (var a = 0; a < limit; a++) {
        var refKey = appearances[a];
        var item = idx.itemsByKey && idx.itemsByKey[refKey];
        if (!item) continue;
        bodyHtml += '<a class="sk-see-item" href="' + esc(resolveUrl(item.url)) + '">';
        bodyHtml += '<span class="sk-see-app">' + esc(APP_LABELS[item.app] || item.app) + '</span>';
        bodyHtml += '<span class="sk-see-title">' + esc(item.code ? item.code + ' · ' + item.title : item.title) + '</span>';
        bodyHtml += '<span class="sk-see-arrow">→</span>';
        bodyHtml += '</a>';
      }
      bodyHtml += '</div></section>';
    }

    state.els.drawerBody.innerHTML = bodyHtml;
    state.els.drawerBody.scrollTop = 0;
    state.els.backdrop.classList.add('is-open');
    state.els.backdrop.setAttribute('aria-hidden', 'false');
    state.els.drawer.classList.add('is-open');
    state.els.drawer.setAttribute('aria-hidden', 'false');
    state.els.drawerClose.focus({ preventScroll: true });
  }

  function closeDrawer() {
    if (!state.drawerOpen) return;
    state.drawerOpen = false;
    state.currentTermId = null;
    if (state.els.backdrop) {
      state.els.backdrop.classList.remove('is-open');
      state.els.backdrop.setAttribute('aria-hidden', 'true');
    }
    if (state.els.drawer) {
      state.els.drawer.classList.remove('is-open');
      state.els.drawer.setAttribute('aria-hidden', 'true');
    }
  }

  /* ── Big Picture Primer Renderer ─────────────────────────────────────── */
  function mountPrimer(container, primerId, opts) {
    if (!container || !global.SUITE_INDEX || !global.SUITE_INDEX.primers) return;
    var primer = global.SUITE_INDEX.primers[primerId];
    if (!primer) { container.innerHTML = ''; return; }

    var options = opts || {};
    var accent = PILLAR_COLORS[primer.pillar] || '#2563EB';
    var storageKey = STORAGE_PRIMER_PREFIX + primerId;
    var collapsed = !!options.defaultCollapsed;
    try {
      if (global.localStorage && global.localStorage.getItem(storageKey) === '1') collapsed = true;
    } catch (e) {}

    var flowHtml = '';
    if (Array.isArray(primer.flow)) {
      flowHtml = '<ol class="sk-primer-flow">';
      for (var i = 0; i < primer.flow.length; i++) {
        flowHtml += '<li>' + linkify(formatInlineCode(primer.flow[i])) + '</li>';
      }
      flowHtml += '</ol>';
    }

    var termsHtml = '';
    if (Array.isArray(primer.keyTerms) && primer.keyTerms.length) {
      termsHtml = '<div class="sk-primer-terms">';
      for (var t = 0; t < primer.keyTerms.length; t++) {
        var termObj = state.termsById[primer.keyTerms[t]];
        if (!termObj) continue;
        termsHtml += '<button type="button" class="sk-rel-chip" data-sk-term="' + esc(termObj.id) + '">' + esc(termObj.term) + '</button>';
      }
      termsHtml += '</div>';
    }

    var stackSvg = global.SUITE_DIAGRAMS ? global.SUITE_DIAGRAMS.renderStackMini(primer.pillar) : '';

    var actionsHtml = '<div class="sk-primer-actions">';
    if (primer.startUrl && primer.startLabel) {
      actionsHtml += '<a class="sk-primer-start" href="' + esc(primer.startUrl) + '">' + esc(primer.startLabel) + ' →</a>';
    }
    if (Array.isArray(primer.connectsTo)) {
      for (var c = 0; c < primer.connectsTo.length; c++) {
        var conn = primer.connectsTo[c];
        actionsHtml += '<a class="sk-btn-ghost" href="' + esc(conn.url) + '">' + esc(conn.label) + ' ↗</a>';
      }
    }
    actionsHtml += '</div>';

    container.innerHTML =
      '<section class="sk-primer' + (collapsed ? ' is-collapsed' : '') + '" style="--sk-primer-accent:' + accent + '" data-sk-primer="' + esc(primerId) + '">' +
      '  <div class="sk-primer-head">' +
      '    <div>' +
      '      <div class="sk-primer-kicker">' + esc(primer.kicker || 'Big Picture') + '</div>' +
      '      <h2 class="sk-primer-title">' + esc(primer.title) + '</h2>' +
      '    </div>' +
      '    <button type="button" class="sk-btn-ghost" data-sk-primer-toggle="' + esc(primerId) + '">' + (collapsed ? 'Show Big Picture ▾' : 'Hide ▴') + '</button>' +
      '  </div>' +
      '  <div class="sk-primer-body">' +
      '    <div>' +
      '      <p class="sk-primer-summary">' + linkify(formatInlineCode(primer.summary)) + '</p>' +
      flowHtml +
      termsHtml +
      '    </div>' +
      '    <div class="sk-primer-side">' +
      stackSvg +
      actionsHtml +
      '    </div>' +
      '  </div>' +
      '</section>';
  }

  /* ── Continue-In / Connected Across Suite Renderer ───────────────────── */
  function mountContinue(container, appId, itemId) {
    if (!container || !global.SUITE_INDEX) return;
    var idx = global.SUITE_INDEX;
    var key = appId + ':' + itemId;
    var curated = (idx.continueLinks && idx.continueLinks[key]) ? idx.continueLinks[key].slice() : [];
    var seenKeys = {};
    seenKeys[key] = true;
    var cards = [];

    for (var i = 0; i < curated.length; i++) {
      var c = curated[i];
      var tKey = c.app + ':' + c.id;
      var target = idx.itemsByKey && idx.itemsByKey[tKey];
      if (!target || seenKeys[tKey]) continue;
      seenKeys[tKey] = true;
      cards.push({
        app: APP_LABELS[target.app] || target.app,
        title: target.code ? target.code + ' · ' + target.title : target.title,
        why: c.why || 'Related engineering view',
        url: target.url
      });
    }

    // Fill up to 3 cards using shared-term affinity across OTHER apps
    if (cards.length < 3 && idx.itemTerms && idx.itemTerms[key]) {
      var myTerms = idx.itemTerms[key];
      var mySet = {};
      for (var t = 0; t < myTerms.length; t++) mySet[myTerms[t]] = true;
      var scores = [];
      var allKeys = Object.keys(idx.itemTerms);
      for (var k = 0; k < allKeys.length; k++) {
        var otherKey = allKeys[k];
        if (seenKeys[otherKey]) continue;
        var otherItem = idx.itemsByKey && idx.itemsByKey[otherKey];
        if (!otherItem || otherItem.app === appId) continue;
        var oTerms = idx.itemTerms[otherKey];
        var shared = [];
        for (var s = 0; s < oTerms.length; s++) {
          if (mySet[oTerms[s]] && state.termsById[oTerms[s]]) shared.push(state.termsById[oTerms[s]].term);
        }
        if (shared.length >= 2) {
          scores.push({ key: otherKey, item: otherItem, shared: shared });
        }
      }
      scores.sort(function (a, b) { return b.shared.length - a.shared.length; });
      for (var sc = 0; sc < scores.length && cards.length < 3; sc++) {
        var win = scores[sc];
        seenKeys[win.key] = true;
        cards.push({
          app: APP_LABELS[win.item.app] || win.item.app,
          title: win.item.code ? win.item.code + ' · ' + win.item.title : win.item.title,
          why: 'Shares ' + win.shared.slice(0, 3).join(', '),
          url: win.item.url
        });
      }
    }

    if (!cards.length) {
      container.innerHTML = '';
      return;
    }

    var html = '<div class="sk-continue"><div class="sk-continue-head"><span class="sk-continue-kicker">Continue Across the Suite</span></div><div class="sk-continue-grid">';
    for (var n = 0; n < cards.length; n++) {
      var card = cards[n];
      html += '<a class="sk-continue-card" href="' + esc(card.url) + '">';
      html += '<div class="sk-continue-meta"><span>' + esc(card.app) + '</span><span>Open →</span></div>';
      html += '<div class="sk-continue-title">' + esc(card.title) + '</div>';
      html += '<div class="sk-continue-why">' + esc(card.why) + '</div>';
      html += '</a>';
    }
    html += '</div></div>';
    container.innerHTML = html;
  }

  /* ── Guided Cross-App Journey Bar ────────────────────────────────────── */
  function appendJourneyParams(url, journeyId, stepIdx) {
    var sep = url.indexOf('?') !== -1 ? '&' : '?';
    return url + sep + 'journey=' + encodeURIComponent(journeyId) + '&j=' + stepIdx;
  }

  function mountJourneyBar() {
    if (typeof document === 'undefined' || !global.location || !global.SUITE_INDEX || !global.SUITE_INDEX.journeys) return;
    var params;
    try { params = new URLSearchParams(global.location.search || ''); } catch (e) { return; }
    var jId = params.get('journey');
    if (!jId) return;

    var journeys = global.SUITE_INDEX.journeys;
    var journey = null;
    for (var i = 0; i < journeys.length; i++) {
      if (journeys[i].id === jId) { journey = journeys[i]; break; }
    }
    if (!journey || !journey.steps || !journey.steps.length) return;

    var stepNum = parseInt(params.get('j') || '1', 10);
    if (isNaN(stepNum) || stepNum < 1) stepNum = 1;
    if (stepNum > journey.steps.length) stepNum = journey.steps.length;

    var cur = journey.steps[stepNum - 1];
    var prev = stepNum > 1 ? journey.steps[stepNum - 2] : null;
    var next = stepNum < journey.steps.length ? journey.steps[stepNum] : null;

    var existing = document.getElementById('sk-journey-bar');
    if (existing) existing.remove();

    var bar = document.createElement('div');
    bar.id = 'sk-journey-bar';
    bar.className = 'sk-journey-bar';
    bar.setAttribute('role', 'navigation');
    bar.setAttribute('aria-label', 'Guided learning journey');

    var prevHref = prev ? appendJourneyParams(prev.url, jId, stepNum - 1) : '#';
    var nextHref = next ? appendJourneyParams(next.url, jId, stepNum + 1) : '#';

    bar.innerHTML =
      '<div class="sk-jb-info">' +
      '  <span class="sk-jb-kicker">Journey · ' + esc(journey.title) + ' · Step ' + stepNum + ' of ' + journey.steps.length + '</span>' +
      '  <span class="sk-jb-step">' + esc(cur.label) + (cur.note ? ' — ' + esc(cur.note) : '') + '</span>' +
      '</div>' +
      '<div class="sk-jb-actions">' +
      '  <a class="sk-jb-btn' + (prev ? '' : ' is-disabled') + '" href="' + esc(prevHref) + '">← Prev</a>' +
      '  <a class="sk-jb-btn sk-jb-btn-primary' + (next ? '' : ' is-disabled') + '" href="' + esc(nextHref) + '">' + (next ? 'Next: ' + esc(next.short || APP_LABELS[next.app] || 'Step') + ' →' : 'Journey Complete ✓') + '</a>' +
      '  <button type="button" class="sk-jb-btn" id="sk-jb-exit" aria-label="Exit journey">✕</button>' +
      '</div>';

    document.body.appendChild(bar);
    document.body.classList.add('sk-has-journey');
    bar.querySelector('#sk-jb-exit').addEventListener('click', function () {
      bar.remove();
      document.body.classList.remove('sk-has-journey');
      try {
        var u = new URL(global.location.href);
        u.searchParams.delete('journey');
        u.searchParams.delete('j');
        global.history.replaceState(null, '', u.toString());
      } catch (e) {}
    });
  }

  /* ── Header Tools Strip ──────────────────────────────────────────────── */
  function mountHeaderTools(container, opts) {
    if (!container) return;
    var options = opts || {};
    var dark = !!options.dark;
    var cls = dark ? 'sk-hdr-btn sk-hdr-btn-dark' : 'sk-hdr-btn';
    var wrap = document.createElement('span');
    wrap.className = 'sk-hdr-tools';

    var html =
      '<button type="button" class="' + cls + (state.linksEnabled ? ' is-active' : '') + '" data-sk-toggle-links aria-pressed="' + (state.linksEnabled ? 'true' : 'false') + '" title="Toggle clickable inline technical glossary terms">' +
      (state.linksEnabled ? 'Terms: On' : 'Terms: Off') +
      '</button>' +
      '<a class="' + cls + '" href="' + esc(getGlossaryUrl()) + '" title="Browse the full Suite Technical Glossary">Glossary</a>';

    wrap.innerHTML = html;
    container.appendChild(wrap);
  }

  /* ── Global Event Delegation & Auto-Init ─────────────────────────────── */
  function bindGlobalEvents() {
    if (typeof document === 'undefined') return;

    document.addEventListener('click', function (e) {
      var toggleBtn = e.target && e.target.closest ? e.target.closest('[data-sk-toggle-links]') : null;
      if (toggleBtn) {
        e.preventDefault();
        toggleLinks();
        return;
      }

      var primerBtn = e.target && e.target.closest ? e.target.closest('[data-sk-primer-toggle]') : null;
      if (primerBtn) {
        var pId = primerBtn.getAttribute('data-sk-primer-toggle');
        var card = primerBtn.closest('.sk-primer');
        if (card) {
          var nextCollapsed = !card.classList.contains('is-collapsed');
          card.classList.toggle('is-collapsed', nextCollapsed);
          primerBtn.textContent = nextCollapsed ? 'Show Big Picture ▾' : 'Hide ▴';
          try {
            if (global.localStorage) {
              global.localStorage.setItem(STORAGE_PRIMER_PREFIX + pId, nextCollapsed ? '1' : '0');
            }
          } catch (err) {}
        }
        return;
      }

      var termBtn = e.target && e.target.closest ? e.target.closest('[data-sk-term]') : null;
      if (termBtn) {
        var id = termBtn.getAttribute('data-sk-term');
        if (id && state.termsById[id]) {
          e.preventDefault();
          e.stopPropagation();
          openTerm(id);
        }
      }
    });

    document.addEventListener('mouseover', function (e) {
      if (!state.linksEnabled || state.drawerOpen) return;
      var termBtn = e.target && e.target.closest ? e.target.closest('.sk-term[data-sk-term]') : null;
      if (!termBtn) return;
      if (state.popHideTimer) { clearTimeout(state.popHideTimer); state.popHideTimer = null; }
      var id = termBtn.getAttribute('data-sk-term');
      if (state.popTimer) clearTimeout(state.popTimer);
      state.popTimer = setTimeout(function () { showPopover(termBtn, id); }, 180);
    });

    document.addEventListener('mouseout', function (e) {
      var termBtn = e.target && e.target.closest ? e.target.closest('.sk-term[data-sk-term]') : null;
      if (!termBtn) return;
      var rel = e.relatedTarget;
      if (rel && (termBtn.contains(rel) || (state.els.pop && state.els.pop.contains(rel)))) return;
      scheduleHidePopover();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (state.drawerOpen) {
          closeDrawer();
        } else {
          hidePopover(true);
        }
      }
    });
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;
    if (global.SUITE_GLOSSARY_TERMS) {
      compileGlossary(global.SUITE_GLOSSARY_TERMS);
    }
    loadLinksPref();
    bindGlobalEvents();
    mountJourneyBar();

    // Auto-open ?term=<id> deep links
    try {
      if (global.location && global.location.search) {
        var params = new URLSearchParams(global.location.search);
        var termParam = params.get('term');
        if (termParam && state.termsById[termParam]) {
          setTimeout(function () { openTerm(termParam); }, 60);
        }
      }
    } catch (e) {}
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  global.SuiteKit = {
    version: '1.0.0',
    compileGlossary: compileGlossary,
    linkify: linkify,
    openTerm: openTerm,
    closeDrawer: closeDrawer,
    toggleLinks: toggleLinks,
    mountPrimer: mountPrimer,
    mountContinue: mountContinue,
    mountJourneyBar: mountJourneyBar,
    mountHeaderTools: mountHeaderTools,
    getTerm: function (id) { return state.termsById[id] || null; },
    getAllTerms: function () { return state.termsList.slice(); },
    getGlossaryUrl: getGlossaryUrl,
    DOMAIN_LABELS: DOMAIN_LABELS,
    PILLAR_COLORS: PILLAR_COLORS,
    APP_LABELS: APP_LABELS
  };
})(typeof window !== 'undefined' ? window : globalThis);
