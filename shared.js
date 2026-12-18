// ---- shared helpers ----
function kv(name) {
    const open = () => new Promise((res, rej) => {
        const r = indexedDB.open(name, 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error)
    });
    return {
        async get(k) {
            const db = await open();
            return new Promise((res, rej) => {
                const r = db.transaction('kv').objectStore('kv').get(k);
                r.onsuccess = () => res(r.result);
                r.onerror = () => rej(r.error)
            })
        },
        async set(k, v) {
            const db = await open();
            return new Promise((res, rej) => {
                const t = db.transaction('kv', 'readwrite');
                t.objectStore('kv').put(v, k);
                t.oncomplete = () => res();
                t.onerror = () => rej(t.error)
            })
        }
    }
}

function parseCSV(t) {
    const out = [];
    let r = [], f = '', q = false;
    for (let i = 0; i < t.length; i++) {
        const c = t[i];
        if (q) {
            if (c == '"') {
                if (t[i + 1] == '"') {
                    f += '"';
                    i++
                } else q = false
            } else f += c
        } else if (c == '"') q = true;
        else if (c == ',') {
            r.push(f);
            f = ''
        } else if (c == '\n') {
            r.push(f);
            out.push(r);
            r = [];
            f = ''
        } else if (c != '\r') f += c
    }
    if (f || r.length) {
        r.push(f);
        out.push(r)
    }
    return out
}

// ---- helpers shared by rules.js, length.js and oy.js (kept in one object so they cannot clash with names on other pages) ----
const Shared = (() => {
    // Creates an element with an optional class and text.
    function el(tag, cls, txt) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (txt != null) e.textContent = txt;
        return e
    }

    // Search key for Yiddish words with all vowel and letter marks removed (ligatures spelled out; spaces, hyphens, brackets and … ignored).
    const norm = s => (s || '').normalize('NFD').replace(/[\u0591-\u05C7]/g, '').replace(/\u05F0/g, 'וו').replace(/\u05F1/g, 'וי').replace(/\u05F2/g, 'יי').replace(/[\s\-()…]/g, '').toLowerCase();

    // Downloads a sheet tab as text. Gives up after `ms` (default 15 s) so a blocked connection cannot hang the page.
    async function fetchSheet(url, ms) {
        const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms || 15000);
        try {
            const res = await fetch(url, {signal: ctl.signal});
            if (!res.ok) throw new Error(res.status);
            const text = await res.text();
            if (text.trim().startsWith('<')) throw new Error('Sheet is not public');
            return text
        } finally {
            clearTimeout(timer)
        }
    }

    // Opens an empty pop-up with a title and close button (X, Escape, or a tap outside) inside host; returns its box.
    function modal(host, title) {
        const ov = el('div', 'ov'), box = el('div', 'modal'), h = el('h3');
        // A tool's section is hidden while it has nothing to show, and a pop-up inside it would be hidden too,
        // so pop-ups go on the page itself, with the tool's colors carried over.
        const tool = host.closest && host.closest('#app-l, #app-o');
        if (tool) {
            ov.classList.add(tool.id === 'app-l' ? 'src-l' : 'src-o');
            host = document.body
        }
        h.dir = 'auto';
        h.textContent = title;
        const x = el('button', 'x', '×');
        x.type = 'button';
        x.setAttribute('aria-label', 'Close');
        const esc = e => {
            if (e.key === 'Escape') close()
        }, close = () => {
            ov.remove();
            document.removeEventListener('keydown', esc)
        };
        x.onclick = close;
        ov.addEventListener('click', e => {
            if (e.target === ov) close()
        });
        document.addEventListener('keydown', esc);
        box.append(x, h);
        ov.append(box);
        host.append(ov);
        box.close = close;   // lets the caller close the pop-up itself (for example from a button inside it)
        return box
    }

    // ---- search keys used by both tools (moved here from length.js) ----
    // Search key for Yiddish words: keeps the vowel marks and letter marks (פ vs פּ, ב vs בּ, ש vs שׂ, אַ vs אָ),
    // but treats the ligatures as their spelled-out letters (װ = וו, ױ = וי, ײ = יי). Punctuation and spaces are ignored.
    // The exceptions: וּ (shuruk) counts as ו, יִ (hiriq) counts as י, and פֿ and בֿ (with rafe) count as פ and ב.
    const searchKey = s => (s || '').normalize('NFD').replace(/(ו)\u05BC/g, '$1').replace(/(י)\u05B4/g, '$1').replace(/([בפ])\u05BF/g, '$1').replace(/\u05F0/g, 'וו').replace(/\u05F1/g, 'וי').replace(/\u05F2/g, 'יי').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
    // Partial match, but a typed letter never matches a longer version of itself:
    // ב must not match בּ or בֿ, ש must not match שׂ, א must not match אַ. So the match may not end just before a mark.
    function findAt(s, q) {
        for (let p = s.indexOf(q); p >= 0; p = s.indexOf(q, p + 1))
            if (!/[\u0591-\u05C7]/.test(s[p + q.length] || '')) return p;
        return -1
    }

    // Adds the search key ng (gloss) to a row, with all vowel and letter marks removed; returns the row.
    function addKeys(r) {
        r.ng = norm(r.gloss);
        return r
    }

    // Search results: the items whose key contains q, best first (exact match, then starts with q, then contains q; shorter keys first).
    // keyOf(item) gives the text to look in; find(key, q) can replace the default indexOf.
    // With exact = true, only the items whose key equals q are returned.
    function rankMatches(items, q, keyOf, find, exact) {
        const m = [];
        for (const it of items) {
            const s = keyOf(it);
            if (!s) continue;
            if (exact) {
                if (s === q) m.push([0, s.length, it]);
                continue
            }
            const p = find ? find(s, q) : s.indexOf(q);
            if (p < 0) continue;
            m.push([s === q ? 0 : p === 0 ? 1 : 2, s.length, it])
        }
        m.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        return m.map(x => x[2])
    }

    // Shows the next page of results (cards for items[shown .. shown+page)) and updates the "Show more" button.
    // Returns the new number of items shown.
    function showMore(results, moreBtn, items, shown, page, card) {
        const frag = document.createDocumentFragment();
        for (const x of items.slice(shown, shown + page)) frag.append(card(x));
        shown = Math.min(shown + page, items.length);
        results.append(frag);
        moreBtn.hidden = shown >= items.length;
        moreBtn.textContent = `Show more (${items.length - shown} left)`;
        return shown
    }

    // Saves text as a .json file. With share=true, tries the phone's share sheet first (Save to Files, AirDrop, ...);
    // otherwise, or if sharing is not available, it downloads the file. Returns false if the person cancelled the share sheet.
    async function saveJSON(name, text, share) {
        const file = new File([text], name, {type: 'application/json'});
        if (share) {
            try {
                if (navigator.canShare && navigator.canShare({files: [file]})) {
                    await navigator.share({files: [file]});
                    return true
                }
            } catch (e) {
                if (e.name === 'AbortError') return false
            }
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(file);
        a.download = name;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        return true
    }

    return {el, norm, searchKey, findAt, addKeys, rankMatches, showMore, fetchSheet, modal, saveJSON}
})();

// ---- Yiddish Dialect Dictionary: Central and Hasidic sections, fetched on demand. Shared.dictBlock(word) returns the button and its results area. ----
Shared.dictBlock = (() => {
    const {el} = Shared;
    const YDD = 'https://yiddish-dialect-dictionary.github.io/Yiddish-Dialect-Dictionary/';
    const YDD_WANT = {CENTRAL: 'Central', HASIDIC: 'Hasidic', NORTHEASTERN: 'Northeastern', SOUTHEASTERN: 'Southeastern'};
    const yddCache = new Map();   // word -> {url, sections} | null (not found)

    (function () {
        const st = document.createElement('style');
        st.textContent = `
.ydd{margin-top:0}
.ydd-msg{margin:8px 0 0;opacity:.75;font-size:.92em}
.ydd-body{margin-top:8px}
.ydd details{border:1px solid var(--line);border-radius:8px;margin:6px 0;padding:0 10px}
.ydd summary{cursor:pointer;padding:8px 0;font-weight:600}
.ydd details.ydd-empty summary{cursor:default;opacity:.55;font-weight:400;list-style:none}
.ydd details.ydd-empty summary::-webkit-details-marker{display:none}
.ydd .ydd-sub{margin:10px 0 2px;font-weight:600;opacity:.8}
.ydd .ydd-p{margin:4px 0;white-space:pre-line}
.ydd .ydd-in{padding:0 0 8px}
.ydd .ydd-src{display:inline-block;margin-top:6px;font-size:.9em}
.ydd .ydd-ent{margin-top:16px}
.ydd .ydd-hd{font-weight:700;margin:0 0 2px}
.ydd .ydd-title{margin:0 0 4px;font-size:16px;line-height:1.3;color:var(--acc)}
.ydd .ydd-credit{margin:8px 0 0;font-size:12px;color:var(--mut)}
.ydd .ydd-credit a{color:var(--acc)}
.ydd .ydd-hw{font-size:1.1em}
.ydd .ydd-gl{font-weight:400;opacity:.8}
.ydd .ydd-oth{margin:16px 0 4px;font-weight:700}
.ydd .ydd-more{margin-top:8px}`;
        document.head.appendChild(st)
    })();

    // Spellings to try as the entry's address: as stored, decomposed, with the ligatures spelled out, and with them joined.
    function yddCandidates(word) {
        const w = (word || '').replace(/\(.*?\)/g, '').trim();
        const out = [w, w.normalize('NFD'), w.replace(/\u05F0/g, 'וו').replace(/\u05F1/g, 'וי').replace(/\u05F2/g, 'יי'),
            w.replace(/וו/g, '\u05F0').replace(/וי/g, '\u05F1').replace(/יי/g, '\u05F2')];
        return [...new Set(out.filter(Boolean))]
    }

    // Walk the page in document order and flatten it into headings and text blocks (nothing from the page is inserted as HTML).
    function yddTokens(node, out) {
        if (node.nodeType === 3) {
            const t = node.textContent.replace(/\s+/g, ' ').trim();
            if (t) out.push({t: 'p', s: t});
            return
        }
        if (node.nodeType !== 1) return;
        const tag = node.tagName.toLowerCase();
        if (/^(script|style|nav|header|footer|noscript)$/.test(tag)) return;
        if (/^h[1-6]$/.test(tag)) {
            out.push({t: tag, s: node.textContent.replace(/\s+/g, ' ').trim()});
            return
        }
        if (node.querySelector('h1,h2,h3,h4,h5,h6,p,div,li,section,article,blockquote,table,tr')) {
            for (const ch of node.childNodes) yddTokens(ch, out);
            return
        }
        const clone = node.cloneNode(true);
        clone.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
        const s = clone.textContent.replace(/[ \t\r\f]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
        if (s) out.push({t: 'p', s})
    }

    function yddParse(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html'), toks = [];
        yddTokens(doc.body, toks);
        // Some entries have no region headings at all (only other regions such as ISRAEL, or just a cross-reference like "קער > קערן 1").
        // They are still real entries, so any page of the dictionary counts; only a page that is not one of its pages is rejected.
        if (!/Yiddish Dialect Dictionary/i.test(doc.title || '')) return null;
        const secs = {};
        let cur = null;
        for (const t of toks) {
            if (t.t === 'h2') {
                const k = t.s.toUpperCase();
                cur = YDD_WANT[k] ? (secs[k] = secs[k] || []) : null;
                continue
            }
            if (!cur || /^Yiddish Dialect Dictionary\s*·/.test(t.s)) continue;
            cur.push(t)
        }
        return Object.keys(YDD_WANT).map(k => ({name: YDD_WANT[k], items: secs[k] || []}))
    }

    // The dictionary's search index lists every headword, including homographs told apart by a number (שול 1, שול 2)
    // or a Roman numeral (אַשכּנז II), so a word can be matched to all of its entries. It is cached for a week.
    const YDD_ORIGIN = 'https://yiddish-dialect-dictionary.github.io/';
    const ydd_kv = kv('ydd');
    let yddIndexP = null;

    function yddLoadIndex() {
        if (!yddIndexP) yddIndexP = (async () => {
            try {
                const c = await ydd_kv.get('index-v1');
                if (c && c.rows && Date.now() - c.t < 7 * 864e5) return c.rows
            } catch (e) {
            }
            const res = await fetch(`${YDD}search-index.json`);
            if (!res.ok) throw new Error('index');
            const rows = (await res.json()).map(r => [String(r.hw || ''), r.gl || '', r.url || '']);
            try {
                await ydd_kv.set('index-v1', {t: Date.now(), rows})
            } catch (e) {
            }
            return rows
        })().catch(() => {
            yddIndexP = null;   // try again next time
            return null
        });
        return yddIndexP
    }

    const yddCanon = s => (s || '').normalize('NFD').replace(/\u05F0/g, 'וו').replace(/\u05F1/g, 'וי').replace(/\u05F2/g, 'יי').replace(/\s+/g, ' ').trim();
    const YDD_ROMAN = {I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10};

    // Every headword that is this word, with or without a trailing number, in order (plain first, then 1, 2, 3 …).
    function yddEntriesFor(rows, word) {
        const want = new Set(yddCandidates(word).map(yddCanon)), out = [];
        for (const [hw, gl, url] of rows) {
            const h = hw.trim(), m = /^(.*\S)\s+(\d+|[IVX]+)$/.exec(h);
            const base = m ? m[1] : h, n = m ? (/^\d+$/.test(m[2]) ? +m[2] : YDD_ROMAN[m[2]] || 99) : 0;
            if (url && want.has(yddCanon(base))) out.push({hw: h, gl, url: new URL(url, YDD_ORIGIN).href, n})
        }
        return out.sort((x, y) => x.n - y.n)
    }

    async function yddFetchEntry(url) {
        const res = await fetch(url);
        if (!res.ok) return null;
        const secs = yddParse(await res.text());
        return secs ? {url, sections: secs} : null
    }

    async function yddLookup(word) {
        if (yddCache.has(word)) return yddCache.get(word);
        let entries = [];
        const rows = await yddLoadIndex();   // null if it cannot be loaded: then the address is guessed, as before
        if (rows) {
            const found = yddEntriesFor(rows, word);
            try {
                entries = (await Promise.all(found.map(async f => {
                    const e = await yddFetchEntry(f.url);
                    return e && {...e, hw: f.hw, gl: f.gl}
                }))).filter(Boolean)
            } catch (e) {
                throw new Error('offline')
            }
        }
        if (!entries.length) {   // not in the index (or no index): try the word itself as the address
            for (const cand of yddCandidates(word)) {
                let e;
                try {
                    e = await yddFetchEntry(`${YDD}entry/${encodeURIComponent(cand)}/`)
                } catch (err) {
                    throw new Error('offline')
                }
                if (e) {
                    entries = [{...e, hw: cand, gl: ''}];
                    break
                }
            }
        }
        const hit = entries.length ? {entries} : null;
        if (rows) yddCache.set(word, hit);   // an answer found without the index might miss numbered entries, so it is not kept
        return hit
    }

    // Headwords that merely contain the word (the exact entries are left out). Prefix matches come first, then shorter words.
    // Marks are compared as in the exact lookup (so פּ and פֿ differ); ligatures and diacritic-free letters are not folded further.
    const YDD_MARKS = /[\u0591-\u05C7]/g;
    async function yddPartial(word) {
        const rows = await yddLoadIndex();
        const q = yddCanon((word || '').replace(/\(.*?\)/g, ''));
        if (!rows || q.replace(YDD_MARKS, '').length < 2) return [];
        const exact = new Set(yddCandidates(word).map(yddCanon)), out = [];
        for (const [hw, gl, url] of rows) {
            const h = hw.trim(), m = /^(.*\S)\s+(\d+|[IVX]+)$/.exec(h), base = yddCanon(m ? m[1] : h);
            if (!url || exact.has(base) || !base.includes(q)) continue;
            out.push({hw: h, gl, url: new URL(url, YDD_ORIGIN).href, rank: base.startsWith(q) ? 0 : 1, len: base.length})
        }
        return out.sort((a, b) => a.rank - b.rank || a.len - b.len || a.hw.localeCompare(b.hw))
    }

    // The list of other entries: each opens like a section and fetches its dialect data only when first opened.
    function yddRenderPartial(box, list, word) {
        const PAGE = 15;
        box.append(el('div', 'ydd-oth', `Other entries containing “${word}” (${list.length})`));
        const host = el('div'), more = el('button', 'ydd-more helpbtn', '');
        more.type = 'button';
        let shown = 0;

        function add() {
            for (const f of list.slice(shown, shown + PAGE)) {
                const d = el('details'), sm = el('summary'), w = el('span', 'ydd-hw', f.hw), inner = el('div', 'ydd-in');
                w.dir = 'rtl';
                w.lang = 'yi';
                sm.append(w);
                if (f.gl) {
                    const g = el('span', 'ydd-gl', ' — ' + f.gl);
                    g.dir = 'ltr';
                    sm.append(g)
                }
                d.append(sm, inner);
                let loaded = false;
                d.addEventListener('toggle', async () => {
                    if (!d.open || loaded) return;
                    loaded = true;
                    inner.append(el('p', 'ydd-msg', 'Loading…'));
                    try {
                        const e = await yddFetchEntry(f.url);
                        inner.innerHTML = '';
                        if (e) yddRender(inner, {entries: [{...e, hw: f.hw, gl: f.gl}]}, false);
                        else inner.append(el('p', 'ydd-msg', 'This entry could not be read.'))
                    } catch (err) {
                        loaded = false;   // offline: opening it again tries again
                        inner.innerHTML = '';
                        inner.append(el('p', 'ydd-msg', 'Could not reach the Yiddish Dialect Dictionary.'))
                    }
                });
                host.append(d)
            }
            shown = Math.min(list.length, shown + PAGE);
            more.hidden = shown >= list.length;
            more.textContent = `Show more (${list.length - shown} left)`
        }

        more.onclick = add;
        box.append(host, more);
        add()
    }

    // Each entry is headed with its name (and gloss), so it is clear what is being listed and homographs can be told apart.
    // headed = false leaves the heading out where the entry's name is already shown (the opened items of the other-entries list).
    function yddRender(box, hit, headed = true) {
        box.innerHTML = '';
        const many = hit.entries.length > 1;
        for (const e of hit.entries) {
            const host = many ? el('div', 'ydd-ent') : box;
            if (headed) {
                const h = el('div', 'ydd-hd'), w = el('span', 'ydd-hw', e.hw);
                w.dir = 'rtl';
                w.lang = 'yi';
                h.append(w);
                if (e.gl) {
                    const g = el('span', 'ydd-gl', ' — ' + e.gl);
                    g.dir = 'ltr';
                    h.append(g)
                }
                host.append(h)
            }
            if (many) box.append(host);
            for (const sec of e.sections) {
                const d = el('details'), sm = el('summary', null, sec.items.length ? sec.name : `${sec.name} — no entries`);
                d.append(sm);
                if (!sec.items.length) {
                    d.className = 'ydd-empty';
                    sm.addEventListener('click', ev => ev.preventDefault())
                } else {
                    const inner = el('div', 'ydd-in');
                    inner.dir = 'rtl';   // the entries are Yiddish: right-to-left and right-aligned (the section names above stay left-to-right)
                    for (const it of sec.items) {
                        const n = el('div', it.t === 'p' ? 'ydd-p' : 'ydd-sub', it.s);
                        n.dir = 'rtl';
                        n.lang = 'yi';
                        inner.append(n)
                    }
                    d.append(inner)
                }
                host.append(d)
            }
            if (e.sections.every(sec => !sec.items.length))
                host.append(el('p', 'ydd-msg', 'This entry has no Central, Hasidic, Northeastern, or Southeastern data. It may have other data, or a cross-reference to another entry, on the Yiddish Dialect Dictionary itself.'));
            const a = el('a', 'ydd-src', 'Open this entry on the Yiddish Dialect Dictionary ↗');
            a.href = e.url;
            a.target = '_blank';
            a.rel = 'noopener';
            host.append(a)
        }
    }

    function dictBlock(word) {
        const wrap = el('div', 'ydd src-d'), head = el('h2', 'ydd-title', 'Yiddish Dialect Dictionary'), body = el('div', 'ydd-body');
        // Short scope note: the entry pages also hold other regions (e.g. Israel), which are not shown here. The full credit is in the card at the top.
        const note = el('p', 'ydd-credit', 'Showing Central, Hasidic, Northeastern, and Southeastern data only.');
        wrap.append(head, body, note);

        // Runs by itself once the word has stood still for a moment (so typing does not fetch on every keystroke).
        async function run() {
            body.innerHTML = '';
            body.append(el('p', 'ydd-msg', 'Checking the dictionary…'));
            try {
                const hit = await yddLookup(word);
                const exactOnly = document.getElementById('exact');   // the search box's "Exact matches only" box also governs this list
                const part = exactOnly && exactOnly.checked ? [] : await yddPartial(word);
                body.innerHTML = '';
                if (hit) yddRender(body, hit);
                else body.append(el('p', 'ydd-msg', part.length ? 'No entry for exactly this word in the Yiddish Dialect Dictionary.' : 'No entry for this word in the Yiddish Dialect Dictionary.'));
                if (part.length) yddRenderPartial(body, part, word)
            } catch (e) {
                body.innerHTML = '';
                const retry = el('button', 'ydd-btn helpbtn', 'Try again');
                retry.type = 'button';
                retry.onclick = run;
                body.append(el('p', 'ydd-msg', 'Could not reach the Yiddish Dialect Dictionary. Check your connection and try again.'), retry)
            }
        }

        body.append(el('p', 'ydd-msg', 'Checking the dictionary…'));
        setTimeout(() => {
            if (wrap.isConnected) run()   // skip it if the word has already changed and this block was replaced
        }, 500);
        return wrap
    }

    return dictBlock
})();

// ---- Yiddish typing mode (Yiddish Klal layout), shared by both tools: type ~ to toggle, ~~ for a literal ~
// Maps physical keys (event.code) to [plain, shift, option, shift+option]; other keys type normally.
const YK_MAP = {
    KeyA: ['אַ', 'א'],
    KeyS: ['ס', 'ת'],
    KeyD: ['ד', 'דזש'],
    KeyF: ['פֿ', 'ף'],
    KeyG: ['ג', 'דזש'],
    KeyH: ['ה', 'ח'],
    KeyJ: ['ײ', 'דזש'],
    KeyK: ['ק', 'כּ'],
    KeyL: ['ל', 'ל'],
    KeyQ: ['ק', 'כּ'],
    KeyW: ['ש', 'שׂ'],
    KeyE: ['ע', 'ײ'],
    KeyR: ['ר', 'טש'],
    KeyT: ['ט', 'תּ', 'תֿ'],
    KeyY: ['ײַ', 'ױ'],
    KeyU: ['ו', 'וּ'],
    KeyI: ['י', 'יִ'],
    KeyO: ['אָ', 'ױ'],
    KeyP: ['פּ', 'פ'],
    KeyZ: ['ז', 'זש'],
    KeyX: ['כ', 'ך', 'כֿ'],
    KeyC: ['צ', 'ץ'],
    KeyV: ['װ', 'בֿ'],
    KeyB: ['ב', 'בּ'],
    KeyN: ['נ', 'ן'],
    KeyM: ['מ', 'ם'],
    Minus: ['־', '-', '–', '—'],
    Equal: ['=', '+', '⸗'],
    BracketLeft: ['[', '„', '{', '’'],
    BracketRight: [']', '“', '}', '”'],
    Backslash: ['\\', '|', '׳', '״'],
    Quote: ["'", '"', '′', '″'],
    Semicolon: [';', ':', '…']
};

const YT = (() => {
    let on = false, lastTilde = false;
    const pairs = [], listeners = [];
    try {
        const v = localStorage.getItem('yiddishTyping');
        on = v !== null ? v === '1' : (localStorage.getItem('lokshnYiddishTyping') === '1' || localStorage.getItem('oyYiddishTyping') === '1')
    } catch (e) {
    }

    function paint() {
        for (const [inp, b] of pairs) {
            b.textContent = on ? 'א' : 'A';
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', on);
            inp.classList.toggle('yid-on', on)
        }
        for (const f of listeners.slice()) f(on)
    }

    function set(v) {
        on = v;
        try {
            localStorage.setItem('yiddishTyping', v ? '1' : '0')
        } catch (e) {
        }
        paint()
    }

    function insert(inp, text) {
        let ok = false;
        try {
            ok = document.execCommand('insertText', false, text)
        } catch (e) {
        }
        if (!ok) {
            const a = inp.selectionStart == null ? inp.value.length : inp.selectionStart,
                b = inp.selectionEnd == null ? a : inp.selectionEnd;
            inp.setRangeText(text, a, b, 'end');
            inp.dispatchEvent(new Event('input', {bubbles: true}))
        }
    }

    // The keydown handler: ~ toggles Yiddish typing (~~ types a literal ~); with it on, keys type the Yiddish letters.
    function key(e) {
        if (e.isComposing || e.ctrlKey || e.metaKey) return;
        if (e.key === '~') {
            e.preventDefault();
            if (e.repeat) return;
            if (lastTilde) {
                lastTilde = false;
                set(!on);
                insert(e.target, '~')
            } else {
                lastTilde = true;
                set(!on)
            }
            return
        }
        if (['Shift', 'Alt', 'Control', 'Meta', 'CapsLock'].includes(e.key)) return;
        lastTilde = false;
        if (!on || e.getModifierState('CapsLock')) return;
        const m = YK_MAP[e.code];
        if (!m) return;
        const out = e.altKey ? (e.shiftKey ? m[3] : m[2]) : (e.shiftKey ? m[1] : m[0]);
        if (!out) return;
        e.preventDefault();
        insert(e.target, out)
    }

    function attach(inp, btn) {
        pairs.push([inp, btn]);
        inp.addEventListener('keydown', key);
        btn.addEventListener('mousedown', e => e.preventDefault());
        btn.addEventListener('click', () => {
            set(!on);
            inp.focus()
        });
        paint()
    }

    // Calls f(on) whenever Yiddish typing is switched on or off; returns a function that stops the calls.
    function onChange(f) {
        listeners.push(f);
        return () => {
            const i = listeners.indexOf(f);
            if (i >= 0) listeners.splice(i, 1)
        }
    }

    return {attach, key, onChange, set, get: () => on}
})();

// ---- The one search box. It lives in index.html (#qwrap). ----
const QBar = (() => {
    const wrap = document.getElementById('qwrap'), input = document.getElementById('q');
    YT.attach(input, document.getElementById('yid-toggle'));
    // "Exact matches only": changing it repeats the current search (a fake input event reaches both tools and the page layout).
    const exactBox = document.getElementById('exact');
    exactBox.addEventListener('change', () => {
        if (input.value.trim()) input.dispatchEvent(new Event('input', {bubbles: true}))
    });
    // A tool calls this when it opens a tab with no search (tables, footnotes, groups, pairs: h = true) or goes back to its search tab.
    return {wrap, input, exact: () => exactBox.checked, hide: (m, h) => Route.refView(m, h)}
})();

// ---- Keyboard layout viewer: a picture of the Yiddish Klal layout drawn straight from YK_MAP, so it cannot drift out of sync with what the keys type.
// Shift and Alt/Option can be toggled on the screen (or held on a real keyboard while it is open); tapping a key types its letter into the search box.
const Kbd = (() => {
    const ROWS = [
        ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal'],
        ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash'],
        ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'],
        ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM']
    ];
    const INDENT = ['0', '3%', '6%', '10%'];
    // Standard US layout for the non-letter keys: [plain, shift].
    const PUNCT = {
        Minus: ['-', '_'], Equal: ['=', '+'], BracketLeft: ['[', '{'], BracketRight: [']', '}'],
        Backslash: ['\\', '|'], Semicolon: [';', ':'], Quote: ["'", '"']
    };
    const SHIFT_DIGITS = ')!@#$%^&*(';
    let shift = false, alt = false;

    const latinLabel = code => code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) : (PUNCT[code] || [''])[0];

    // What a key types with the current Shift/Alt: {text, yid}. With Yiddish typing off it is the standard English layout;
    // with it on, keys with no Yiddish entry type plain Latin, exactly as YT.key lets them through.
    function output(code) {
        if (YT.get()) {
            const m = YK_MAP[code], out = m && m[(alt ? 2 : 0) + (shift ? 1 : 0)];
            if (out) return {text: out, yid: true};
            if (alt) return {text: '', yid: false}
        }
        if (code.startsWith('Key')) {
            const c = code.slice(3);
            return {text: shift ? c : c.toLowerCase(), yid: false}
        }
        if (code.startsWith('Digit')) {
            const d = Number(code.slice(5));
            return {text: shift ? SHIFT_DIGITS[d] : String(d), yid: false}
        }
        const p = PUNCT[code];
        return {text: p ? p[shift ? 1 : 0] : '', yid: false}
    }

    // Opens the viewer. Its own text box mirrors `target` (the search box), so typing works while the pop-up covers the real one.
    function open(target) {
        const {el} = Shared, fine = matchMedia('(pointer:fine)').matches;
        shift = alt = false;
        const box = Shared.modal(document.body, 'Yiddish keyboard layout'), title = box.querySelector('h3');
        box.classList.add('kb-panel');

        const intro = el('p', 'kb-note');
        intro.innerHTML = 'Turn Yiddish typing on with the <b>A / א</b> button next to the search box, or by typing <b>~</b> (type <b>~~</b> for a literal ~). Caps Lock types plain Latin. With Yiddish typing on, each key shows the Yiddish letter it types (the small letter is the key itself); with it off, you see the standard English keyboard.';

        const btn = (cls, txt) => {
            const b = el('button', cls, txt);
            b.type = 'button';
            return b
        };
        const mods = el('div', 'kb-mods'), shiftB = btn('kb-mod', 'Shift'), altB = btn('kb-mod', 'Alt / Option'), yidB = btn('kb-mod kb-yid');
        mods.append(shiftB, altB, yidB);

        const rows = el('div', 'kb-rows');
        ROWS.forEach((codes, i) => {
            const row = el('div', 'kb-row');
            row.style.paddingLeft = INDENT[i];
            for (const code of codes) {
                const k = btn('kb-key'), latin = el('span', 'kb-latin', latinLabel(code)), glyph = el('span', 'kb-glyph');
                k.dataset.code = code;
                k.append(latin, glyph);
                row.append(k)
            }
            rows.append(row)
        });

        const note = el('p', 'kb-note', 'Type with your keyboard or tap the keys. This box is the same as the search box.');
        const prev = el('div', 'kb-preview-row'), kbIn = el('input'), bsB = btn('kb-small', '⌫'), doneB = btn('kb-small', 'Done');
        kbIn.type = 'text';
        kbIn.dir = 'auto';
        kbIn.lang = 'yi';
        kbIn.placeholder = 'Search a Yiddish word…';
        kbIn.autocapitalize = 'off';
        kbIn.spellcheck = false;
        kbIn.setAttribute('autocorrect', 'off');
        kbIn.setAttribute('aria-label', 'Search text');
        bsB.setAttribute('aria-label', 'Backspace');
        kbIn.value = target.value;
        prev.append(kbIn, bsB, doneB);
        box.append(intro, mods, rows, note, prev);

        function render() {
            if (!box.isConnected) {
                off();
                document.removeEventListener('keydown', onMod);
                document.removeEventListener('keyup', onMod);
                return
            }
            const on = YT.get();
            shiftB.setAttribute('aria-pressed', String(shift));
            altB.setAttribute('aria-pressed', String(alt && on));
            altB.disabled = !on;
            yidB.textContent = 'Yiddish typing: ' + (on ? 'on' : 'off');
            yidB.setAttribute('aria-pressed', String(on));
            rows.classList.toggle('latin', !on);
            title.textContent = (on ? 'Yiddish' : 'English') + ' keyboard layout';
            for (const k of rows.querySelectorAll('.kb-key')) {
                const o = output(k.dataset.code), g = k.querySelector('.kb-glyph');
                g.textContent = o.text;
                g.dir = on ? 'rtl' : 'ltr';
                g.lang = on ? 'yi' : 'en';
                k.classList.toggle('dim', on && !o.yid);
                k.classList.toggle('empty', !o.text);
                k.dataset.out = o.text
            }
        }

        // holding Shift / Alt on a real keyboard switches the picture to match
        function onMod(e) {
            if (!box.isConnected) return render();
            if (e.key === 'Shift' || e.key === 'Alt') {
                shift = e.shiftKey;
                alt = e.altKey;
                render()
            }
        }

        const off = YT.onChange(render);
        document.addEventListener('keydown', onMod);
        document.addEventListener('keyup', onMod);

        const range = () => {
            const a = kbIn.selectionStart == null ? kbIn.value.length : kbIn.selectionStart;
            return [a, kbIn.selectionEnd == null ? a : kbIn.selectionEnd]
        };
        const changed = () => {
            kbIn.dispatchEvent(new Event('input', {bubbles: true}));
            if (fine) kbIn.focus()
        };
        const done = () => {
            box.close();
            if (fine) target.focus()
        };

        kbIn.addEventListener('input', () => {   // feeds the real search box
            target.value = kbIn.value;
            target.dispatchEvent(new Event('input', {bubbles: true}))
        });
        kbIn.addEventListener('keydown', YT.key);   // the same Yiddish typing as the search box
        kbIn.addEventListener('keydown', e => {
            if (e.key === 'Enter') done()
        });
        rows.addEventListener('click', e => {
            const k = e.target.closest('.kb-key');
            if (!k || !k.dataset.out) return;
            const [a, b] = range();
            kbIn.setRangeText(k.dataset.out, a, b, 'end');
            changed()
        });
        bsB.addEventListener('click', () => {
            const [a, b] = range();
            if (a !== b) kbIn.setRangeText('', a, b, 'end');
            else if (a > 0) kbIn.setRangeText('', a - 1, a, 'end');
            changed()
        });
        doneB.addEventListener('click', done);
        shiftB.addEventListener('click', () => {
            shift = !shift;
            render()
        });
        altB.addEventListener('click', () => {
            alt = !alt;
            render()
        });
        yidB.addEventListener('click', () => {
            YT.set(!YT.get());
            if (fine) kbIn.focus()
        });

        render();
        // On a computer, start typing straight away; on a phone, don't pop up the system keyboard.
        if (fine) {
            kbIn.focus();
            kbIn.setSelectionRange(kbIn.value.length, kbIn.value.length)
        }
    }

    document.getElementById('kb-open').addEventListener('click', () => open(QBar.input));
    return {open}
})();

// ---- One search, two databases. Typing a word searches both the vowel-length data and the ױ data; this page shows whichever has matches. ----
// Each tool reports its match count here (Route.report). When neither has a match, the page offers the rule finder and the Yiddish Dialect Dictionary.
const Route = (() => {
    const H = document.documentElement, $ = id => document.getElementById(id), el = Shared.el;
    const apps = {l: $('app-l'), o: $('app-o')}, box = $('nomatch'), about = $('refs'), dd = $('ddwrap');
    // Reference pages, reachable before any word is typed: tool, tab, label
    const REFS = [['l', 'tables', 'Vowel length pronunciation tables'], ['l', 'notes', 'Vowel length footnotes'],
        ['o', 'groups', 'Oy (ױ) dialect groups'], ['o', 'pairs', 'Oy (ױ) minimal pairs']];
    let ref = null, refTab = '';       // 'l' or 'o' while one of that tool's reference pages is open, and which page
    const refBtns = [];
    let lastView = '';                 // the listing of data, sources and reference pages opens on the start page and folds away when you search
    const cnt = {l: null, o: null};    // matches found by each tool for the word in the box (null: not known yet)
    let ddBuilt = '';                  // the word the dictionary button at the bottom was made for
    let built = '';                    // the no-match block currently shown (for this word)
    let wizEl = null;                  // the box under the rules button, where the rule finder draws itself

    const nmKey = q => q + '|' + (Shared.group2 && Shared.group2() ? 1 : 0);   // rebuilt when the ױ rules finish loading

    // Nothing matched in either database: the rule finder and the Group 2 explanation (the dictionary button follows below, as it does after any results).
    function build(q) {
        box.textContent = '';
        built = nmKey(q);
        if (/[a-z]/i.test(q)) {   // English: nothing to try
            box.append(el('p', 'msg', 'No matches.'));
            return
        }
        box.append(el('h2', 'nm-h', 'No match in the database?'));
        const rb = el('button', 'helpbtn src-l', 'Click here to try applying the rules for vowel length');   // src-l: the blue of the vowel-length tool
        rb.type = 'button';
        wizEl = el('div', 'nm-wiz src-l');   // the rule finder opens here, right under its button, in the vowel-length colors
        wizEl.hidden = true;
        rb.onclick = () => {
            wizEl.hidden = false;
            if (Shared.openRules) Shared.openRules()
        };
        box.append(rb, wizEl);
        const g2 = Shared.group2 && Shared.group2();
        if (g2) {
            const d = el('details', 'nm-g2 src-o'), body = el('div', 'nm-g2-body');
            d.append(el('summary', null, 'Words with ױ not in the database are likely part of Group 2'), body);
            g2(body);
            box.append(d)
        }
    }

    function layout() {
        const q = QBar.input.value.trim();
        const view = ref ? 'ref' : q ? 'search' : 'home';
        H.dataset.view = view;
        if (view !== lastView) {
            if (view === 'home') about.open = true; else if (view === 'search') about.open = false;
            lastView = view
        }
        for (const [b, m, v] of refBtns) b.setAttribute('aria-pressed', String(ref === m && refTab === v));
        // The Yiddish Dialect Dictionary button closes every set of search results, whether or not anything matched.
        const dict = !ref && !!q && !/[a-z]/i.test(q);
        dd.hidden = !dict;
        if (dict) {
            const ddKey = q + '|' + (QBar.exact() ? 1 : 0);   // rebuilt when "Exact matches only" changes too, since that decides whether other entries are listed
            if (ddBuilt !== ddKey) {
                dd.textContent = '';
                dd.append(Shared.dictBlock(q));
                ddBuilt = ddKey
            }
        } else ddBuilt = '';
        if (ref || !q) {
            apps.l.hidden = ref !== 'l';
            apps.o.hidden = ref !== 'o';
            box.hidden = true;
            built = '';
            return
        }
        const found = cnt.l > 0 || cnt.o > 0, none = !found && (cnt.l === 0 || cnt.o === 0);
        apps.l.hidden = !(cnt.l > 0);
        apps.o.hidden = !(cnt.o > 0);
        if (none) {
            if (built !== nmKey(q)) build(q);
            box.hidden = false
        } else {
            box.hidden = true;
            built = ''
        }
    }

    // Called by a tool at the end of each search: how many matches it found (null: no word, or its data is not loaded).
    function report(tool, n) {
        cnt[tool] = n;
        layout()
    }

    // A tool calls this (through QBar.hide) when it opens a reference tab (h = true) or goes back to its search tab.
    function refView(m, h) {
        if (h) ref = m; else if (ref === m) ref = null;
        if (!ref) refTab = '';
        layout()
    }

    const searchTab = m => $(m + '-tabs').querySelector('button[data-v="search"]');

    // A new word starts a new search in both tools (they listen to the same event, after this one).
    QBar.input.addEventListener('input', () => {
        if (ref) searchTab(ref).click();   // typing leaves the reference page
        cnt.l = cnt.o = null;
        layout()
    });

    for (const [m, v, label] of REFS) {
        const b = el('button', 'pk-ref', label);
        b.type = 'button';
        b.setAttribute('aria-pressed', 'false');
        // Click to open the page under the search box; click again to close it. Only one is open at a time.
        b.onclick = () => {
            if (ref === m && refTab === v) {
                searchTab(m).click();
                return
            }
            searchTab(m === 'l' ? 'o' : 'l').click();   // the other tool goes back to its search tab
            refTab = v;
            $(m + '-tabs').querySelector(`button[data-v="${v}"]`).click()
        };
        refBtns.push([b, m, v]);
        $('refs-' + m).append(b)
    }

    $('home').addEventListener('click', () => {
        for (const m of ['l', 'o']) searchTab(m).click();   // each tool back on its search tab
        ref = null;
        QBar.input.value = '';
        QBar.input.dispatchEvent(new Event('input', {bubbles: true}));
        window.scrollTo(0, 0)
    });

    Shared.wizardHost = () => wizEl && wizEl.isConnected ? wizEl : null;
    Shared.closeRules = () => {
        if (!wizEl) return;
        wizEl.textContent = '';
        wizEl.hidden = true
    };

    layout();
    return {inRef: () => !!ref, report, refView}
})();

if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {
}));