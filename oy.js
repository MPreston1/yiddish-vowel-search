(function () {
    const SHEET_ID = '1grJ0TvZI_2iYKaEJSq0gU-Qs_hvHi7Rg8uP_sz8Rk0M';
    const url = n => `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&headers=1&sheet=${n}`;
    // The approved copies of the three tabs (kept up to date by the Pi through pull requests). The live sheet is the fallback.
    const DATA_DIR = 'data', APPROVED = ['oy.csv', 'oy-rules.csv', 'oy-minimal-pairs.csv'], TABS = ['Oy', 'Rules', 'MinimalPairs'];
    const CACHE_KEY = 'oy-lookup-v1', PAGE = 50, FETCH_TIMEOUT = 8000,
        DIALS = [['Klal', 'Klal (Standard)'], ['NEY', 'NEY (Northeastern)'], ['CY', 'CY (Central)'], ['SEY', 'SEY (Southeastern)']];
    const root = document.getElementById('app-o'), $ = id => document.getElementById('o-' + id);

    const {el, norm, addKeys, fetchSheet, modal, saveJSON, rankMatches, showMore, searchKey, findAt} = Shared;
    // Search key of a word: keeps vowel points and letter marks (same rules as the length tool); computed once per word, not saved in the offline data.
    const keyCache = new WeakMap();
    const wordKey = w => {
        let k = keyCache.get(w);
        if (k === undefined) keyCache.set(w, k = searchKey(w.word));
        return k
    };
    // The search box is shared with the other tool (it moves into whichever tool is showing).
    const Q = QBar.input, active = () => !Route.inRef();
    const {get: idbGet, set: idbSet} = kv('oy-lookup');

// ---- parsing
    function table(csv) {
        const t = parseCSV(csv), head = t[0].map(h => h.trim().toLowerCase());
        return {
            head: t[0].map(h => h.trim()),
            rows: t.slice(1).filter(r => r.some(c => c.trim())),
            col: n => head.indexOf(n)
        }
    }

    function buildWords(csv) {
        const T = table(csv), g = n => T.col(n);
        const keys = ['word', 'gloss', 'component', 'group', 'klal', 'ney', 'cy', 'sey', 'notes'], ix = {};
        keys.forEach(k => ix[k] = g(k));
        return T.rows.filter(r => (r[ix.word] || '').trim()).map(r => {
            const o = {};
            keys.forEach(k => o[k] = ix[k] >= 0 ? (r[ix[k]] || '').trim() : '');
            return addKeys(o)
        })
    }

    function buildRules(csv) {
        const T = table(csv), c = n => T.col(n);
        return T.rows.map(r => ({
            code: (r[c('code')] || '').trim(),
            name: (r[c('rule')] || '').trim(),
            when: (r[c('applies when')] || '').trim(),
            pron: (r[c('pronunciation')] || '').trim()
        })).filter(r => r.name)
    }

    function buildPairs(csv) {
        const T = table(csv);
        return {head: T.head, rows: T.rows}
    }

    // ---- where the data comes from
    // The three tabs as CSV text, from one source only (never a mix): the approved copies if all three are there and
    // look right (a missing file, an error page or the wrong columns all count as "not there"), otherwise the live
    // Google Sheet, as before. (sw.js uses files from the worker's cached set, refreshed on each app open.)
    async function fetchTabs() {
        try {
            const csv = await Promise.all(APPROVED.map(n => fetchSheet(`${DATA_DIR}/${n}`, FETCH_TIMEOUT)));
            if (table(csv[0]).col('word') < 0 || table(csv[1]).col('rule') < 0 || table(csv[2]).head.length < 2) throw new Error('unexpected columns');
            return {csv, src: 'approved'}
        } catch (e) {
            const csv = await Promise.all(TABS.map(n => fetchSheet(url(n), FETCH_TIMEOUT)));
            return {csv, src: 'live'}
        }
    }

    let words = [], rules = [], pairs = {head: [], rows: []}, matches = [], shown = 0;
    const gl = c => (c || '').replace(/^G(?=\d)/i, '');
    const gk = c => (c || '').trim().replace(/^G(?=\d)/i, '').toLowerCase();
    const ruleFor = code => gk(code) ? rules.find(r => gk(r.code) === gk(code)) : null;
    // The code of the general "cholam" group in the Rules tab: the one the "likely Group 2" notice describes.
    // (A reference in a rule's text such as "as Group 1a" names its code in full and needs no constant.)
    const G2 = '2a';

    // A dialect value such as "as Group 1" is replaced by what that group's rule says for the same dialect.
    const REF = /\b(?:the\s+)?(?:same\s+)?as\s+(?:in\s+)?groups?\s+G?(\d+[a-z]*)/i;

    function resolveRef(v, k, depth) {
        depth = depth || 0;
        if (!v || depth > 5) return v;
        const m = REF.exec(v);
        if (!m) return v;
        const r = ruleFor(m[1]), d = r && parseDial(r.pron, depth + 1), t = d && d[k];
        return t ? v.slice(0, m.index) + t + v.slice(m.index + m[0].length) : v
    }

    function parseDial(t, depth) {
        const re = /\b(Klal|NEY|CY|SEY|SY)\s*:/g;
        let m;
        const pos = [];
        while ((m = re.exec(t))) pos.push([m[1], m.index, re.lastIndex]);
        if (!pos.length) return null;
        const o = {};
        pos.forEach((p, i) => {
            const v = t.slice(p[2], i + 1 < pos.length ? pos[i + 1][1] : t.length).trim().replace(/[.;]\s*$/, '');
            if (p[0] === 'SY') {
                o.CY = o.CY || v;
                o.SEY = o.SEY || v
            } else o[p[0]] = v
        });
        for (const k of Object.keys(o)) o[k] = resolveRef(o[k], k, depth);
        // "same as Klal" (or "as Klal") in any other dialect means the same pronunciation as this rule's Klal value (as in Group 2c).
        if (o.Klal) for (const k of Object.keys(o)) if (k !== 'Klal') o[k] = o[k].replace(/\b(?:the\s+)?(?:same\s+)?as\s+Klal\b/i, o.Klal);
        return o
    }

    // ---- loading
    function setStatus(m) {
        $('count').textContent = m
    }

    async function load(force) {
        if (!force) {
            try {
                const c = await idbGet(CACHE_KEY);
                if (c && c.words) {
                    ({words, rules, pairs} = c);
                    setStatus(`${words.length} words (saved ${new Date(c.at).toLocaleDateString()})`);
                    render()
                }
            } catch (e) {
            }
        }
        try {
            if (navigator.onLine === false) throw Object.assign(new Error('offline'), {name: 'Offline'});
            setStatus(words.length ? 'Updating…' : 'Loading data…');
            // Each download gives up after FETCH_TIMEOUT ms so a bad connection never leaves the app waiting; saved data stays in use.
            const {csv: [a, b, c], src} = await fetchTabs();
            words = buildWords(a);
            rules = buildRules(b);
            pairs = buildPairs(c);
            try {
                await idbSet(CACHE_KEY, {at: Date.now(), words, rules, pairs})
            } catch (e) {
            }
            setStatus(`${words.length} words · up to date${src === 'live' ? ' (live sheet)' : ''}`);
            render();
        } catch (e) {
            const slow = e.name === 'AbortError', off = e.name === 'Offline' || slow || e instanceof TypeError;
            if (words.length) setStatus(`${slow ? 'Slow connection' : 'Offline'} — using saved data (${words.length} words)`);
            else if (off) setStatus(`${slow ? 'Connection too slow' : 'No connection'} and no saved data yet. Tap Refresh data to try again.`);
            else setStatus('Could not load the spreadsheet. Check that it is shared as “Anyone with the link can view”.')
        }
    }

    addEventListener('online', () => load(true));

    function render() {
        search();
        drawGroups();
        drawPairs()
    }

    // ---- search
    function search() {
        const raw = Q.value.trim(), latin = /[a-z]/i.test(raw), q = latin ? norm(raw) : searchKey(raw), R = $('results');
        if (!q) {
            matches = [];
            R.innerHTML = words.length ? '<p class="msg">Type a Yiddish word to search. Partial matches are included. English glosses work too.</p>' : '';
            $('more').hidden = true;
            Route.report('o', null);
            return
        }
        matches = rankMatches(words, q, w => latin ? w.ng : wordKey(w), latin ? null : findAt, QBar.exact());
        shown = 0;
        R.innerHTML = '';
        if (!matches.length) {
            $('more').hidden = true;
            Route.report('o', words.length ? 0 : null);
            return
        }
        more();
        Route.report('o', matches.length)
    }

    function more() {
        shown = showMore($('results'), $('more'), matches, shown, PAGE, card)
    }

    function group2Card(R) {
        const r = ruleFor(G2), c = el('article', 'card');
        c.append(el('div', 'gt', 'Not in the lists'));
        c.append(el('p', null, 'Group 1 is close to exhaustive and Groups 4 and 5 are small, so a word with וי that is in none of them most likely follows Group 2.'));
        const b = el('button', 'rulelink', r.name);
        b.type = 'button';
        b.onclick = () => showRule(r);
        c.append(b);
        const d = parseDial(r.pron);
        if (d) c.append(dialBlock(d, {}));
        c.append(el('p', 'sub', 'This is the guide’s general pattern, not a lookup result. Check the word in a dictionary if it matters.'));
        R.append(c)
    }

    function dialBlock(der, own) {
        const dl = el('dl');
        let any = false;
        for (const [k, label] of DIALS) {
            const k2 = k.toLowerCase(), mine = resolveRef(own[k2] || '', k), d = der && der[k] || '', v = mine || d;
            dl.append(el('dt', null, label));
            const dd = el('dd', mine ? null : v ? 'der' : 'empty', v || '—');
            dd.dir = 'auto';
            dl.append(dd);
            if (v) any = true
        }
        return any ? dl : null
    }

    function card(w) {
        const c = el('article', 'card'), h = el('h2', 'word', w.word);
        h.lang = 'yi';
        c.append(h);
        const dl = el('dl'), row = (l, v, node) => {
            dl.append(el('dt', null, l));
            const d = el('dd');
            if (node) d.append(node); else if (v) {
                d.textContent = v
            } else {
                d.className = 'empty';
                d.textContent = '—'
            }
            dl.append(d)
        };
        row('Gloss', w.gloss);
        row('Component', w.component);
        const r = ruleFor(w.group);
        if (r) {
            const b = el('button', 'rulelink', `Group ${gl(w.group)}`);
            b.type = 'button';
            b.onclick = () => showRule(r);
            row('Group', null, b)
        } else row('Group', gl(w.group));
        c.append(dl);
        const der = r ? parseDial(r.pron) : null, own = {klal: w.klal, ney: w.ney, cy: w.cy, sey: w.sey},
            hasOwn = Object.values(own).some(Boolean), db = dialBlock(der, own);
        if (db) {
            c.append(el('div', 'sec', 'Pronunciation by dialect'));
            c.append(db);
            if (der && !hasOwn) c.append(el('p', 'sub', 'Values come from the group’s rule.'))
        } else if (r && r.pron) {
            c.append(el('div', 'sec', 'Pronunciation'));
            c.append(el('div', 'pre', r.pron))
        }
        if (w.notes) {
            c.append(el('div', 'sec', 'Notes'));
            c.append(el('div', 'pre', w.notes))
        }
        return c
    }

    // ---- rule modal
    function showRule(r) {
        const m = modal(root, r.name), close = m.close;
        if (r.when) {
            m.append(el('div', 'rl', 'Applies when'), el('div', 'pre', r.when))
        }
        if (r.pron) {
            m.append(el('div', 'rl', 'Pronunciation'));
            const d = parseDial(r.pron), b = d && dialBlock(d, {});
            if (b) m.append(b); else m.append(el('div', 'pre', r.pron))
        }
        if (r.code && words.some(w => gk(w.group) === gk(r.code))) {
            const b = el('button', 'gb', 'See the words in this group');
            b.type = 'button';
            b.onclick = () => {
                close();
                setView('groups');
                const t = root.querySelector(`[data-code="${gk(r.code)}"] .gb`);
                if (t) {
                    t.click();
                    t.scrollIntoView({block: 'start'})
                }
            };
            m.append(b)
        }
    }

    // ---- tabs: groups, pairs
    function drawGroups() {
        const G = $('groups');
        G.innerHTML = '';
        if (!rules.length) {
            G.append(el('p', 'msg', 'No data yet.'));
            return
        }
        for (const r of rules) {
            const n = el('div', 'note');
            if (r.code) n.dataset.code = gk(r.code);
            n.append(el('div', 'gt', r.name));
            if (r.when) n.append(el('div', 'pre', r.when));
            if (r.pron) {
                n.append(el('div', 'rl', 'Pronunciation'));
                const d = parseDial(r.pron), b = d && dialBlock(d, {});
                if (b) n.append(b); else n.append(el('div', 'pre', r.pron))
            }
            const ws = r.code ? words.filter(w => gk(w.group) === gk(r.code)) : [];
            if (ws.length) {
                const b = el('button', 'gb', `Show words (${ws.length})`);
                b.type = 'button';
                const chips = el('div', 'chips');
                chips.hidden = true;
                b.onclick = () => {
                    if (!chips.childElementCount) for (const w of ws) {
                        const c = el('button', 'chip', w.word);
                        c.type = 'button';
                        c.lang = 'yi';
                        c.onclick = () => {
                            Q.value = w.word;
                            setView('search');
                            search();
                            scrollTo(0, 0)
                        };
                        chips.append(c)
                    }
                    chips.hidden = !chips.hidden;
                    b.textContent = (chips.hidden ? 'Show' : 'Hide') + ` words (${ws.length})`
                };
                n.append(b, chips)
            }
            G.append(n)
        }
    }

    function drawPairs() {
        const P = $('pairs');
        P.innerHTML = '';
        if (!pairs.rows.length) {
            P.append(el('p', 'msg', 'No data yet.'));
            return
        }
        P.append(el('p', 'sub', 'Minimal and near-minimal pairs: Group 1 (U4) vs. Group 2 (cholam).'));
        const w = el('div', 'tw'), t = el('table'), hr = el('tr');
        for (const h of pairs.head) hr.append(el('th', null, h));
        t.append(hr);
        for (const r of pairs.rows) {
            const tr = el('tr');
            pairs.head.forEach((_, i) => {
                const td = el('td', null, r[i] || '');
                if (/[\u0590-\u05FF]/.test(r[i] || '')) {
                    td.className = 'he';
                    td.lang = 'yi'
                }
                tr.append(td)
            });
            t.append(tr)
        }
        w.append(t);
        P.append(w)
    }

    function setView(v) {
        $('tabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
        QBar.hide('o', v !== 'search');
        $('results').hidden = v !== 'search';
        $('more').hidden = v !== 'search' || shown >= matches.length;
        $('groups').hidden = v !== 'groups';
        $('pairs').hidden = v !== 'pairs'
    }

    $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => setView(b.dataset.v));
    Q.addEventListener('input', () => {
        if (!active()) return;
        setView('search');
        search()
    });
    // The "Not in the lists" explanation, for the no-match block on the combined page: returns a function that draws it into a container (null until the rules are loaded).
    Shared.group2 = () => ruleFor(G2) ? host => group2Card(host) : null;
    $('more').onclick = more;
    $('refresh').onclick = () => load(true);


    // ---- export / import
    $('exp').onclick = async () => {
        if (!words.length) {
            setStatus('Nothing to export yet.');
            return
        }
        const data = {app: 'oy-search', version: 1, exported: new Date().toISOString(), words, rules, pairs};
        if (await saveJSON(`oy-search-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data), true)) setStatus(`Exported ${words.length} words.`)
    };
    $('imp').onclick = () => $('impfile').click();
    $('impfile').onchange = async e => {
        const f = e.target.files[0];
        e.target.value = '';
        if (!f) return;
        try {
            const j = JSON.parse(await f.text());
            if (j.app !== 'oy-search' || !Array.isArray(j.words) || !j.words.every(w => w && typeof w.word === 'string') || !Array.isArray(j.rules) || !j.pairs || !Array.isArray(j.pairs.rows)) throw new Error('not an Oy Search export');
            words = j.words.map(w => addKeys({...w}));
            rules = j.rules;
            pairs = {head: j.pairs.head || [], rows: j.pairs.rows};
            try {
                await idbSet(CACHE_KEY, {at: Date.now(), words, rules, pairs})
            } catch (_) {
            }
            setStatus(`${words.length} words (imported)`);
            render();
        } catch (err) {
            setStatus('Import failed: ' + err.message)
        }
    };

    load(false);

})();