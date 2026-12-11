/* SQL workbench */
(function () {
  'use strict';

  const editor = document.getElementById('sql-editor');
  if (!editor) return;

  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const results = document.getElementById('sql-results');
  const emptyState = document.getElementById('sql-results-empty');
  const lineNumbers = document.getElementById('line-numbers');
  const positionEl = document.getElementById('editor-position');
  const selectionEl = document.getElementById('editor-selection');
  const hintEl = document.getElementById('editor-hint');
  const runBtn = document.getElementById('sql-run');
  const explainBtn = document.getElementById('sql-explain');
  const resetBtn = document.getElementById('sql-reset');
  const historyList = document.getElementById('sql-history');
  const historyClear = document.getElementById('history-clear');
  const db = document.body.dataset.db;
  const HISTORY_KEY = 'ps.sql.history';

  const ps = window.ps || {};
  const icon = ps.icon || (() => document.createTextNode(''));
  const makeEl = ps.el || ((tag, attrs = {}, children = []) => {
    const node = document.createElement(tag);
    if (attrs.class) node.className = attrs.class;
    if (attrs.text) node.textContent = attrs.text;
    for (const child of [].concat(children)) node.append(child);
    return node;
  });

  let running = false;
  let currentResult = null;

  const TYPE_NAMES = {
    16: 'bool', 17: 'bytea', 18: 'char', 19: 'name', 20: 'int8', 21: 'int2', 23: 'int4',
    25: 'text', 114: 'json', 142: 'xml', 700: 'float4', 701: 'float8', 790: 'money',
    829: 'macaddr', 869: 'inet', 650: 'cidr', 1042: 'bpchar', 1043: 'varchar',
    1082: 'date', 1083: 'time', 1114: 'timestamp', 1184: 'timestamptz', 1186: 'interval',
    1266: 'timetz', 1700: 'numeric', 2950: 'uuid', 3802: 'jsonb',
    1007: 'int4[]', 1015: 'varchar[]', 1016: 'int8[]', 1009: 'text[]', 199: 'json[]', 3807: 'jsonb[]',
  };

  function notify(message, type = 'info') {
    const toast = makeEl('div', { class: `toast toast-${type}` }, [
      makeEl('span', { class: 'toast-icon' }, [icon(type === 'error' ? 'alert' : 'check')]),
      makeEl('span', { class: 'toast-message', text: message }),
    ]);
    document.body.append(toast);
    setTimeout(() => { toast.classList.add('hide'); setTimeout(() => toast.remove(), 250); }, 3000);
  }

  /* ------------------------- editor plumbing ------------------------- */
  function updateLineNumbers() {
    if (!lineNumbers) return;
    const count = editor.value.split('\n').length;
    const lines = [];
    for (let i = 1; i <= Math.max(count, 1); i += 1) lines.push(i);
    lineNumbers.textContent = lines.join('\n');
    lineNumbers.scrollTop = editor.scrollTop;
  }

  function updateStatus() {
    const pos = editor.selectionStart;
    const before = editor.value.slice(0, pos);
    const line = before.split('\n').length;
    const column = pos - before.lastIndexOf('\n');
    if (positionEl) positionEl.textContent = `Ln ${line}, Col ${column}`;
    const selection = editor.value.slice(editor.selectionStart, editor.selectionEnd);
    if (selectionEl) selectionEl.textContent = selection ? `${selection.length} selected` : '';
    updateLineNumbers();
  }

  function getSql() {
    const selection = editor.value.slice(editor.selectionStart, editor.selectionEnd);
    return (selection.trim() || editor.value).trim();
  }

  editor.addEventListener('input', updateStatus);
  editor.addEventListener('click', updateStatus);
  editor.addEventListener('keyup', updateStatus);
  editor.addEventListener('select', updateStatus);
  editor.addEventListener('scroll', () => {
    if (lineNumbers) lineNumbers.scrollTop = editor.scrollTop;
  });
  editor.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      execute();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      const insert = '  ';
      if (typeof editor.setRangeText === 'function') {
        editor.setRangeText(insert, start, end, 'end');
      } else {
        editor.value = editor.value.slice(0, start) + insert + editor.value.slice(end);
        editor.selectionStart = editor.selectionEnd = start + insert.length;
      }
      updateStatus();
    }
  });

  updateStatus();

  /* ------------------------- history ------------------------- */
  function readHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function writeHistory(items) {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 30))); } catch (e) {}
  }

  function relativeTime(timestamp) {
    const seconds = Math.max(0, Math.floor((Date.now() - Number(timestamp)) / 1000));
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  }

  function renderHistory() {
    if (!historyList) return;
    const items = readHistory();
    historyList.replaceChildren();
    if (!items.length) {
      historyList.append(makeEl('p', { class: 'rail-empty', text: 'Queries you run will show up here.' }));
      return;
    }
    for (const item of items) {
      const button = makeEl('button', { class: 'history-item', type: 'button', title: item.sql }, [
        makeEl('span', { class: 'history-sql', text: item.sql.replace(/\s+/g, ' ').trim() }),
        makeEl('span', { class: 'history-meta' }, [
          makeEl('span', { class: item.ok ? '' : 'failed', text: item.ok ? relativeTime(item.ts) : 'failed' }),
          makeEl('span', { text: item.ok && item.ms ? `${Math.round(item.ms)} ms` : '' }),
        ]),
      ]);
      button.addEventListener('click', () => {
        editor.value = item.sql;
        editor.focus();
        updateStatus();
      });
      historyList.append(button);
    }
  }

  function pushHistory(entry) {
    const items = readHistory();
    if (items[0] && items[0].sql === entry.sql) items.shift();
    items.unshift(entry);
    writeHistory(items);
    renderHistory();
  }

  renderHistory();
  historyClear?.addEventListener('click', () => {
    writeHistory([]);
    renderHistory();
  });

  /* ------------------------- rendering helpers ------------------------- */
  function button(label, iconName, handler, title) {
    const btn = makeEl('button', { class: 'icon-btn tiny', type: 'button', title: title || label }, [
      icon(iconName),
    ]);
    btn.addEventListener('click', handler);
    return btn;
  }

  function csvCell(value) {
    if (value === null || value === undefined) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function statementCsv(statement) {
    const names = statement.fields.map((field) => field.name);
    const lines = [names.map(csvCell).join(',')];
    for (const row of statement.rows) {
      lines.push(names.map((name) => csvCell(row[name])).join(','));
    }
    return lines.join('\n');
  }

  function download(content, filename, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function copyText(text) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => notify('Copied to clipboard', 'success'),
        () => notify('Could not access the clipboard', 'error')
      );
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.append(area);
      area.select();
      try { document.execCommand('copy'); notify('Copied to clipboard', 'success'); }
      catch (e) { notify('Could not copy', 'error'); }
      area.remove();
    }
  }

  function renderCell(value) {
    if (value === null || value === undefined) {
      return makeEl('span', { class: 'null-token', text: 'NULL' });
    }
    if (typeof value === 'boolean') {
      return makeEl('span', { class: `bool-token ${value ? 'bool-true' : 'bool-false'}`, text: String(value) });
    }
    let text;
    if (typeof value === 'object') {
      try { text = JSON.stringify(value); } catch (e) { text = String(value); }
    } else {
      text = String(value);
    }
    const cell = makeEl('span', { class: 'cell-text', text });
    if (text.length < 3000) cell.title = text;
    return cell;
  }

  function buildTable(statement, index) {
    const wrap = makeEl('div', { class: 'result-table-wrap' });
    const table = makeEl('table', { class: 'data-table' });
    const thead = makeEl('thead');
    const headRow = makeEl('tr');
    for (const field of statement.fields) {
      const th = makeEl('th');
      th.append(makeEl('span', { text: field.name }));
      const typeName = TYPE_NAMES[field.dataTypeID];
      if (typeName) th.append(makeEl('span', { class: 'col-type', text: typeName }));
      headRow.append(th);
    }
    thead.append(headRow);
    table.append(thead);

    const tbody = makeEl('tbody');
    statement.rows.forEach((row, rowIndex) => {
      const tr = makeEl('tr');
      for (const field of statement.fields) {
        const td = makeEl('td');
        const value = row[field.name];
        if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
          td.classList.add('cell-json');
        }
        td.append(renderCell(value));
        tr.append(td);
      }
      tbody.append(tr);
      if (rowIndex > 4999) return;
    });
    table.append(tbody);
    wrap.append(table);
    return wrap;
  }

  function renderStatement(statement, index, active, payload) {
    const card = makeEl('section', { class: 'card result-card' });
    const head = makeEl('div', { class: 'result-head' });
    const meta = makeEl('div', { class: 'result-meta' });
    meta.append(makeEl('span', { class: 'badge badge-accent', text: statement.command || 'RESULT' }));
    if (statement.rowCount !== null && statement.rowCount !== undefined) {
      meta.append(makeEl('span', {
        text: statement.command === 'SELECT' || statement.command === 'SHOW'
          ? `${statement.rows.length.toLocaleString()} row${statement.rows.length === 1 ? '' : 's'}`
          : `${statement.rowCount.toLocaleString()} row${statement.rowCount === 1 ? '' : 's'} affected`,
      }));
    }
    meta.append(makeEl('span', { class: 'dot-sep', text: '·' }));
    meta.append(makeEl('span', { text: `${payload.elapsedMs < 1000 ? payload.elapsedMs.toFixed(1) : (payload.elapsedMs / 1000).toFixed(2)} ms` }));
    if (statement.truncated) {
      meta.append(makeEl('span', { class: 'badge badge-amber', text: `showing ${statement.rows.length.toLocaleString()}` }));
    }

    const actions = makeEl('div', { class: 'result-actions' }, [
      button('Copy CSV', 'copy', () => copyText(statementCsv(statement)), 'Copy as CSV'),
      button('Copy JSON', 'copy', () => copyText(JSON.stringify(statement.rows, null, 2)), 'Copy rows as JSON'),
      button('Download CSV', 'download', () => download(
        statementCsv(statement),
        `query-${index + 1}-${Date.now()}.csv`,
        'text/csv;charset=utf-8'
      ), 'Download CSV'),
    ]);
    head.append(meta, actions);
    card.append(head);

    if (statement.fields.length && statement.rows.length) {
      card.append(buildTable(statement, index));
    } else if (statement.fields.length) {
      card.append(makeEl('div', { class: 'result-empty-state', text: 'Query returned no rows.' }));
    } else {
      card.append(makeEl('div', { class: 'result-empty-state', text: `${statement.command || 'Statement'} completed successfully.` }));
    }
    card.hidden = !active;
    return card;
  }

  function positionInfo(sql, position) {
    if (!position) return '';
    const index = Math.max(0, Number(position) - 1);
    const before = sql.slice(0, index);
    const line = before.split('\n').length;
    const column = index - before.lastIndexOf('\n');
    return `line ${line}, column ${column}`;
  }

  function showError(error, sql) {
    results.replaceChildren();
    currentResult = null;
    const card = makeEl('section', { class: 'card result-card result-error' });
    card.append(makeEl('div', { class: 'result-head' }, [
      makeEl('div', { class: 'error-title' }, [icon('alert'), makeEl('span', { text: error.error || 'Query failed' })]),
    ]));
    const body = makeEl('div', { class: 'error-body' });
    body.append(makeEl('div', { class: 'error-message', text: error.error || 'Unknown error' }));
    const fields = makeEl('div', { class: 'error-fields' });
    const facts = [];
    if (error.code) facts.push(['SQLSTATE', error.code]);
    if (error.detail) facts.push(['Detail', error.detail]);
    if (error.hint) facts.push(['Hint', error.hint]);
    const location = positionInfo(sql, error.position);
    if (location) facts.push(['Position', location]);
    for (const [label, value] of facts) {
      fields.append(makeEl('div', { class: 'error-field' }, [
        makeEl('dt', { text: label }),
        makeEl('dd', { text: value }),
      ]));
    }
    if (facts.length) body.append(fields);
    card.append(body);
    results.append(card);
  }

  function renderResults(payload, sql) {
    currentResult = payload;
    results.replaceChildren();
    const statements = payload.statements || [];
    if (!statements.length) {
      results.append(makeEl('div', { class: 'card empty-state' }, [
        makeEl('span', { class: 'empty-icon' }, [icon('info')]),
        makeEl('h3', { text: 'Nothing ran' }),
        makeEl('p', { text: 'The statement executed without returning a result.' }),
      ]));
      return;
    }

    const tabs = makeEl('div', { class: 'result-tabs' });
    const cards = statements.map((statement, index) => renderStatement(statement, index, index === 0, payload));

    statements.forEach((statement, index) => {
      const label = statements.length === 1
        ? `${statement.command || 'Result'}`
        : `Result ${index + 1}`;
      const tab = makeEl('button', {
        class: `result-tab${index === 0 ? ' active' : ''}`,
        type: 'button',
        text: statement.truncated ? `${label} · truncated` : label,
      });
      tab.addEventListener('click', () => {
        cards.forEach((card, cardIndex) => { card.hidden = cardIndex !== index; });
        $$('.result-tab', tabs).forEach((node, nodeIndex) => node.classList.toggle('active', nodeIndex === index));
      });
      tabs.append(tab);
    });

    if (statements.length > 1) results.append(tabs);
    for (const card of cards) results.append(card);
  }

  /* ------------------------- run ------------------------- */
  function setRunning(value) {
    running = value;
    if (runBtn) {
      runBtn.disabled = value;
      runBtn.classList.toggle('is-running', value);
    }
    if (explainBtn) explainBtn.disabled = value;
  }

  async function execute(extraSql) {
    if (running) return;
    let sql;
    if (extraSql) {
      const base = getSql().replace(/;\s*$/, '');
      sql = extraSql ? `${extraSql} ${base}` : base;
    } else {
      sql = getSql();
    }
    if (!sql) {
      notify('Write a SQL statement first', 'error');
      editor.focus();
      return;
    }
    setRunning(true);
    if (hintEl) hintEl.textContent = 'Running query…';
    const started = performance.now();
    try {
      const response = await fetch(`/db/${encodeURIComponent(db)}/sql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sql }),
      });
      const payload = await response.json();
      const took = performance.now() - started;
      if (!payload.ok) {
        showError(payload, sql);
        pushHistory({ sql, ts: Date.now(), ok: false, ms: took });
      } else {
        renderResults(payload, sql);
        pushHistory({ sql, ts: Date.now(), ok: true, ms: payload.elapsedMs });
        const count = payload.statements.reduce((sum, statement) => sum + statement.rows.length, 0);
        if (hintEl) hintEl.textContent = `${count} row${count === 1 ? '' : 's'} · ${payload.elapsedMs.toFixed(1)} ms`;
      }
    } catch (error) {
      showError({ error: `Request failed: ${error.message}` }, sql);
      pushHistory({ sql, ts: Date.now(), ok: false, ms: performance.now() - started });
    } finally {
      setRunning(false);
      if (hintEl && running === false) {
        // hint is set above for success; restore default otherwise
        if (hintEl.textContent === 'Running query…') hintEl.textContent = 'Tab inserts spaces · ⌘/Ctrl + Enter runs';
      }
    }
  }

  runBtn?.addEventListener('click', () => execute());
  explainBtn?.addEventListener('click', () => execute('EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)'));
  resetBtn?.addEventListener('click', () => {
    editor.value = editor.defaultValue;
    updateStatus();
    editor.focus();
    results.replaceChildren();
    if (emptyState) results.append(emptyState);
  });

  /* ------------------------- samples ------------------------- */
  const samples = {
    tables: `SELECT schemaname, relname AS table_name, n_live_tup AS live_rows,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size
  FROM pg_stat_user_tables
 ORDER BY n_live_tup DESC;`,
    sessions: `SELECT pid, usename AS user, datname AS database, state,
       now() - query_start AS duration, left(query, 160) AS query
  FROM pg_stat_activity
 WHERE state <> 'idle'
 ORDER BY duration DESC;`,
    sizes: `SELECT schemaname, relname AS table_name,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
       pg_size_pretty(pg_indexes_size(relid)) AS index_size
  FROM pg_statio_user_tables
 ORDER BY pg_total_relation_size(relid) DESC
 LIMIT 25;`,
    slow: `SELECT pid, now() - query_start AS duration, state, wait_event_type,
       left(query, 200) AS query
  FROM pg_stat_activity
 WHERE state = 'active' AND pid <> pg_backend_pid()
 ORDER BY duration DESC;`,
  };
  for (const btn of $$('[data-sample]')) {
    btn.addEventListener('click', () => {
      editor.value = samples[btn.dataset.sample] || '';
      updateStatus();
      editor.focus();
      execute();
    });
  }

  editor.focus();
  editor.setSelectionRange(editor.value.length, editor.value.length);
  updateStatus();
})();
