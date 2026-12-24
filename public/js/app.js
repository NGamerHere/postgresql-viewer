/* Postgres Studio — client app */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const body = document.body;

  function icon(name, className = '') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', `icon${className ? ` ${className}` : ''}`);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `/icons.svg#i-${name}`);
    svg.appendChild(use);
    return svg;
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
      else if (value !== null && value !== undefined) node.setAttribute(key, value);
    }
    for (const child of [].concat(children)) {
      if (child === null || child === undefined) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function formatCount(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
  }

  function formatBytes(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
  }

  /* ---------------------------- theme ---------------------------- */
  const themeButtons = $$('[data-theme-opt]');
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('ps.theme', theme); } catch (e) {}
    for (const button of themeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.themeOpt === theme));
    }
  }
  applyTheme(document.documentElement.dataset.theme || 'dark');
  for (const button of themeButtons) {
    button.addEventListener('click', () => applyTheme(button.dataset.themeOpt));
  }

  /* ---------------------------- toasts ---------------------------- */
  function dismissToast(toast) {
    if (!toast || toast.classList.contains('hide')) return;
    toast.classList.add('hide');
    setTimeout(() => toast.remove(), 240);
  }
  for (const toast of $$('[data-toast]')) {
    setTimeout(() => dismissToast(toast), 6500);
    const close = $('[data-toast-close]', toast);
    if (close) close.addEventListener('click', () => dismissToast(toast));
  }

  /* ---------------------------- sidebar ---------------------------- */
  const sidebar = $('#sidebar');
  const backdrop = $('.sidebar-backdrop');
  function openSidebar() {
    sidebar?.classList.add('open');
    backdrop?.classList.add('show');
  }
  function closeSidebar() {
    sidebar?.classList.remove('open');
    backdrop?.classList.remove('show');
  }
  $('#sidebar-open')?.addEventListener('click', openSidebar);
  for (const closer of $$('[data-sidebar-close]')) closer.addEventListener('click', closeSidebar);

  /* ---------------------------- dialogs ---------------------------- */
  for (const dialog of $$('dialog')) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
  document.addEventListener('click', (event) => {
    const opener = event.target.closest('[data-dialog-open]');
    if (opener) {
      const dialog = document.getElementById(opener.dataset.dialogOpen);
      if (dialog) { dialog.showModal(); closeSidebar(); }
    }
    const closer = event.target.closest('[data-dialog-close]');
    if (closer) closer.closest('dialog')?.close();
  });

  /* ---------------------------- confirmations ---------------------------- */
  const confirmDialog = $('#confirm-dialog');
  const confirmText = $('#confirm-text');
  const confirmOk = $('[data-confirm-ok]', confirmDialog || document);
  const confirmCancel = $('[data-confirm-cancel]', confirmDialog || document);
  let pendingForm = null;
  let phraseInput = null;

  function openConfirm(form) {
    pendingForm = form;
    confirmText.textContent = form.dataset.confirm;
    confirmOk.textContent = form.dataset.confirmLabel || 'Confirm';
    const phrase = form.dataset.confirmPhrase;
    if (phrase) {
      phraseInput = el('div', { class: 'confirm-phrase' }, [
        el('span', { class: 'field-hint', text: `Type “${phrase}” to confirm` }),
        el('input', { type: 'text', placeholder: phrase, autocomplete: 'off', spellcheck: 'false' }),
      ]);
      confirmText.after(phraseInput);
      confirmOk.disabled = true;
      phraseInput.querySelector('input').addEventListener('input', (event) => {
        confirmOk.disabled = event.target.value.trim() !== phrase;
      });
      setTimeout(() => phraseInput.querySelector('input')?.focus(), 30);
    } else {
      confirmOk.disabled = false;
    }
    confirmDialog.showModal();
  }

  function resetConfirm() {
    pendingForm = null;
    if (phraseInput) { phraseInput.remove(); phraseInput = null; }
    confirmOk.disabled = false;
  }

  if (confirmDialog) {
    confirmDialog.addEventListener('close', resetConfirm);
    confirmCancel?.addEventListener('click', () => confirmDialog.close());
    confirmOk?.addEventListener('click', () => {
      const form = pendingForm;
      if (!form) return;
      if (form.dataset.confirmPhrase && confirmOk.disabled) return;
      form.dataset.confirmed = '1';
      confirmDialog.close();
      form.requestSubmit();
    });
  }

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.dataset.confirm) return;
    if (form.dataset.confirmed === '1') return;
    event.preventDefault();
    openConfirm(form);
  }, true);

  /* ---------------------------- explorer tree ---------------------------- */
  const treeEl = $('#sidebar-tree');
  const treeFilter = $('#tree-filter');
  const treeRefresh = $('#tree-refresh');
  const tree = {
    data: null,
    db: treeEl?.dataset.db || '',
    schema: treeEl?.dataset.schema || '',
    table: treeEl?.dataset.table || '',
    query: '',
    open: new Set(),
    loading: false,
    error: '',
  };
  let treePromise = null;

  async function loadTree(force = false) {
    if (!treeEl) return null;
    if (treePromise && !force) return treePromise;
    tree.loading = true;
    tree.error = '';
    if (!tree.data) renderTree();
    const url = tree.db ? `/api/tree?db=${encodeURIComponent(tree.db)}` : '/api/tree';
    treePromise = fetch(url, { headers: { Accept: 'application/json' } })
      .then((response) => {
        if (!response.ok) throw new Error(`Explorer request failed (${response.status})`);
        return response.json();
      })
      .then((data) => {
        tree.data = data;
        if (data.scope === 'database') {
          const active = (data.schemas || []).find((schema) =>
            (schema.relations || []).some((relation) => relation.name === tree.table)
          );
          if (!tree.open.size) {
            for (const schema of data.schemas || []) tree.open.add(schema.name);
          }
          if (active) tree.open.add(active.name);
        }
        tree.loading = false;
        renderTree();
        return data;
      })
      .catch((error) => {
        tree.loading = false;
        tree.error = error.message;
        renderTree();
        return null;
      })
      .finally(() => { treePromise = null; });
    return treePromise;
  }

  function relationIcon(kind) {
    return kind === 'S' ? 'sequence' : kind === 'v' || kind === 'm' ? 'view' : 'table';
  }

  function renderTree() {
    if (!treeEl) return;
    const scrollTop = treeEl.scrollTop;
    treeEl.replaceChildren();

    if (tree.loading && !tree.data) {
      const skeleton = el('div', { class: 'tree-skeleton' });
      for (let i = 0; i < 5; i += 1) skeleton.append(el('span'));
      treeEl.append(skeleton);
      return;
    }
    if (tree.error) {
      const wrap = el('div', { class: 'tree-empty' }, [tree.error]);
      const retry = el('button', { class: 'link-btn', type: 'button', text: 'Retry' });
      retry.addEventListener('click', () => loadTree(true));
      wrap.append(el('br'), retry);
      treeEl.append(wrap);
      return;
    }

    const data = tree.data;
    if (!data) return;

    if (data.scope === 'server' || !tree.db) {
      const databases = data.databases || [];
      if (!databases.length) {
        treeEl.append(el('div', { class: 'tree-empty', text: 'No databases found.' }));
        return;
      }
      for (const database of databases) {
        const link = el('a', {
          class: 'tree-item tree-db',
          href: `/db/${encodeURIComponent(database.name)}`,
          title: `${database.name}${database.owner ? ` · owner ${database.owner}` : ''}`,
        }, [
          icon('database'),
          el('span', { class: 'tree-label', text: database.name }),
          el('span', { class: 'tree-meta', text: formatBytes(database.size) }),
        ]);
        treeEl.append(link);
      }
      treeEl.scrollTop = scrollTop;
      return;
    }

    const query = tree.query.trim().toLowerCase();
    const schemas = data.schemas || [];

    const allLink = el('a', { class: 'tree-item tree-db', href: '/databases' }, [
      icon('server'),
      el('span', { class: 'tree-label', text: 'All databases' }),
    ]);
    treeEl.append(allLink);

    let visibleGroups = 0;
    for (const schema of schemas) {
      const relations = schema.relations || [];
      const schemaMatches = schema.name.toLowerCase().includes(query);
      const matched = query
        ? relations.filter((relation) =>
            schemaMatches || relation.name.toLowerCase().includes(query))
        : relations;
      if (query && !schemaMatches && !matched.length) continue;
      if (!relations.length && query) continue;
      visibleGroups += 1;

      const isOpen = Boolean(query) || tree.open.has(schema.name);
      const group = el('div', { class: 'tree-group', 'data-open': String(isOpen) });
      const head = el('button', { class: 'tree-group-head', type: 'button', title: schema.name }, [
        icon('chevron-down'),
        el('span', { class: 'tree-label', text: schema.name }),
        el('span', { class: 'tree-count', text: String(matched.length) }),
      ]);
      head.addEventListener('click', () => {
        if (tree.open.has(schema.name)) tree.open.delete(schema.name);
        else tree.open.add(schema.name);
        renderTree();
      });
      group.append(head);

      const children = el('div', { class: 'tree-children' });
      for (const relation of matched) {
        const active = schema.name === tree.schema && relation.name === tree.table;
        const tab = relation.kind === 'S' ? 'structure' : 'browse';
        const link = el('a', {
          class: `tree-item kind-${relation.kind}${active ? ' active' : ''}`,
          href: `/db/${encodeURIComponent(tree.db)}/t/${encodeURIComponent(relation.name)}/${tab}?schema=${encodeURIComponent(schema.name)}`,
          title: `${schema.name}.${relation.name} — ${relation.label}`,
        }, [
          icon(relationIcon(relation.kind)),
          el('span', { class: 'tree-label', text: relation.name }),
          el('span', { class: 'tree-meta', text: relation.kind === 'S' ? '' : formatCount(relation.rows) }),
        ]);
        children.append(link);
      }
      if (!matched.length) {
        children.append(el('div', { class: 'tree-empty', text: 'No relations' }));
      }
      group.append(children);
      treeEl.append(group);
    }

    if (!visibleGroups) {
      treeEl.append(el('div', { class: 'tree-empty', text: query ? 'No tables match your filter.' : 'No schemas found.' }));
    }
    treeEl.scrollTop = scrollTop;
  }

  let treeFilterTimer = null;
  if (treeFilter) {
    treeFilter.addEventListener('input', () => {
      clearTimeout(treeFilterTimer);
      treeFilterTimer = setTimeout(() => {
        tree.query = treeFilter.value;
        renderTree();
      }, 90);
    });
  }
  treeRefresh?.addEventListener('click', () => {
    treeRefresh.classList.add('spinning');
    loadTree(true).finally(() => treeRefresh.classList.remove('spinning'));
  });

  /* ---------------------------- command palette ---------------------------- */
  const palette = $('#command-palette');
  const paletteInput = $('#palette-input');
  const paletteResults = $('#palette-results');
  const paletteState = { items: [], filtered: [], selected: 0, loading: false };

  function paletteShortcutLabel() {
    return /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘K' : 'Ctrl K';
  }

  function staticActions() {
    const db = tree.db;
    const actions = [
      ...(document.body.dataset.role === 'admin' ? [{ group: 'Go to', title: 'Server overview', sub: 'Version, databases and activity', href: '/server', icon: 'server' }] : []),
      { group: 'Go to', title: 'Databases', sub: 'All databases on this server', href: '/databases', icon: 'database' },
    ];
    if (db) {
      actions.push(
        ...(document.body.dataset.sqlEnabled === 'true' ? [{ group: 'Go to', title: 'SQL editor', sub: `Run queries on ${db}`, href: `/db/${encodeURIComponent(db)}/sql`, icon: 'terminal' }] : []),
        ...(document.body.dataset.role === 'admin' ? [{ group: 'Actions', title: 'New table', sub: `Create a table in ${db}`, href: `/db/${encodeURIComponent(db)}/new-table`, icon: 'plus' }] : []),
        ...(document.body.dataset.importEnabled === 'true' ? [{ group: 'Actions', title: 'Import SQL', sub: `Run a script against ${db}`, href: `/db/${encodeURIComponent(db)}/import`, icon: 'upload' }] : []),
        ...(document.body.dataset.exportEnabled === 'true' ? [{ group: 'Actions', title: 'Export database', sub: `Dump ${db} as SQL`, href: `/db/${encodeURIComponent(db)}/export`, icon: 'download' }] : []),
      );
    }
    if (tree.table) {
      actions.push({
        group: 'Actions',
        title: `Open ${tree.table}`,
        sub: 'Browse rows in the current table',
        href: `/db/${encodeURIComponent(tree.db)}/t/${encodeURIComponent(tree.table)}/browse?schema=${encodeURIComponent(tree.schema)}`,
        icon: 'rows',
      });
    }
    return actions;
  }

  function buildPaletteItems(data) {
    const items = staticActions();
    if (!data) return items;
    if (data.scope === 'server') {
      for (const database of data.databases || []) {
        items.push({
          group: 'Databases',
          title: database.name,
          sub: `${database.owner || 'database'}${database.size ? ` · ${formatBytes(database.size)}` : ''}`,
          href: `/db/${encodeURIComponent(database.name)}`,
          icon: 'database',
        });
      }
      return items;
    }
    for (const schema of data.schemas || []) {
      for (const relation of schema.relations || []) {
        const tab = relation.kind === 'S' ? 'structure' : 'browse';
        items.push({
          group: 'Tables & views',
          title: relation.name,
          sub: `${schema.name} · ${relation.label}${relation.kind !== 'S' && relation.rows ? ` · ${formatCount(relation.rows)} rows` : ''}`,
          href: `/db/${encodeURIComponent(data.database)}/t/${encodeURIComponent(relation.name)}/${tab}?schema=${encodeURIComponent(schema.name)}`,
          icon: relationIcon(relation.kind),
        });
      }
    }
    return items;
  }

  function filterItems(query) {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return paletteState.items;
    return paletteState.items
      .map((item) => {
        const haystack = `${item.title} ${item.sub} ${item.group}`.toLowerCase();
        if (!tokens.every((token) => haystack.includes(token))) return null;
        const title = item.title.toLowerCase();
        let score = 0;
        if (title === query.toLowerCase()) score += 6;
        if (title.startsWith(tokens[0])) score += 3;
        if (title.includes(tokens[0])) score += 1;
        return { item, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
  }

  function renderPalette() {
    if (!paletteResults) return;
    paletteResults.replaceChildren();

    if (paletteState.loading) {
      paletteResults.append(el('div', { class: 'palette-empty', text: 'Loading…' }));
      return;
    }
    const items = paletteState.filtered;
    if (!items.length) {
      paletteResults.append(el('div', { class: 'palette-empty', text: 'No matches. Try a table name or command.' }));
      return;
    }
    let currentGroup = '';
    items.forEach((item, index) => {
      if (item.group !== currentGroup) {
        currentGroup = item.group;
        paletteResults.append(el('div', { class: 'palette-group-label', text: currentGroup }));
      }
      const button = el('button', {
        type: 'button',
        class: `palette-item${index === paletteState.selected ? ' selected' : ''}`,
        'data-index': String(index),
      }, [
        icon(item.icon),
        el('span', { class: 'palette-copy' }, [
          el('strong', { text: item.title }),
          el('small', { text: item.sub }),
        ]),
        el('span', { class: 'palette-enter', text: '↵' }),
      ]);
      button.addEventListener('click', () => navigatePalette(index));
      button.addEventListener('mousemove', () => selectPalette(index, false));
      paletteResults.append(button);
    });
    const selected = paletteResults.querySelector('.palette-item.selected');
    if (selected) selected.scrollIntoView({ block: 'nearest' });
  }

  function selectPalette(index, rerender = true) {
    const count = paletteState.filtered.length;
    if (!count) return;
    paletteState.selected = (index + count) % count;
    if (rerender) renderPalette();
    else {
      const nodes = $$('.palette-item', paletteResults);
      nodes.forEach((node) => node.classList.toggle('selected', Number(node.dataset.index) === paletteState.selected));
    }
  }

  function navigatePalette(index) {
    const item = paletteState.filtered[index];
    if (item) window.location.href = item.href;
  }

  function applyPaletteQuery() {
    paletteState.filtered = filterItems(paletteInput.value);
    paletteState.selected = 0;
    renderPalette();
  }

  async function openPalette() {
    if (!palette) return;
    closeSidebar();
    palette.hidden = false;
    paletteInput.value = '';
    paletteState.filtered = [];
    paletteState.selected = 0;
    paletteState.loading = true;
    paletteState.items = staticActions();
    renderPalette();
    paletteInput.focus();
    const data = tree.data || (await loadTree(false));
    paletteState.items = buildPaletteItems(data);
    paletteState.loading = false;
    applyPaletteQuery();
  }

  function closePalette() {
    if (palette) palette.hidden = true;
  }

  for (const opener of $$('[data-command-open]')) opener.addEventListener('click', openPalette);
  palette?.addEventListener('click', (event) => { if (event.target === palette) closePalette(); });
  paletteInput?.addEventListener('input', applyPaletteQuery);
  paletteInput?.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); selectPalette(paletteState.selected + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); selectPalette(paletteState.selected - 1); }
    else if (event.key === 'Enter') { event.preventDefault(); navigatePalette(paletteState.selected); }
    else if (event.key === 'Escape') { event.preventDefault(); closePalette(); }
  });

  document.addEventListener('keydown', (event) => {
    const meta = event.metaKey || event.ctrlKey;
    if (meta && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (palette?.hidden) openPalette();
      else closePalette();
      return;
    }
    if (event.key === 'Escape') {
      closePalette();
      closeSidebar();
    }
    const target = event.target;
    const typing = target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable);
    if (event.key === '/' && !typing && !meta) {
      event.preventDefault();
      treeFilter?.focus();
    }
  });

  /* ---------------------------- browse filters ---------------------------- */
  const filterRows = $('[data-filter-rows]');
  const filterTemplate = $('#filter-row-template');
  $('[data-filter-add]')?.addEventListener('click', () => {
    if (!filterRows || !filterTemplate) return;
    const row = filterTemplate.content.firstElementChild.cloneNode(true);
    filterRows.append(row);
    row.querySelector('select')?.focus();
  });
  document.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-filter-remove]');
    if (!remove || !filterRows) return;
    const row = remove.closest('[data-filter-row]');
    if (!row) return;
    if (filterRows.children.length > 1) row.remove();
    else {
      const select = row.querySelector('select[name="f_col"]');
      const op = row.querySelector('select[name="f_op"]');
      const value = row.querySelector('input[name="f_val"]');
      if (select) select.value = '';
      if (op) op.value = 'eq';
      if (value) value.value = '';
    }
  });
  for (const select of $$('[data-auto-submit]')) {
    select.addEventListener('change', () => select.form?.requestSubmit());
  }

  /* ---------------------------- insert / edit rows ---------------------------- */
  function syncFieldRow(row) {
    if (!row) return;
    const include = row.querySelector('[data-include]');
    const nullBox = row.querySelector('[data-null]');
    const value = row.querySelector('[data-value]');
    if (!value) return;
    if (include && !include.checked) {
      value.disabled = true;
      if (nullBox) { nullBox.disabled = true; nullBox.checked = false; }
      return;
    }
    if (nullBox && nullBox.dataset.locked === '1') {
      nullBox.disabled = true;
      value.disabled = false;
      return;
    }
    if (nullBox) nullBox.disabled = false;
    value.disabled = Boolean(nullBox?.checked);
  }

  for (const row of $$('.insert-row')) {
    const nullBox = row.querySelector('[data-null]');
    if (nullBox && nullBox.disabled) nullBox.dataset.locked = '1';
    syncFieldRow(row);
  }
  document.addEventListener('change', (event) => {
    if (event.target.matches('[data-include], [data-null]')) {
      syncFieldRow(event.target.closest('.insert-row'));
    }
  });

  /* ---------------------------- table filters ---------------------------- */
  for (const input of $$('[data-table-filter]')) {
    const table = document.getElementById(input.dataset.tableFilter);
    if (!table) continue;
    const rows = $$('tbody tr', table);
    input.addEventListener('input', () => {
      const query = input.value.trim().toLowerCase();
      for (const row of rows) {
        const haystack = (row.dataset.filterText || row.textContent || '').toLowerCase();
        row.style.display = !query || haystack.includes(query) ? '' : 'none';
      }
    });
  }

  /* ---------------------------- export toggles ---------------------------- */
  const exportForm = $('[data-export-form]');
  if (exportForm) {
    const update = () => {
      const format = exportForm.querySelector('input[name="format"]:checked')?.value || 'sql';
      for (const node of $$('[data-csv-only]', exportForm)) node.hidden = format !== 'csv';
      for (const node of $$('[data-sql-only]', exportForm)) node.hidden = format !== 'sql';
      const structure = exportForm.querySelector('input[name="structure"]');
      if (structure) structure.disabled = format === 'csv';
    };
    exportForm.addEventListener('change', update);
    update();
  }

  /* ---------------------------- file drop ---------------------------- */
  const fileDrop = $('[data-file-drop]');
  const fileInput = $('[data-file-input]');
  const fileLabel = $('[data-file-label]');
  function setFileName() {
    if (!fileLabel || !fileInput) return;
    const file = fileInput.files?.[0];
    fileLabel.textContent = file ? file.name : 'Choose a .sql file';
  }
  fileInput?.addEventListener('change', setFileName);
  if (fileDrop && fileInput) {
    for (const type of ['dragenter', 'dragover']) {
      fileDrop.addEventListener(type, (event) => {
        event.preventDefault();
        fileDrop.classList.add('dragover');
      });
    }
    for (const type of ['dragleave', 'drop']) {
      fileDrop.addEventListener(type, (event) => {
        event.preventDefault();
        fileDrop.classList.remove('dragover');
      });
    }
    fileDrop.addEventListener('drop', (event) => {
      const files = event.dataTransfer?.files;
      if (files?.length) {
        const transfer = new DataTransfer();
        transfer.items.add(files[0]);
        fileInput.files = transfer.files;
        setFileName();
      }
    });
  }

  /* ---------------------------- boot ---------------------------- */
  if (treeEl) loadTree(false);
  window.ps = { icon, el, formatCount, loadTree, openPalette, closePalette, formatBytes };
})();

