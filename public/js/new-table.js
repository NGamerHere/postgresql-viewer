/* New table builder */
(function () {
  'use strict';

  const form = document.querySelector('[data-table-builder]');
  if (!form) return;

  const rowsContainer = form.querySelector('[data-column-rows]');
  const template = document.getElementById('column-row-template');
  const countInput = document.getElementById('column-count');
  const preview = document.getElementById('table-sql-preview');
  const tableNameInput = form.querySelector('[data-table-name]');
  const schemaSelect = form.querySelector('select[name="schema"]');
  const addButton = form.querySelector('[data-add-column]');

  function rows() {
    return [...rowsContainer.querySelectorAll('[data-column-row]')];
  }

  function maxIndex() {
    let max = -1;
    for (const row of rows()) {
      for (const input of row.querySelectorAll('[name]')) {
        const match = input.name.match(/_(\d+)$/);
        if (match) max = Math.max(max, Number(match[1]));
      }
    }
    return max;
  }

  function updateCount() {
    if (countInput) countInput.value = String(maxIndex() + 1);
  }

  function replaceIndex(node, index) {
    for (const element of [node, ...node.querySelectorAll('*')]) {
      if (element.name) element.name = element.name.replace(/__i__/g, String(index));
      for (const attr of ['id', 'for']) {
        if (element.hasAttribute && element.hasAttribute(attr)) {
          element.setAttribute(attr, element.getAttribute(attr).replace(/__i__/g, String(index)));
        }
      }
    }
  }

  function addRow() {
    if (!template) return;
    const index = maxIndex() + 1;
    const node = template.content.firstElementChild.cloneNode(true);
    replaceIndex(node, index);
    rowsContainer.append(node);
    updateCount();
    updatePreview();
    node.querySelector('input')?.focus();
  }

  addButton?.addEventListener('click', addRow);

  rowsContainer?.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-column]');
    if (!remove) return;
    const row = remove.closest('[data-column-row]');
    if (!row) return;
    if (rows().length === 1) {
      for (const input of row.querySelectorAll('input[type="text"]')) input.value = '';
      for (const checkbox of row.querySelectorAll('input[type="checkbox"]')) checkbox.checked = false;
    } else {
      row.remove();
    }
    updateCount();
    updatePreview();
  });

  rowsContainer?.addEventListener('change', (event) => {
    if (event.target.name?.startsWith('c_pk_') && event.target.checked) {
      const row = event.target.closest('[data-column-row]');
      const notNull = row?.querySelector('input[name^="c_notnull_"]');
      if (notNull) notNull.checked = true;
    }
    updatePreview();
  });

  rowsContainer?.addEventListener('input', updatePreview);
  tableNameInput?.addEventListener('input', updatePreview);
  schemaSelect?.addEventListener('change', updatePreview);

  function quoteIdent(name) {
    return `"${String(name).replace(/"/g, '""')}"`;
  }

  function updatePreview() {
    if (!preview) return;
    const schema = schemaSelect?.value || 'public';
    const table = (tableNameInput?.value || '').trim() || 'table_name';
    const lines = [];
    const primaryKey = [];

    for (const row of rows()) {
      const name = row.querySelector('input[name^="c_name_"]')?.value.trim();
      if (!name) continue;
      let type = row.querySelector('input[name^="c_type_"]')?.value.trim() || 'text';
      const length = row.querySelector('input[name^="c_len_"]')?.value.trim();
      if (length && !type.includes('(')) type += `(${length})`;
      const notNull = row.querySelector('input[name^="c_notnull_"]')?.checked;
      const pk = row.querySelector('input[name^="c_pk_"]')?.checked;
      const defaultValue = row.querySelector('input[name^="c_default_"]')?.value.trim();

      let line = `  ${quoteIdent(name)} ${type}`;
      if (defaultValue) line += ` DEFAULT ${defaultValue}`;
      if (notNull || pk) line += ' NOT NULL';
      lines.push(line);
      if (pk) primaryKey.push(name);
    }

    if (primaryKey.length) {
      lines.push(`  CONSTRAINT ${quoteIdent(`${table}_pkey`)} PRIMARY KEY (${primaryKey.map(quoteIdent).join(', ')})`);
    }

    if (!lines.length) {
      preview.textContent = 'CREATE TABLE …';
      return;
    }
    preview.textContent = `CREATE TABLE ${quoteIdent(schema)}.${quoteIdent(table)} (\n${lines.join(',\n')}\n);`;
  }

  updateCount();
  updatePreview();
})();
