/**
 * YOKDILHUNTER Subtitle & Caption Interceptor (Runs in page MAIN world)
 * Intercepts network requests (fetch / XHR) for subtitle files (WebVTT, TTML/DFXP, YouTube timedtext)
 * so that all dialogue cues can be pre-warmed & translated ahead of time (0ms latency).
 */
(function () {
  if (window.__ydh_interceptor_loaded) return;
  window.__ydh_interceptor_loaded = true;

  // Safe DOM mutation protective shim for React / third-party video players
  try {
    const origRemoveChild = Node.prototype.removeChild;
    Node.prototype.removeChild = function (child) {
      if (child && child.parentNode !== this) {
        return child;
      }
      return origRemoveChild.apply(this, arguments);
    };
    const origInsertBefore = Node.prototype.insertBefore;
    Node.prototype.insertBefore = function (newNode, referenceNode) {
      if (referenceNode && referenceNode.parentNode !== this) {
        return this.appendChild(newNode);
      }
      return origInsertBefore.apply(this, arguments);
    };
  } catch (e) { }

  const origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;

  function parseTimeSeconds(timeStr, timingMeta = null) {
    if (!timeStr) return 0;
    const str = String(timeStr).trim();
    const lower = str.toLowerCase();
    if (lower.endsWith('ms')) {
      const num = parseFloat(str);
      return isNaN(num) ? 0 : num / 1000;
    }
    if (lower.endsWith('s')) {
      const num = parseFloat(str);
      return isNaN(num) ? 0 : num;
    }
    if (lower.endsWith('m')) {
      const num = parseFloat(str);
      return isNaN(num) ? 0 : num * 60;
    }
    if (lower.endsWith('h')) {
      const num = parseFloat(str);
      return isNaN(num) ? 0 : num * 3600;
    }
    if (lower.endsWith('t')) {
      const num = parseFloat(str);
      const tickRate = timingMeta?.tickRate || 10000000;
      return isNaN(num) ? 0 : num / tickRate;
    }

    // Format: HH:MM:SS:FF or HH:MM:SS;FF or HH:MM:SS.mmm or MM:SS.mmm
    const parts = str.replace(',', '.').replace(';', ':').split(':');
    if (parts.length === 4) {
      const h = parseFloat(parts[0]) || 0;
      const m = parseFloat(parts[1]) || 0;
      const s = parseFloat(parts[2]) || 0;
      const f = parseFloat(parts[3]) || 0;
      const fps = timingMeta?.fps || 25;
      return h * 3600 + m * 60 + s + (f / fps);
    } else if (parts.length === 3) {
      const h = parseFloat(parts[0]) || 0;
      const m = parseFloat(parts[1]) || 0;
      const s = parseFloat(parts[2]) || 0;
      return h * 3600 + m * 60 + s;
    } else if (parts.length === 2) {
      const m = parseFloat(parts[0]) || 0;
      const s = parseFloat(parts[1]) || 0;
      return m * 60 + s;
    }
    const direct = parseFloat(str);
    return isNaN(direct) ? 0 : direct;
  }

  function cleanSubtitleText(raw) {
    if (!raw) return '';
    return raw
      .replace(/<(?:[a-zA-Z0-9]+:)?br\b[^>]*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\r?\n */g, '\n')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  function parseWebVTT(text) {
    const cues = [];
    if (!text || typeof text !== 'string') return cues;
    const blocks = text.split(/\r?\n\r?\n/);
    const timeRegex = /((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/;

    for (const block of blocks) {
      const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(timeRegex);
        if (match) {
          const start = parseTimeSeconds(match[1]);
          const end = parseTimeSeconds(match[2]);
          const cueText = cleanSubtitleText(lines.slice(i + 1).join('\n'));
          if (cueText && cueText.length >= 2 && !/^\d+$/.test(cueText)) {
            cues.push({ start, end, text: cueText });
          }
          break;
        }
      }
    }
    return cues;
  }

  function parseTTML(rawXml) {
    const cues = [];
    if (!rawXml || typeof rawXml !== 'string') return cues;

    const text = rawXml.replace(/<!--[\s\S]*?-->/g, '');
    const head = text.slice(0, 2000);
    const tickMatch = head.match(/\btickRate=["'](\d+)["']/i);
    const frameMatch = head.match(/\bframeRate=["'](\d+(?:\.\d+)?)["']/i);
    const multMatch = head.match(/\bframeRateMultiplier=["'](\d+)\s+(\d+)["']/i);
    let fps = frameMatch ? parseFloat(frameMatch[1]) : 25;
    if (multMatch) {
      const num = parseFloat(multMatch[1]) || 1;
      const den = parseFloat(multMatch[2]) || 1;
      if (den > 0) fps = fps * (num / den);
    }
    const timingMeta = {
      tickRate: tickMatch ? (parseFloat(tickMatch[1]) || 10000000) : 10000000,
      fps: fps || 25,
    };

    const spanRegex = /<(?:[a-zA-Z0-9]+:)?span\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?span>/gi;
    const extractTimedSpans = (html) => {
      const found = [];
      spanRegex.lastIndex = 0;
      let sm;
      while ((sm = spanRegex.exec(html)) !== null) {
        const sAttrs = sm[1];
        const bMatch = sAttrs.match(/\bbegin=["']([^"']+)["']/i);
        if (!bMatch) continue;
        const eMatch = sAttrs.match(/\bend=["']([^"']+)["']/i);
        const dMatch = sAttrs.match(/\bdur=["']([^"']+)["']/i);
        const sStart = parseTimeSeconds(bMatch[1], timingMeta);
        const sEnd = eMatch ? parseTimeSeconds(eMatch[1], timingMeta) : (dMatch ? sStart + parseTimeSeconds(dMatch[1], timingMeta) : sStart + 3.5);
        const sText = cleanSubtitleText(sm[2]);
        if (sText && sText.length >= 2) found.push({ start: sStart, end: sEnd, text: sText });
      }
      return found;
    };

    // Match <p ...>Text</p> or <tt:p ...>Text</tt:p>
    const pRegex = /<(?:[a-zA-Z0-9]+:)?p\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?p>/gi;
    let match;
    while ((match = pRegex.exec(text)) !== null) {
      const attrs = match[1];
      const rawText = match[2];

      const beginMatch = attrs.match(/\bbegin=["']([^"']+)["']/i);
      if (!beginMatch) {
        const innerSpans = extractTimedSpans(rawText);
        for (const sp of innerSpans) cues.push(sp);
        continue;
      }

      const endMatch = attrs.match(/\bend=["']([^"']+)["']/i);
      const durMatch = attrs.match(/\bdur=["']([^"']+)["']/i);

      const start = parseTimeSeconds(beginMatch[1], timingMeta);
      let end = endMatch ? parseTimeSeconds(endMatch[1], timingMeta) : (durMatch ? start + parseTimeSeconds(durMatch[1], timingMeta) : start + 3.5);
      const cueText = cleanSubtitleText(rawText);
      if (cueText && cueText.length >= 2) {
        cues.push({ start, end, text: cueText });
      }
    }

    // Fallback if TTML has timed spans outside <p>
    if (cues.length === 0) {
      cues.push(...extractTimedSpans(text));
    }

    return cues;
  }

  function parseYouTubeJson(data) {
    const cues = [];
    if (!data || !Array.isArray(data.events)) return cues;
    for (const ev of data.events) {
      if (!ev.segs || ev.segs.length === 0) continue;
      const start = (ev.tStartMs || 0) / 1000;
      const end = start + ((ev.dDurationMs || 3000) / 1000);
      const raw = ev.segs.map(s => s.utf8 || '').join('');
      const cueText = cleanSubtitleText(raw);
      if (cueText && cueText.length >= 2 && cueText !== '\n') {
        cues.push({ start, end, text: cueText });
      }
    }
    return cues;
  }

  function parseYouTubeXml(text) {
    const cues = [];
    if (!text || typeof text !== 'string') return cues;
    const textRegex = /<text\b[^>]*?\bstart=["']([^"']+)["'][^>]*?(?:\bdur=["']([^"']+)["'])?[^>]*>([\s\S]*?)<\/text>/gi;
    let match;
    while ((match = textRegex.exec(text)) !== null) {
      const start = parseFloat(match[1]) || 0;
      const dur = parseFloat(match[2]) || 3;
      const cueText = cleanSubtitleText(match[3]);
      if (cueText && cueText.length >= 2) {
        cues.push({ start, end: start + dur, text: cueText });
      }
    }
    return cues;
  }

  function detectLanguage(url, text) {
    const urlLower = (url || '').toLowerCase();
    // Explicit Turkish URL detection
    if (
      urlLower.includes('lang=tr') ||
      urlLower.includes('language=tr') ||
      urlLower.includes('language=turkish') ||
      urlLower.includes('language=tur') ||
      urlLower.includes('srclang=tr') ||
      /[._-]tur?(?:_[a-z]{2})?\.(?:vtt|ttml|dfxp|dfxp2|srt)\b/.test(urlLower)
    ) {
      return 'tr';
    }
    // Explicit English URL detection (avoid misclassifying English tracks containing loanwords like naïve/façade)
    if (
      urlLower.includes('lang=en') ||
      urlLower.includes('language=en') ||
      urlLower.includes('srclang=en') ||
      /[._-]eng?(?:_[a-z]{2})?\.(?:vtt|ttml|dfxp|dfxp2|srt)\b/.test(urlLower)
    ) {
      return 'en';
    }
    // Content-based language detection (TTML/VTT root header only)
    if (text && typeof text === 'string') {
      const head = text.slice(0, 4000).toLowerCase();
      if (
        head.includes('xml:lang="tr') ||
        head.includes("xml:lang='tr") ||
        head.includes('xml:lang="tur') ||
        head.includes("xml:lang='tur") ||
        head.includes('lang="tr') ||
        head.includes("lang='tr") ||
        head.includes('lang="tur') ||
        head.includes("lang='tur") ||
        head.includes('language: tr') ||
        head.includes('language: turkish')
      ) {
        return 'tr';
      }
      if (
        head.includes('xml:lang="en') ||
        head.includes("xml:lang='en") ||
        head.includes('lang="en') ||
        head.includes("lang='en") ||
        head.includes('language: en')
      ) {
        return 'en';
      }
      // Fallback: count Turkish-specific letters across the sample (multiple hits exclude single French/German loanwords)
      const trHits = (text.slice(0, 12000).match(/[çğıöşüÇĞİÖŞÜ]/g) || []).length;
      if (trHits >= 4) {
        return 'tr';
      }
    }
    return 'en';
  }

  // Buffer captured subtitle tracks so content.js (document_idle) NEVER misses early document_start loads
  const bufferedTracks = new Map();

  function emitCuesLoaded(lang, url, cues, isForced = false) {
    const payload = {
      from: 'ydh_interceptor',
      action: 'cues_loaded',
      lang,
      url: url || '',
      isForced: Boolean(isForced),
      cues
    };
    const key = `${lang}|${url || ''}`;
    if (bufferedTracks.size > 40) {
      const firstKey = bufferedTracks.keys().next().value;
      bufferedTracks.delete(firstKey);
    }
    bufferedTracks.set(key, payload);
    window.postMessage(payload, '*');
  }

  function processSubtitlePayload(url, rawContent, hintLang = null, isForced = false) {
    if (!rawContent) return false;
    try {
      let cues = [];
      const isString = typeof rawContent === 'string';

      if (isString && rawContent.includes('WEBVTT')) {
        cues = parseWebVTT(rawContent);
      } else if (isString && (rawContent.includes('<tt') || rawContent.includes('<p begin=') || rawContent.includes(':p begin=') || rawContent.includes('<p ') || rawContent.includes('<span begin='))) {
        cues = parseTTML(rawContent);
      } else if (isString && rawContent.includes('<transcript>')) {
        cues = parseYouTubeXml(rawContent);
      } else if (isString && rawContent.startsWith('{') && rawContent.includes('"events"')) {
        try {
          const parsed = JSON.parse(rawContent);
          cues = parseYouTubeJson(parsed);
        } catch { }
      } else if (typeof rawContent === 'object' && Array.isArray(rawContent.events)) {
        cues = parseYouTubeJson(rawContent);
      }

      if (cues && cues.length > 0) {
        const lang = hintLang || detectLanguage(url, isString ? rawContent : '');
        const forcedFlag = isForced || /forced/i.test(url || '');
        // Sort cues chronologically
        cues.sort((a, b) => a.start - b.start);
        emitCuesLoaded(lang, url, cues, forcedFlag);
        return true;
      }
    } catch (e) {
      // Non-fatal
    }
    return false;
  }

  let lastFetchedTrSubtitleUrl = '';
  let lastFetchedEnSubtitleUrl = '';

  function inspectManifestJson(obj) {
    if (!obj || typeof obj !== 'object') return;
    const candidates = [];

    function walk(o, depth, parentKey) {
      if (!o || depth > 8) return;
      if (Array.isArray(o)) {
        for (const item of o) {
          if (item && typeof item === 'object') {
            const u = item.url || item.subtitleUrl || item.timedTextUrl || item.href || item.src;
            const l = item.languageCode || item.lang || item.displayName || item.language || item.label || item.trackId;
            if (u && typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://') || u.startsWith('/'))) {
              const metaStr = `${parentKey || ''} ${item.trackType || ''} ${item.type || ''} ${item.subtype || ''} ${item.trackId || ''} ${item.displayName || ''} ${u}`;
              const isForced = Boolean(item.isForced || item.forced || item.isForcedNarrative || /forced/i.test(metaStr));
              const isSdh = Boolean(item.isSdh || /\bsdh\b|\[cc\]|closed.?caption/i.test(metaStr));
              const isDescriptive = Boolean(/\bdescriptive\b|audio.?desc|sesli.?betim/i.test(metaStr));
              const isTtmlOrVtt = /\.(dfxp2?|ttml2?|vtt)\b|format=(ttml|vtt|dfxp)/i.test(u);
              candidates.push({ url: u, lang: String(l || ''), isForced, isSdh, isDescriptive, isTtmlOrVtt });
            }
          }
          walk(item, depth + 1, parentKey);
        }
      } else if (typeof o === 'object') {
        for (const k of Object.keys(o)) {
          walk(o[k], depth + 1, k);
        }
      }
    }

    try { walk(obj, 0, ''); } catch { }
    if (candidates.length === 0) return;

    const scoreCandidate = (c) =>
      Number(c.isForced) * 100 +
      Number(c.isDescriptive) * 20 +
      Number(c.isSdh) * 5 +
      Number(!c.isTtmlOrVtt);

    candidates.sort((a, b) => scoreCandidate(a) - scoreCandidate(b));

    const fetchWithFallback = async (list, hintLang) => {
      const fetchFn = origFetch || fetch;
      for (const cand of list) {
        let fullUrl = cand.url;
        if (fullUrl.startsWith('/')) {
          try { fullUrl = new URL(fullUrl, window.location.origin).href; } catch { }
        }
        const already = hintLang === 'tr' ? lastFetchedTrSubtitleUrl : lastFetchedEnSubtitleUrl;
        if (fullUrl === already) return;
        try {
          const r = await fetchFn(fullUrl);
          if (!r || r.ok === false) continue;
          const text = await r.text();
          if (text && text.length > 50 && processSubtitlePayload(fullUrl, text, hintLang, cand.isForced)) {
            if (hintLang === 'tr') lastFetchedTrSubtitleUrl = fullUrl;
            else lastFetchedEnSubtitleUrl = fullUrl;
            return;
          }
        } catch { }
      }
    };

    const trCands = candidates.filter(c => {
      const l = c.lang.toLowerCase();
      return !c.isForced && (/^(tr|tur)([-_]|$)/.test(l) || l.includes('turk') || l.includes('türk'));
    });
    if (trCands.length > 0) fetchWithFallback(trCands, 'tr');

    const enCands = candidates.filter(c => {
      const l = c.lang.toLowerCase();
      return !c.isForced && (/^(en|eng)([-_]|$)/.test(l) || l.includes('english') || l.includes('ingilizce'));
    });
    if (enCands.length > 0) fetchWithFallback(enCands, 'en');
  }

  function isManifestUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const u = url.toLowerCase();
    return (
      u.includes('getplaybackresources') ||
      u.includes('playbackresources') ||
      u.includes('/playback/manifest') ||
      u.includes('licenseandplaybackmetadata') ||
      (u.includes('primevideo.') && (u.includes('playback') || u.includes('metadata'))) ||
      (u.includes('amazon.') && (u.includes('playback') || u.includes('metadata')))
    );
  }

  function isSubtitleUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const u = url.toLowerCase();

    // Exclude video/audio media chunks (unless clearly subtitle/timedtext related)
    if (
      (u.includes('.mp4') || u.includes('.m4s') || u.includes('.dash') || u.includes('.ts') || u.includes('.m4a') || u.includes('.m4v') || u.includes('.webm') || u.includes('.aac')) &&
      !u.includes('sub') && !u.includes('caption') && !u.includes('text') && !u.includes('ttml') && !u.includes('dfxp') && !u.includes('vtt')
    ) {
      return false;
    }

    return (
      u.includes('.vtt') ||
      u.includes('.ttml') ||
      u.includes('.dfxp') ||
      u.includes('.srt') ||
      u.includes('timedtext') ||
      u.includes('/subtitles') ||
      u.includes('/captions') ||
      u.includes('/subtitle') ||
      u.includes('/caption') ||
      u.includes('tracktype=subtitles') ||
      u.includes('format=ttml') ||
      u.includes('format=vtt') ||
      u.includes('format=dfxp') ||
      u.includes('pv-cdn.net') ||
      u.includes('aiv-cdn.net') ||
      u.includes('atv-ext') ||
      (u.includes('amazon.com') && (u.includes('subtitle') || u.includes('caption') || u.includes('timedtext') || u.includes('dfxp') || u.includes('text') || u.includes('subs'))) ||
      (u.includes('nflxvideo.net') && (u.includes('?o=') || u.includes('xml') || u.includes('vtt'))) ||
      u.includes('youtube.com/api/timedtext') ||
      (u.includes('googlevideo.com') && u.includes('subtitle')) ||
      (u.includes('dplus') && u.includes('subtitle')) ||
      (u.includes('disneyplus') && u.includes('subtitle')) ||
      (u.includes('hbomax') && u.includes('subtitle')) ||
      (u.includes('max.com') && u.includes('subtitle'))
    );
  }

  // 1. Hook window.fetch
  if (origFetch) {
    window.fetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
        if (isSubtitleUrl(url)) {
          const clone = res.clone();
          clone.text().then(text => {
            if (text) processSubtitlePayload(url, text);
          }).catch(() => { });
        } else if (isManifestUrl(url)) {
          const clone = res.clone();
          clone.json().then(obj => {
            if (obj) inspectManifestJson(obj);
          }).catch(() => { });
        }
      } catch { }
      return res;
    };
  }

  // 2. Hook XMLHttpRequest
  if (typeof window.XMLHttpRequest === 'function') {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      this._ydhUrl = url;
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        try {
          if (this._ydhUrl) {
            if (isSubtitleUrl(this._ydhUrl)) {
              const rType = this.responseType;
              if (!rType || rType === 'text') {
                if (typeof this.responseText === 'string' && this.responseText) {
                  processSubtitlePayload(this._ydhUrl, this.responseText);
                }
              } else if (rType === 'arraybuffer' && this.response) {
                const text = new TextDecoder('utf-8').decode(this.response);
                if (text) processSubtitlePayload(this._ydhUrl, text);
              } else if (rType === 'blob' && this.response instanceof Blob) {
                this.response.text().then(text => {
                  if (text) processSubtitlePayload(this._ydhUrl, text);
                }).catch(() => { });
              } else if (typeof this.response === 'string' && this.response) {
                processSubtitlePayload(this._ydhUrl, this.response);
              }
            } else if (isManifestUrl(this._ydhUrl)) {
              try {
                const text = typeof this.responseText === 'string' ? this.responseText : (typeof this.response === 'string' ? this.response : '');
                if (text) {
                  const obj = JSON.parse(text);
                  inspectManifestJson(obj);
                }
              } catch { }
            }
          }
        } catch { }
      });
      return origSend.apply(this, arguments);
    };
  }

  // Listen for direct cue load, handshake replay, and SPA reset requests from content.js
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.from !== 'ydh_content') return;
    if (e.data.action === 'parse_direct') {
      if (e.data.url && e.data.content) {
        processSubtitlePayload(e.data.url, e.data.content);
      }
    } else if (e.data.action === 'interceptor_ready') {
      for (const payload of bufferedTracks.values()) {
        window.postMessage(payload, '*');
      }
    } else if (e.data.action === 'reset_tracks') {
      bufferedTracks.clear();
      lastFetchedTrSubtitleUrl = '';
      lastFetchedEnSubtitleUrl = '';
    }
  });

  // 3. Block Prime Video's default 'A' (Audio & Subtitles tray) shortcut in MAIN world
  function isInputActive(target) {
    const activeEl = document.activeElement;
    const t = target || activeEl;
    if (!t) return false;
    const tag = (t.tagName || '').toUpperCase();
    const activeTag = (activeEl?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || t.isContentEditable) return true;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeEl?.isContentEditable) return true;
    if (t.closest?.('input, textarea, [contenteditable="true"], [role="textbox"], [role="searchbox"], #ydh-tooltip')) return true;
    if (activeEl?.closest?.('input, textarea, [contenteditable="true"], [role="textbox"], [role="searchbox"], #ydh-tooltip')) return true;
    return false;
  }

  let lastInterceptionPostTime = 0;

  function handleNavKeyInMainWorld(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (isInputActive(e.target || document.activeElement)) return;

    let key = (e.key || '').toLowerCase();
    if (!key) {
      if (e.code === 'KeyA') key = 'a';
      else if (e.code === 'KeyD') key = 'd';
      else if (e.code === 'KeyS') key = 's';
      else if (e.code === 'KeyW') key = 'w';
    }

    if (key === 'a' || key === 'd' || key === 's' || key === 'w') {
      const hasVideo = document.querySelector('video') || document.getElementById('movie_player')?.querySelector('video');
      if (hasVideo) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        // Forward to content.js on keydown so it executes the jump!
        if (e.type === 'keydown') {
          const now = Date.now();
          if (now - lastInterceptionPostTime > 80) {
            lastInterceptionPostTime = now;
            window.postMessage({ from: 'ydh_interceptor', action: 'nav_key', key }, '*');
          }
        }
      }
    }
  }

  window.addEventListener('keydown', handleNavKeyInMainWorld, true);
  window.addEventListener('keypress', handleNavKeyInMainWorld, true);
  window.addEventListener('keyup', handleNavKeyInMainWorld, true);
})();
