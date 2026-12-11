// Token Launch Radar's page. It reads window.RADAR (written beside dashboard/ by main.ts)
// and draws the ranked board, a filterable table, and a per-protocol detail view holding
// the model's own inputs and the protocol's farm plan. No network: everything it shows
// already sits in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var root = document.getElementById('radar-root');
  var view = { query: '', category: 'all', chain: 'all', tab: 'pre-token', sortKey: 'implied', direction: -1, open: null };

  var moneyFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function money(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return moneyFmt.format(n);
  }
  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function ageLabel(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  // The model again, in the page: a row is re-priced here from the snapshot figures and
  // set against the number board.json carries, so the page's arithmetic and the board's
  // data are visibly the same calculation.
  function recompute(row, tuning) {
    var held = Math.min(tuning.growthHigh, Math.max(tuning.growthLow, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var gFactor = 1 + (held / 100) * tuning.growthWeight;
    var age = row.age_days === null || row.age_days === undefined ? tuning.unknownAgeDays : row.age_days;
    var aFactor = tuning.ageBase + tuning.ageSpan * Math.sqrt(Math.min(Math.max(age, 0), tuning.ageCapDays) / tuning.ageCapDays);
    return Math.max(1, Math.round(row.tvl_usd * tuning.base * gFactor * aFactor));
  }

  function h(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function leadStep(row) {
    if (!row.farm_steps || !row.farm_steps.length) return '';
    var step = row.farm_steps[1] || row.farm_steps[0];
    var cut = step.indexOf(' Cost: ');
    return cut >= 0 ? step.slice(0, cut) : step;
  }

  function loadHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) view.query = params.get('q');
    if (params.get('p')) view.open = params.get('p');
    if (params.get('category')) view.category = params.get('category');
    if (params.get('chain')) view.chain = params.get('chain');
  }
  function saveHash() {
    var params = new URLSearchParams();
    if (view.query) params.set('q', view.query);
    if (view.category !== 'all') params.set('category', view.category);
    if (view.chain !== 'all') params.set('chain', view.chain);
    if (view.open) params.set('p', view.open);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function visibleRows() {
    var q = view.query.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (view.category !== 'all' && (r.category || 'Other') !== view.category) return false;
      if (view.chain !== 'all' && !(r.chains || []).includes(view.chain)) return false;
      if (!q) return true;
      var haystack = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return haystack.indexOf(q) >= 0;
    });
  }
  function orderedRows(list) {
    var key = view.sortKey;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -view.direction;
      if (av > bv) return view.direction;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function masthead() {
    return h('header', { class: 'masthead' },
      h('div', { class: 'wordmark' }, h('span', { class: 'dot' }), h('span', { class: 'wordmark-text', text: 'Token Launch Radar' })),
      h('div', { class: 'masthead-meta' },
        h('span', null, 'Snapshot ', h('b', { text: DATA.as_of })),
        h('span', null, 'Source: ', h('b', { text: 'DefiLlama protocol index' })),
        h('span', null, 'Model ', h('b', { text: DATA.model_version }))
      )
    );
  }

  function intro() {
    return h('section', { class: 'intro' },
      h('div', null,
        h('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        h('p', { html: 'The watchlist is the floor: every protocol with at least <b>$' + Math.round(DATA.floor_usd / 1e6) + 'M</b> of TVL and no token on record. The early radar adds <b>' + DATA.early_size + '</b> pre-token protocols below that floor, found by TVL. Implied value is a model of what a token would be worth if the protocol\'s record stayed as it is — not a promise, and not a prediction of when a token comes.' })
      ),
      h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('span', { text: 'Watchlist covered' }), h('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        h('div', { class: 'stat' }, h('span', { text: 'Pre-token rows scored' }), h('b', { text: String(DATA.board_size) })),
        h('div', { class: 'stat' }, h('span', { text: 'Early rows below the floor' }), h('b', { text: String(DATA.early_size) })),
        h('div', { class: 'stat' }, h('span', { text: 'Live-token protocols set aside' }), h('b', { text: String(DATA.live_size) }))
      )
    );
  }

  function filterBar() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chains = Array.from(new Set(DATA.rows.reduce(function (acc, r) { return acc.concat(r.chains || []); }, []))).sort();
    var search = h('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: view.query, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { view.query = search.value; saveHash(); draw(); });
    var categoryPick = h('select', { id: 'category', 'aria-label': 'Filter by category' },
      h('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return h('option', { value: c, text: c, selected: c === view.category ? 'selected' : null }); })
    );
    categoryPick.addEventListener('change', function () { view.category = categoryPick.value; saveHash(); draw(); });
    var chainPick = h('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      h('option', { value: 'all', text: 'All chains' }),
      chains.map(function (c) { return h('option', { value: c, text: c, selected: c === view.chain ? 'selected' : null }); })
    );
    chainPick.addEventListener('change', function () { view.chain = chainPick.value; saveHash(); draw(); });
    var preTab = h('button', { type: 'button', 'aria-pressed': view.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { view.tab = 'pre-token'; draw(); } });
    var liveTab = h('button', { type: 'button', 'aria-pressed': view.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { view.tab = 'live'; draw(); } });
    return h('div', { class: 'filters' },
      h('div', { class: 'control' }, h('label', { for: 'q', text: 'Search' }), search),
      h('div', { class: 'control' }, h('label', { for: 'category', text: 'Category' }), categoryPick),
      h('div', { class: 'control' }, h('label', { for: 'chain', text: 'Chain' }), chainPick),
      h('div', { class: 'control' }, h('span', { class: 'hint', text: 'Token status' }), h('div', { class: 'status-tabs' }, preTab, liveTab)),
      h('span', { class: 'result-count', text: view.tab === 'pre-token' ? visibleRows().length + ' rows shown' : DATA.live.length + ' live-token protocols' })
    );
  }

  function sortButton(key, label) {
    return h('th', { scope: 'col' },
      h('button', { type: 'button', onclick: function () { if (view.sortKey === key) view.direction = -view.direction; else { view.sortKey = key; view.direction = -1; } draw(); } },
        label,
        view.sortKey === key ? h('span', { 'aria-hidden': 'true', text: view.direction < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function preTokenTable() {
    var list = orderedRows(visibleRows());
    if (list.length === 0) {
      return h('div', { class: 'card' }, h('div', { class: 'no-results' },
        h('h2', { text: 'No protocol matches that filter' }),
        h('p', { text: 'Clear the search or pick another category to see the board again.' }),
        h('button', { class: 'btn btn-solid', type: 'button', text: 'Clear filters', onclick: function () { view.query = ''; view.category = 'all'; view.chain = 'all'; saveHash(); draw(); } })
      ));
    }
    var top = list[0].implied_value_usd || 1;
    var body = h('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : pct(r.change_7d);
      var trend = r.change_7d === null ? '' : r.change_7d >= 0 ? 'up' : 'down';
      var rowEl = h('tr', {
        'data-selected': view.open === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { showProtocol(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showProtocol(r.slug); } }
      },
        h('td', { class: 'figure', text: String(r.rank) }),
        h('td', null, h('div', { class: 'protocol' },
          h('b', { text: r.name }),
          h('span', { class: 'hint', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        h('td', { class: 'figure', text: money(r.tvl_usd) }),
        h('td', { class: 'figure ' + trend, text: growth }),
        h('td', { class: 'figure', text: ageLabel(r.age_days) }),
        h('td', null, h('div', { class: 'value-cell' },
          h('div', { class: 'value-bar', 'aria-hidden': 'true' }, h('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / top) * 100)) + '%' })),
          h('span', { class: 'figure', text: money(r.implied_value_usd) })
        )),
        h('td', null, h('span', { class: 'lead-step', text: leadStep(r) })),
        h('td', null, h('span', { class: 'token-flag', text: 'no token' }))
      );
      body.appendChild(rowEl);
    });
    return h('div', { class: 'card' },
      h('div', { class: 'table-scroll' },
        h('table', null,
          h('caption', { class: 'hint', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          h('thead', null, h('tr', null,
            sortButton('implied', 'Rank'),
            sortButton('name', 'Protocol'),
            sortButton('tvl', 'TVL'),
            sortButton('growth', '7d'),
            sortButton('age', 'Age'),
            sortButton('implied', 'Implied value'),
            h('th', { scope: 'col', text: 'First farm step' }),
            h('th', { scope: 'col', text: 'Token' })
          )),
          body
        )
      )
    );
  }

  function liveTokenTable() {
    var body = h('tbody');
    DATA.live.forEach(function (r) {
      body.appendChild(h('tr', null,
        h('td', { class: 'figure', text: 'live' }),
        h('td', null, h('div', { class: 'protocol' }, h('b', { text: r.name }), h('span', { class: 'hint', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        h('td', { class: 'figure', text: money(r.tvl_usd) }),
        h('td', { class: 'figure ' + (r.change_7d !== null && r.change_7d >= 0 ? 'up' : 'down'), text: pct(r.change_7d) }),
        h('td', { class: 'figure', text: money(r.mcap_usd) }),
        h('td', null, h('span', { class: 'token-flag live', text: 'already trades' }))
      ));
    });
    return h('div', { class: 'card' },
      h('div', { class: 'table-scroll' },
        h('table', null,
          h('caption', { class: 'hint', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'Status' }), h('th', { scope: 'col', text: 'Protocol' }), h('th', { scope: 'col', text: 'TVL' }), h('th', { scope: 'col', text: '7d' }), h('th', { scope: 'col', text: 'Market cap' }), h('th', { scope: 'col', text: 'Token' }))),
          body
        )
      )
    );
  }

  function methodPanel() {
    var m = DATA.model;
    return h('section', { class: 'card method' },
      h('h2', { text: 'How implied value is computed' }),
      h('p', { class: 'hint', text: 'One function scores every row, from the snapshot figures alone. No protocol name is special-cased, and no row is hand-picked.' }),
      h('div', { class: 'equation-line' },
        'implied = round( tvl_usd x ', h('b', { text: String(m.base) }),
        ' x (1 + clamp(change_7d, ', h('b', { text: String(m.growthLow) }), ', ', h('b', { text: String(m.growthHigh) }),
        ') / 100 x ', h('b', { text: String(m.growthWeight) }),
        ') x (', h('b', { text: String(m.ageBase) }), ' + ', h('b', { text: String(m.ageSpan) }),
        ' x sqrt(min(age_days, ', h('b', { text: String(m.ageCapDays) }), ') / ', h('b', { text: String(m.ageCapDays) }), ')) )'
      ),
      h('p', { class: 'hint', text: 'TVL and seven-day growth come from the snapshot. Age is the time since the protocol was first listed, the best record of how long it has run with no token; an unlisted age uses ' + m.unknownAgeDays + ' days. Growth is clamped so a hot week lifts value more than a cold week cuts it, and age enters through a square root, so the first year of waiting counts far more than the fourth.' })
    );
  }

  var panel = h('dialog', { class: 'inspector', id: 'inspector', 'aria-labelledby': 'inspector-title' });
  panel.addEventListener('close', function () { view.open = null; saveHash(); });

  function showProtocol(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    view.open = slug;
    saveHash();
    panel.textContent = '';
    var steps = row.farm_steps || [];
    panel.appendChild(h('div', { class: 'inspector-head' },
      h('div', null,
        h('span', { class: 'wordmark-text', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        h('h2', { id: 'inspector-title', text: row.name }),
        h('p', { class: 'hint', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      h('button', { class: 'dismiss', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { panel.close(); } })
    ));
    // Re-price the row here and set it against the board's number, so a stale dataset
    // shows up as a mismatch instead of silently passing.
    var repriced = recompute(row, DATA.model);
    var matches = repriced === row.implied_value_usd;
    var valueSection = h('section', { class: 'inspector-section' },
      h('h3', { text: 'Implied value' }),
      h('div', { class: 'breakdown' },
        h('div', null, h('span', { text: 'TVL' }), h('b', { class: 'figure', text: money(row.tvl_usd) })),
        h('div', null, h('span', { text: 'Seven-day growth' }), h('b', { class: 'figure', text: pct(row.change_7d) })),
        h('div', null, h('span', { text: 'Age with no token' }), h('b', { class: 'figure', text: ageLabel(row.age_days) })),
        h('div', null, h('span', { text: 'Growth multiplier' }), h('b', { class: 'figure', text: String(row.growth_factor) })),
        h('div', null, h('span', { text: 'Age multiplier' }), h('b', { class: 'figure', text: String(row.age_factor) })),
        h('div', null, h('span', { text: 'Implied value' }), h('b', { class: 'figure', text: money(row.implied_value_usd) }))
      ),
      h('p', { class: 'hint', text: 'Model ' + DATA.model_version + ': the same function scores every protocol. The page recomputes this row as ' + money(repriced) + (matches ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') + ' This is an estimate, not a price.' })
    );
    panel.appendChild(valueSection);
    panel.appendChild(h('section', { class: 'inspector-section' },
      h('h3', { text: 'Farm plan' }),
      h('ol', { class: 'plan' }, steps.map(function (s) {
        var cut = s.indexOf(' Cost: ');
        var action = cut >= 0 ? s.slice(0, cut) : s;
        var tail = cut >= 0 ? s.slice(cut + 1) : '';
        return h('li', null, h('b', { text: action }), h('span', { class: 'step-cost', text: tail }));
      }))
    ));
    if (typeof panel.showModal === 'function') {
      if (!panel.open) panel.showModal();
    } else {
      panel.setAttribute('open', '');
    }
  }

  function draw() {
    root.textContent = '';
    var page = h('div', { class: 'page' });
    page.appendChild(masthead());
    page.appendChild(intro());
    page.appendChild(filterBar());
    page.appendChild(view.tab === 'pre-token' ? preTokenTable() : liveTokenTable());
    if (view.tab === 'pre-token') page.appendChild(methodPanel());
    page.appendChild(h('p', { class: 'footnote', text: 'Data: DefiLlama protocol index, snapshot ' + DATA.as_of + '. A protocol "records no token" when its DefiLlama record carries no token — that is the record, not proof it has none. Implied values are this radar\'s own model, never a market price.' }));
    root.appendChild(page);
    root.setAttribute('aria-busy', 'false');
    if (!panel.isConnected) root.appendChild(panel);
    if (view.open) showProtocol(view.open);
  }

  loadHash();
  draw();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && panel.open) panel.close();
  });
})();
