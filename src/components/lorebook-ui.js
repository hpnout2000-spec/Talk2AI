/* ════════════════════════════════════════════════════════════════════
   Lorebook UI — Spatial Master-Detail Manager & Global Settings
   ════════════════════════════════════════════════════════════════════ */

import { lorebookStore } from '../services/lorebook-store.js';
import { chatStore } from '../services/chat-store.js';
import { escapeHtml } from '../utils/helpers.js';

const DEFAULT_GLOBAL_SETTINGS = {
  scanDepth: 50,
  contextPercent: 25,
  budgetCap: 500,
  minActivations: 0,
  maxDepth: 0,
  maxRecursionSteps: 0,
  insertionStrategy: 'Character Lore First',
  includeNames: true,
  recursiveScan: true,
  caseSensitive: false,
  matchWholeWords: true,
  useGroupScoring: false,
  alertOnOverflow: false,
};

let currentView = 'book'; // 'book' | 'global'
let currentBookId = null;
let currentRenderedBook = null;
let selectedEntryId = null;
let bookSearchQuery = '';
let entrySearchQuery = '';
let entryFilterMode = 'all'; // 'all' | 'enabled' | 'constant'
let listenersBound = false;
let activeSessionLorebooks = {};

function estimateTokens(text) {
  if (!text) return 0;
  const hasCyrillic = /[а-яА-ЯёЁ]/.test(text);
  return Math.ceil(String(text).length / (hasCyrillic ? 2.2 : 3.6));
}

function getActiveSessionId() {
  try {
    return chatStore.getCurrentSession()?.id || 'default';
  } catch {
    return 'default';
  }
}

async function refreshActiveSessionMap() {
  try {
    activeSessionLorebooks = await lorebookStore.getActiveLorebooksForSession(getActiveSessionId());
  } catch {
    activeSessionLorebooks = {};
  }
}

async function confirmDialog(title, message) {
  if (typeof window.showConfirm === 'function') {
    try {
      return await window.showConfirm(title, message);
    } catch { /* fall through */ }
  }
  return window.confirm(message || title);
}

function triggerImportFilePicker() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.onchange = async (evt) => {
    const file = evt.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const data = JSON.parse(event.target.result);
        let name = data.name || file.name.replace(/\.json$/i, '');
        let description = data.description || data.character_book?.description || data.data?.character_book?.description || '';
        const entries = [];

        const mapSTEntry = (ent, index) => {
          let keys = ent.keys || ent.key || ent.extensions?.keys || ent.extensions?.key || [];
          if (typeof keys === 'string') keys = keys.split(',').map(s => s.trim()).filter(Boolean);
          if (!Array.isArray(keys)) keys = [];

          let filter = ent.secondary_keys || ent.secondaryKeys || ent.keysecondary || ent.filter || ent.extensions?.secondary_keys || ent.extensions?.keysecondary || ent.extensions?.filter || [];
          if (typeof filter === 'string') filter = filter.split(',').map(s => s.trim()).filter(Boolean);
          if (!Array.isArray(filter)) filter = [];

          const rawPos = ent.position ?? ent.extensions?.position;
          let position = 'Before Char';
          if (rawPos === 1 || rawPos === '1' || rawPos === 'after_char' || rawPos === 'After Char') position = 'After Char';
          else if (rawPos === 2 || rawPos === '2' || rawPos === 'top' || rawPos === 'an_top' || rawPos === 'Top') position = 'Top';
          else if (rawPos === 3 || rawPos === '3' || rawPos === 'bottom' || rawPos === 'an_bottom' || rawPos === 'Bottom') position = 'Bottom';

          const rawLogic =
            ent.selectiveLogic ??
            ent.selective_logic ??
            ent.logic ??
            ent.extensions?.selectiveLogic ??
            ent.extensions?.selective_logic ??
            ent.extensions?.logic;
          let logic = 'AND ANY';
          if (rawLogic === 1 || rawLogic === '1' || rawLogic === 'NOT ALL' || rawLogic === 'NOT_ALL') logic = 'NOT ALL';
          else if (rawLogic === 2 || rawLogic === '2' || rawLogic === 'AND ALL' || rawLogic === 'AND_ALL') logic = 'AND ALL';
          else if (rawLogic === 3 || rawLogic === '3' || rawLogic === 'NOT ANY' || rawLogic === 'NOT_ANY') logic = 'NOT ANY';
          else if (rawLogic === 0 || rawLogic === '0' || rawLogic === 'AND ANY' || rawLogic === 'AND_ANY') logic = 'AND ANY';

          const rawOrder =
            ent.insertion_order ??
            ent.order ??
            ent.priority ??
            ent.insertionOrder ??
            ent.extensions?.insertion_order ??
            ent.extensions?.order ??
            ent.extensions?.priority ??
            ent.displayIndex ??
            ent.display_index ??
            100;
          const numOrder = Number(rawOrder);
          const order = !Number.isNaN(numOrder) ? numOrder : 100;

          let triggerPercent = 100;
          const useProb =
            ent.useProbability ??
            ent.use_probability ??
            ent.extensions?.useProbability ??
            ent.extensions?.use_probability;
          if (useProb === false) {
            triggerPercent = 100;
          } else {
            const rawProb =
              ent.probability ??
              ent.extensions?.probability ??
              ent.chance ??
              ent.extensions?.chance ??
              ent.triggerPercent ??
              ent.trigger_percent ??
              ent.trigger ??
              ent.extensions?.trigger;
            if (rawProb !== undefined && rawProb !== null && rawProb !== '') {
              const numProb = Number(rawProb);
              triggerPercent = !Number.isNaN(numProb) ? Math.max(0, Math.min(100, numProb)) : 100;
            }
          }

          const isConstant = !!(ent.constant || ent.extensions?.constant || ent.strategy === 'constant' || ent.selective === false);

          return {
            ...lorebookStore.createEntry(),
            id: ent.uid != null ? String(ent.uid) : `${Date.now()}_${index}`,
            keys,
            filter,
            content: ent.content || ent.text || ent.extensions?.content || '',
            enabled: ent.enabled !== false && ent.disable !== true && ent.disabled !== true,
            memo: ent.comment || ent.name || ent.memo || ent.extensions?.comment || ent.extensions?.name || '',
            strategy: isConstant ? 'constant' : 'selective',
            constant: isConstant,
            position,
            logic,
            inclusionGroup: ent.group || ent.inclusionGroup || ent.extensions?.group || ent.extensions?.inclusionGroup || '',
            groupWeight: Number(ent.groupWeight ?? ent.group_weight ?? ent.weight ?? ent.extensions?.groupWeight ?? ent.extensions?.group_weight ?? 100) || 100,
            sticky: Number(ent.sticky ?? ent.extensions?.sticky ?? 0) || 0,
            cooldown: Number(ent.cooldown ?? ent.extensions?.cooldown ?? 0) || 0,
            delay: Number(ent.delay ?? ent.extensions?.delay ?? 0) || 0,
            depth: Number(ent.depth ?? ent.extensions?.depth ?? 4) || 4,
            triggerPercent,
            order,
          };
        };

        let entriesData = [];
        if (data.character_book?.entries) {
          entriesData = Array.isArray(data.character_book.entries) ? data.character_book.entries : Object.values(data.character_book.entries);
          if (data.character_book.name) name = data.character_book.name;
        } else if (data.data?.character_book?.entries) {
          entriesData = Array.isArray(data.data.character_book.entries) ? data.data.character_book.entries : Object.values(data.data.character_book.entries);
          if (data.data.character_book.name) name = data.data.character_book.name;
        } else if (data.world_info?.entries) {
          entriesData = Array.isArray(data.world_info.entries) ? data.world_info.entries : Object.values(data.world_info.entries);
          if (data.world_info.name) name = data.world_info.name;
        } else if (data.data?.entries) {
          entriesData = Array.isArray(data.data.entries) ? data.data.entries : Object.values(data.data.entries);
          if (data.data.name) name = data.data.name;
        } else if (data.entries) {
          entriesData = Array.isArray(data.entries) ? data.entries : Object.values(data.entries);
        } else if (Array.isArray(data)) {
          entriesData = data;
        }

        entriesData.forEach((ent, index) => entries.push(mapSTEntry(ent, index)));

        const book = await lorebookStore.save({ name, description, entries, favorite: false });
        currentView = 'book';
        currentBookId = book.id;
        selectedEntryId = entries[0]?.id || null;
        await renderLorebookEditorList();
        if (window.renderChatLorebooksList) window.renderChatLorebooksList();
        if (window.showToast) window.showToast(`Imported "${name}" (${entries.length} entries)`, 'success');
      } catch (err) {
        console.error('Lorebook import error:', err);
        if (window.showToast) window.showToast('Failed to import JSON lorebook', 'error');
      }
    };
    reader.readAsText(file);
  };
  input.click();
}

async function createNewLorebook() {
  try {
    const book = await lorebookStore.save({ name: 'New Lorebook', description: '', entries: [] });
    currentView = 'book';
    currentBookId = book.id;
    selectedEntryId = null;
    await renderLorebookEditorList();
    if (window.renderChatLorebooksList) window.renderChatLorebooksList();
    const nameInput = document.getElementById('lorebook-edit-name');
    if (nameInput) {
      nameInput.focus();
      nameInput.select();
    }
  } catch (err) {
    if (window.showToast) window.showToast('Error: ' + err.message, 'error');
  }
}

function exportCurrentLorebook() {
  if (!currentRenderedBook) return;
  const book = currentRenderedBook;
  const payload = {
    name: book.name || 'Untitled Lorebook',
    description: book.description || '',
    entries: (book.entries || []).reduce((acc, ent, idx) => {
      acc[String(idx)] = {
        uid: idx,
        key: ent.keys || [],
        keysecondary: ent.filter || [],
        comment: ent.memo || '',
        content: ent.content || '',
        constant: ent.strategy === 'constant' || !!ent.constant,
        selective: !(ent.strategy === 'constant' || !!ent.constant),
        selectiveLogic: ent.logic === 'NOT ALL' ? 1 : ent.logic === 'AND ALL' ? 2 : ent.logic === 'NOT ANY' ? 3 : 0,
        order: Number(ent.order ?? 100),
        position: ent.position === 'After Char' ? 1 : ent.position === 'Top' ? 2 : ent.position === 'Bottom' ? 3 : 0,
        disable: ent.enabled === false,
        probability: Number(ent.triggerPercent ?? 100),
        useProbability: true,
        depth: Number(ent.depth ?? 4),
        group: ent.inclusionGroup || '',
        groupWeight: Number(ent.groupWeight ?? 100),
        sticky: Number(ent.sticky ?? 0),
        cooldown: Number(ent.cooldown ?? 0),
        delay: Number(ent.delay ?? 0),
      };
      return acc;
    }, {}),
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = (book.name || 'lorebook').replace(/[^a-z0-9а-яё_-]+/gi, '_').replace(/^_+|_+$/g, '') || 'lorebook';
  a.href = url;
  a.download = `${safeName}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  if (window.showToast) window.showToast(`Exported "${book.name}"`, 'success');
}

export function initLorebookButtons() {
  bindGlobalSettings();

  if (!listenersBound) {
    listenersBound = true;
    const handleExternalUpdate = () => {
      bindGlobalSettings();
      const modal = document.getElementById('lorebook-editor-modal');
      if (modal && !modal.classList.contains('hidden')) {
        renderLorebookEditorList();
      }
    };
    window.addEventListener('local-sync-applied', handleExternalUpdate);
    window.addEventListener('lorebooks-updated', handleExternalUpdate);
  }

  const btnNew = document.getElementById('btn-lorebook-new');
  const btnEmptyNew = document.getElementById('btn-lorebook-empty-new');
  const btnImport = document.getElementById('btn-lorebook-import');
  const btnEmptyImport = document.getElementById('btn-lorebook-empty-import');
  const btnExport = document.getElementById('btn-lorebook-export');
  const btnNavGlobal = document.getElementById('btn-lorebook-nav-global');
  const btnResetGlobal = document.getElementById('btn-lorebook-reset-global');
  const bookSearchInput = document.getElementById('lorebook-search-input');
  const entrySearchInput = document.getElementById('lorebook-entry-search');
  const filterWrap = document.getElementById('lorebook-entry-filters');

  if (btnNew) {
    btnNew.onclick = (e) => { e.preventDefault(); e.stopPropagation(); createNewLorebook(); };
  }
  if (btnEmptyNew) {
    btnEmptyNew.onclick = (e) => { e.preventDefault(); e.stopPropagation(); createNewLorebook(); };
  }
  if (btnImport) {
    btnImport.onclick = (e) => { e.preventDefault(); e.stopPropagation(); triggerImportFilePicker(); };
  }
  if (btnEmptyImport) {
    btnEmptyImport.onclick = (e) => { e.preventDefault(); e.stopPropagation(); triggerImportFilePicker(); };
  }
  if (btnExport) {
    btnExport.onclick = (e) => { e.preventDefault(); e.stopPropagation(); exportCurrentLorebook(); };
  }

  if (btnNavGlobal) {
    btnNavGlobal.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      currentView = 'global';
      updateWorkspaceView();
      renderSidebarListOnly();
    };
  }

  if (btnResetGlobal) {
    btnResetGlobal.onclick = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      await lorebookStore.saveSettings({ ...DEFAULT_GLOBAL_SETTINGS });
      bindGlobalSettings();
      if (window.showToast) window.showToast('Global lorebook settings reset to defaults', 'info');
    };
  }

  if (bookSearchInput) {
    bookSearchInput.value = bookSearchQuery;
    bookSearchInput.oninput = (e) => {
      bookSearchQuery = e.target.value || '';
      renderSidebarListOnly();
    };
  }

  if (entrySearchInput) {
    entrySearchInput.value = entrySearchQuery;
    entrySearchInput.oninput = (e) => {
      entrySearchQuery = e.target.value || '';
      if (currentRenderedBook) renderEntriesList(currentRenderedBook);
    };
  }

  if (filterWrap) {
    filterWrap.onclick = (e) => {
      const btn = e.target.closest('.lb-filter-pill');
      if (!btn) return;
      entryFilterMode = btn.dataset.filter || 'all';
      filterWrap.querySelectorAll('.lb-filter-pill').forEach(p => {
        p.classList.toggle('active', p === btn);
      });
      if (currentRenderedBook) renderEntriesList(currentRenderedBook);
    };
  }
}

function bindGlobalSettings() {
  const settings = lorebookStore.getSettings();

  const binds = [
    { id: 'wi-global-scan', key: 'scanDepth', valId: 'wi-global-scan-val' },
    { id: 'wi-global-budget', key: 'budgetCap', valId: 'wi-global-budget-val' },
    { id: 'wi-global-maxdepth', key: 'maxDepth', valId: 'wi-global-maxdepth-val' },
    { id: 'wi-global-context', key: 'contextPercent', valId: 'wi-global-context-val' },
    { id: 'wi-global-min', key: 'minActivations', valId: 'wi-global-min-val' },
    { id: 'wi-global-recurse', key: 'maxRecursionSteps', valId: 'wi-global-recurse-val' },
  ];

  binds.forEach(b => {
    const el = document.getElementById(b.id);
    const valEl = document.getElementById(b.valId);
    if (!el) return;
    const val = settings[b.key] ?? DEFAULT_GLOBAL_SETTINGS[b.key] ?? 0;
    el.value = val;
    if (valEl) valEl.textContent = String(val);

    el.oninput = (e) => {
      if (valEl) valEl.textContent = e.target.value;
    };
    el.onchange = async (e) => {
      await lorebookStore.saveSettings({ [b.key]: Number(e.target.value) });
    };
  });

  const select = document.getElementById('wi-global-strategy');
  if (select) {
    select.value = settings.insertionStrategy || 'Character Lore First';
    select.onchange = async (e) => {
      await lorebookStore.saveSettings({ insertionStrategy: e.target.value });
    };
  }

  const toggles = [
    { id: 'wi-global-names', key: 'includeNames' },
    { id: 'wi-global-recursive', key: 'recursiveScan' },
    { id: 'wi-global-case', key: 'caseSensitive' },
    { id: 'wi-global-words', key: 'matchWholeWords' },
    { id: 'wi-global-groups', key: 'useGroupScoring' },
    { id: 'wi-global-overflow', key: 'alertOnOverflow' },
  ];

  toggles.forEach(t => {
    const el = document.getElementById(t.id);
    if (!el) return;
    el.checked = !!settings[t.key];
    el.onchange = async (e) => {
      await lorebookStore.saveSettings({ [t.key]: e.target.checked });
    };
  });
}

function updateWorkspaceView() {
  const emptyView = document.getElementById('lorebook-editor-empty');
  const contentView = document.getElementById('lorebook-editor-content');
  const globalView = document.getElementById('lorebook-global-view');
  const navGlobal = document.getElementById('btn-lorebook-nav-global');

  if (navGlobal) navGlobal.classList.toggle('active', currentView === 'global');

  if (currentView === 'global') {
    if (emptyView) emptyView.style.display = 'none';
    if (contentView) contentView.style.display = 'none';
    if (globalView) globalView.style.display = 'flex';
    bindGlobalSettings();
    return;
  }

  if (globalView) globalView.style.display = 'none';
  if (!currentRenderedBook) {
    if (emptyView) emptyView.style.display = 'flex';
    if (contentView) contentView.style.display = 'none';
  } else {
    if (emptyView) emptyView.style.display = 'none';
    if (contentView) contentView.style.display = 'flex';
  }
}

function renderSidebarListOnly() {
  const container = document.getElementById('lorebook-list');
  const countEl = document.getElementById('lorebook-library-count');
  if (!container) return;

  const allBooks = lorebookStore.getAll() || [];
  if (countEl) countEl.textContent = String(allBooks.length);

  const q = bookSearchQuery.trim().toLowerCase();
  const filtered = q
    ? allBooks.filter(b => (b.name || '').toLowerCase().includes(q) || (b.description || '').toLowerCase().includes(q))
    : allBooks;

  container.innerHTML = '';

  if (filtered.length === 0) {
    container.innerHTML = `<div class="lb-entries-empty">${allBooks.length === 0 ? 'No lorebooks yet.' : 'No matching lorebooks.'}</div>`;
    return;
  }

  // Sort: favorites first, then active in current chat, then name
  const sorted = [...filtered].sort((a, b) => {
    if (!!b.favorite !== !!a.favorite) return b.favorite ? 1 : -1;
    if (!!activeSessionLorebooks[b.id] !== !!activeSessionLorebooks[a.id]) {
      return activeSessionLorebooks[b.id] ? 1 : -1;
    }
    return (a.name || '').localeCompare(b.name || '');
  });

  sorted.forEach(book => {
    const isSelected = currentView === 'book' && currentBookId === book.id;
    const isActiveInChat = !!activeSessionLorebooks[book.id];
    const entryCount = (book.entries || []).length;

    const el = document.createElement('div');
    el.className = `lb-book-item${isSelected ? ' active' : ''}`;
    el.innerHTML = `
      <div class="lb-book-item-main">
        <div class="lb-book-item-name">
          ${isActiveInChat ? '<span class="lb-book-active-dot" title="Active in current chat"></span>' : ''}
          <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(book.name || 'Untitled')}</span>
          ${book.favorite ? '<span class="lb-book-star" title="Favorite">★</span>' : ''}
        </div>
        <div class="lb-book-item-meta">
          <span>${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}</span>
          ${isActiveInChat ? '<span>· Active</span>' : ''}
        </div>
      </div>
      <button type="button" class="lb-book-del-btn" title="Delete lorebook" aria-label="Delete lorebook">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>
      </button>
    `;

    el.querySelector('.lb-book-del-btn').onclick = async (e) => {
      e.stopPropagation();
      e.preventDefault();
      const ok = await confirmDialog('Delete Lorebook', `Delete lorebook "${book.name || 'Untitled'}" and all its entries?`);
      if (!ok) return;
      await lorebookStore.delete(book.id);
      if (currentBookId === book.id) {
        currentBookId = null;
        currentRenderedBook = null;
        selectedEntryId = null;
      }
      await renderLorebookEditorList();
      if (window.renderChatLorebooksList) window.renderChatLorebooksList();
      if (window.syncLorebookIndicators) window.syncLorebookIndicators();
    };

    el.onclick = () => {
      currentView = 'book';
      if (currentBookId !== book.id) {
        currentBookId = book.id;
        selectedEntryId = book.entries?.[0]?.id || null;
        entrySearchQuery = '';
        const esInput = document.getElementById('lorebook-entry-search');
        if (esInput) esInput.value = '';
      }
      renderSidebarListOnly();
      renderEditorPanel(lorebookStore.get(currentBookId) || null);
    };

    container.appendChild(el);
  });
}

export async function renderLorebookEditorList() {
  const container = document.getElementById('lorebook-list');
  if (!container) return;

  const allBooks = await lorebookStore.load();
  await refreshActiveSessionMap();

  if (allBooks.length === 0) {
    currentBookId = null;
    currentRenderedBook = null;
    selectedEntryId = null;
  } else if (currentBookId && !lorebookStore.get(currentBookId)) {
    currentBookId = allBooks[0].id;
    selectedEntryId = allBooks[0].entries?.[0]?.id || null;
  } else if (!currentBookId && currentView === 'book') {
    // Auto-select first book so user doesn't stare at an empty pane unnecessarily
    currentBookId = allBooks[0].id;
    selectedEntryId = allBooks[0].entries?.[0]?.id || null;
  }

  renderSidebarListOnly();

  if (currentView === 'global') {
    updateWorkspaceView();
  } else {
    const activeBook = currentBookId ? lorebookStore.get(currentBookId) : null;
    renderEditorPanel(activeBook || null);
  }
}

function renderEditorPanel(book) {
  currentRenderedBook = book;
  updateWorkspaceView();

  if (!book || currentView === 'global') return;

  const editName = document.getElementById('lorebook-edit-name');
  const editDesc = document.getElementById('lorebook-edit-description');
  const editFav = document.getElementById('lorebook-edit-favorite');
  const favPill = document.getElementById('lorebook-favorite-pill');
  const editActive = document.getElementById('lorebook-edit-active');
  const activePill = document.getElementById('lorebook-active-pill');
  const btnAddEntry = document.getElementById('btn-lorebook-add-entry');

  if (editName) {
    editName.value = book.name || '';
    editName.onchange = async (e) => {
      if (!currentRenderedBook) return;
      currentRenderedBook.name = e.target.value.trim() || 'Untitled Lorebook';
      editName.value = currentRenderedBook.name;
      await lorebookStore.save(currentRenderedBook);
      renderSidebarListOnly();
      if (window.renderChatLorebooksList) window.renderChatLorebooksList();
      if (window.syncLorebookIndicators) window.syncLorebookIndicators();
    };
  }

  if (editDesc) {
    editDesc.value = book.description || '';
    editDesc.onchange = async (e) => {
      if (!currentRenderedBook) return;
      currentRenderedBook.description = e.target.value;
      await lorebookStore.save(currentRenderedBook);
    };
  }

  if (editFav) {
    editFav.checked = !!book.favorite;
    if (favPill) favPill.classList.toggle('is-on', !!book.favorite);
    editFav.onchange = async (e) => {
      if (!currentRenderedBook) return;
      currentRenderedBook.favorite = e.target.checked;
      if (favPill) favPill.classList.toggle('is-on', currentRenderedBook.favorite);
      await lorebookStore.save(currentRenderedBook);
      renderSidebarListOnly();
      if (window.renderChatLorebooksList) window.renderChatLorebooksList();
    };
  }

  if (editActive) {
    const isActive = !!activeSessionLorebooks[book.id];
    editActive.checked = isActive;
    if (activePill) activePill.classList.toggle('is-on', isActive);
    editActive.onchange = async (e) => {
      if (!currentRenderedBook) return;
      const next = e.target.checked;
      activeSessionLorebooks = await lorebookStore.setActiveLorebookForSession(getActiveSessionId(), currentRenderedBook.id, next);
      if (activePill) activePill.classList.toggle('is-on', next);
      renderSidebarListOnly();
      if (window.renderChatLorebooksList) window.renderChatLorebooksList();
      if (window.syncLorebookIndicators) window.syncLorebookIndicators();
    };
  }

  if (btnAddEntry) {
    btnAddEntry.onclick = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!currentRenderedBook) return;
      if (!Array.isArray(currentRenderedBook.entries)) currentRenderedBook.entries = [];
      const newEntry = {
        ...lorebookStore.createEntry(),
        id: `${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        memo: '',
      };
      currentRenderedBook.entries.unshift(newEntry);
      selectedEntryId = newEntry.id;
      await lorebookStore.save(currentRenderedBook);
      renderSidebarListOnly();
      renderEntriesList(currentRenderedBook);
      renderEntryDetail(currentRenderedBook, newEntry);
      const memoInput = document.querySelector('#lorebook-entry-editor .lb-entry-memo-input');
      if (memoInput) memoInput.focus();
    };
  }

  // Ensure selectedEntryId points to a valid entry in this book
  const entries = book.entries || [];
  if (entries.length === 0) {
    selectedEntryId = null;
  } else if (!entries.some(e => String(e.id) === String(selectedEntryId))) {
    selectedEntryId = entries[0].id;
  }

  renderEntriesList(book);
  const activeEntry = entries.find(e => String(e.id) === String(selectedEntryId)) || null;
  renderEntryDetail(book, activeEntry);
}

function renderEntriesList(book) {
  const entriesList = document.getElementById('lorebook-entries-list');
  const statsEl = document.getElementById('lorebook-entries-stats');
  if (!entriesList) return;

  const allEntries = book.entries || [];
  const totalTok = allEntries.reduce((sum, e) => sum + (e.enabled !== false ? estimateTokens(e.content) : 0), 0);
  if (statsEl) {
    const tokLabel = totalTok >= 1000 ? `${(totalTok / 1000).toFixed(1)}k` : String(totalTok);
    statsEl.textContent = `${allEntries.length} · ~${tokLabel}t`;
  }

  const q = entrySearchQuery.trim().toLowerCase();
  const visible = allEntries.filter(e => {
    const isConst = e.strategy === 'constant' || !!e.constant;
    if (entryFilterMode === 'enabled' && e.enabled === false) return false;
    if (entryFilterMode === 'constant' && !isConst) return false;
    if (!q) return true;
    const hay = `${e.memo || ''} ${(e.keys || []).join(' ')} ${e.content || ''}`.toLowerCase();
    return hay.includes(q);
  });

  entriesList.innerHTML = '';

  if (visible.length === 0) {
    entriesList.innerHTML = `<div class="lb-entries-empty">${allEntries.length === 0 ? 'No entries yet.<br/>Click <strong>+ Entry</strong> to add one.' : 'No entries match your filter.'}</div>`;
    return;
  }

  visible.forEach(ent => {
    const isSelected = String(ent.id) === String(selectedEntryId);
    const isEnabled = ent.enabled !== false;
    const isConst = ent.strategy === 'constant' || !!ent.constant;
    const title = ent.memo?.trim() || (ent.keys?.[0] ? ent.keys[0] : 'Untitled Entry');
    const keysPreview = isConst
      ? 'Always active'
      : (ent.keys && ent.keys.length > 0 ? ent.keys.join(', ') : 'No keywords');

    const row = document.createElement('div');
    row.className = `lb-entry-row${isSelected ? ' selected' : ''}${!isEnabled ? ' is-disabled' : ''}`;
    row.innerHTML = `
      <label class="toggle-switch small lb-entry-row-toggle" title="Enable / disable entry">
        <input type="checkbox" class="lb-row-enable-cb" ${isEnabled ? 'checked' : ''} />
        <span class="toggle-slider"></span>
      </label>
      <div class="lb-entry-row-body">
        <div class="lb-entry-row-top">
          <span class="lb-entry-row-title">${escapeHtml(title)}</span>
          ${isConst ? '<span class="lb-entry-tag is-const">Const</span>' : ''}
        </div>
        <div class="lb-entry-row-keys">${escapeHtml(keysPreview)}</div>
      </div>
    `;

    const toggleLabel = row.querySelector('.lb-entry-row-toggle');
    const toggleCb = row.querySelector('.lb-row-enable-cb');
    toggleLabel.onclick = (e) => e.stopPropagation();
    toggleCb.onchange = async (e) => {
      e.stopPropagation();
      ent.enabled = e.target.checked;
      row.classList.toggle('is-disabled', !ent.enabled);
      await lorebookStore.save(book);
      // Sync detail editor toggle if this entry is currently open
      if (String(selectedEntryId) === String(ent.id)) {
        const detailToggle = document.querySelector('#lorebook-entry-editor .ent-enabled');
        if (detailToggle) detailToggle.checked = ent.enabled;
      }
      // Recompute token stats
      const newTok = (book.entries || []).reduce((sum, item) => sum + (item.enabled !== false ? estimateTokens(item.content) : 0), 0);
      if (statsEl) {
        const tokLabel = newTok >= 1000 ? `${(newTok / 1000).toFixed(1)}k` : String(newTok);
        statsEl.textContent = `${book.entries.length} · ~${tokLabel}t`;
      }
    };

    row.onclick = () => {
      selectedEntryId = ent.id;
      entriesList.querySelectorAll('.lb-entry-row').forEach(r => r.classList.remove('selected'));
      row.classList.add('selected');
      renderEntryDetail(book, ent);
    };

    entriesList.appendChild(row);
  });
}

function renderEntryDetail(book, rawEntry) {
  const emptyEl = document.getElementById('lorebook-entry-empty');
  const editorEl = document.getElementById('lorebook-entry-editor');
  if (!editorEl || !emptyEl) return;

  if (!rawEntry) {
    emptyEl.style.display = 'flex';
    editorEl.style.display = 'none';
    editorEl.innerHTML = '';
    return;
  }

  emptyEl.style.display = 'none';
  editorEl.style.display = 'flex';

  const index = (book.entries || []).findIndex(e => String(e.id) === String(rawEntry.id));
  if (index === -1) return;

  const eProps = { ...lorebookStore.createEntry(), ...rawEntry };
  const isConst = eProps.strategy === 'constant' || !!eProps.constant;
  eProps.strategy = isConst ? 'constant' : 'selective';
  eProps.constant = isConst;

  const contentTok = estimateTokens(eProps.content || '');
  const triStateVal = (v) => (v === true ? 'true' : v === false ? 'false' : 'global');

  editorEl.innerHTML = `
    <!-- Top Bar: Enable, Title/Memo, Duplicate, Delete -->
    <div class="lb-entry-editor-head">
      <label class="toggle-switch small" title="Enable this entry">
        <input type="checkbox" class="ent-enabled" ${eProps.enabled !== false ? 'checked' : ''} />
        <span class="toggle-slider"></span>
      </label>
      <input type="text" class="ent-memo lb-entry-memo-input" placeholder="Entry title / memo..." value="${escapeHtml(eProps.memo || '')}" />
      <button type="button" class="lb-icon-btn btn-ent-duplicate" title="Duplicate entry" aria-label="Duplicate entry">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
      </button>
      <button type="button" class="lb-icon-btn danger btn-ent-delete" title="Delete entry" aria-label="Delete entry">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>
      </button>
    </div>

    <!-- Trigger & Matching Section -->
    <div class="lb-card-section">
      <div class="lb-section-head">
        <span class="lb-section-title">Activation &amp; Triggers</span>
      </div>

      <div class="lb-grid-4">
        <div class="lb-field">
          <label class="lb-field-label">Strategy</label>
          <select class="ent-strategy lb-select">
            <option value="selective" ${!isConst ? 'selected' : ''}>Selective</option>
            <option value="constant" ${isConst ? 'selected' : ''}>Constant</option>
          </select>
        </div>

        <div class="lb-field">
          <label class="lb-field-label">Position</label>
          <select class="ent-position lb-select">
            <option value="Before Char" ${eProps.position === 'Before Char' ? 'selected' : ''}>Before Char</option>
            <option value="After Char" ${eProps.position === 'After Char' ? 'selected' : ''}>After Char</option>
            <option value="Top" ${eProps.position === 'Top' ? 'selected' : ''}>Top</option>
            <option value="Bottom" ${eProps.position === 'Bottom' ? 'selected' : ''}>Bottom</option>
          </select>
        </div>

        <div class="lb-field">
          <label class="lb-field-label">Order</label>
          <input type="number" class="ent-order lb-input" value="${Number(eProps.order ?? 100)}" />
        </div>

        <div class="lb-field">
          <label class="lb-field-label">Trigger %</label>
          <input type="number" class="ent-trigger lb-input" min="0" max="100" value="${Number(eProps.triggerPercent ?? 100)}" />
        </div>
      </div>

      <div class="lb-grid-3 lb-keywords-row">
        <div class="lb-field ${isConst ? 'is-muted' : ''}">
          <label class="lb-field-label">
            <span>Primary Keywords</span>
            ${isConst ? '<span style="font-size:10.5px;color:var(--text-tertiary);">Ignored (Constant)</span>' : ''}
          </label>
          <input type="text" class="ent-keys lb-input" placeholder="keyword1, keyword2..." value="${escapeHtml((eProps.keys || []).join(', '))}" />
        </div>

        <div class="lb-field ${isConst ? 'is-muted' : ''}">
          <label class="lb-field-label">Logic</label>
          <select class="ent-logic lb-select">
            <option value="AND ANY" ${eProps.logic === 'AND ANY' ? 'selected' : ''}>AND ANY</option>
            <option value="AND ALL" ${eProps.logic === 'AND ALL' ? 'selected' : ''}>AND ALL</option>
            <option value="NOT ANY" ${eProps.logic === 'NOT ANY' ? 'selected' : ''}>NOT ANY</option>
            <option value="NOT ALL" ${eProps.logic === 'NOT ALL' ? 'selected' : ''}>NOT ALL</option>
          </select>
        </div>

        <div class="lb-field ${isConst ? 'is-muted' : ''}">
          <label class="lb-field-label">Secondary Filter</label>
          <input type="text" class="ent-filter lb-input" placeholder="Optional filter keys..." value="${escapeHtml((eProps.filter || []).join(', '))}" />
        </div>
      </div>
    </div>

    <!-- Lore Content Section -->
    <div class="lb-card-section is-grow">
      <div class="lb-section-head">
        <span class="lb-section-title">Lore Content</span>
        <span class="lb-token-chip ent-token-chip">~${contentTok} tokens</span>
      </div>
      <textarea class="ent-content lb-textarea" placeholder="Write the world info, character facts, or rules injected into context when this entry triggers...">${escapeHtml(eProps.content || '')}</textarea>
    </div>

    <!-- Collapsible Advanced Options -->
    <details class="lb-advanced-details">
      <summary>
        <span>Advanced Timing, Grouping &amp; Overrides</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>
      </summary>
      <div class="lb-advanced-details-body">
        <div class="lb-grid-3-even">
          <div class="lb-field">
            <label class="lb-field-label">Inclusion Group</label>
            <input type="text" class="ent-ingroup lb-input" placeholder="(None)" value="${escapeHtml(eProps.inclusionGroup || '')}" />
          </div>
          <div class="lb-field">
            <label class="lb-field-label">Group Weight</label>
            <input type="number" class="ent-weight lb-input" value="${Number(eProps.groupWeight ?? 100)}" />
          </div>
          <div class="lb-field">
            <label class="lb-field-label">Depth</label>
            <input type="number" class="ent-depth lb-input" min="0" value="${Number(eProps.depth ?? 4)}" />
          </div>
        </div>

        <div class="lb-grid-3-even">
          <div class="lb-field">
            <label class="lb-field-label">Sticky (turns)</label>
            <input type="number" class="ent-sticky lb-input" min="0" value="${Number(eProps.sticky ?? 0)}" />
          </div>
          <div class="lb-field">
            <label class="lb-field-label">Cooldown (turns)</label>
            <input type="number" class="ent-cooldown lb-input" min="0" value="${Number(eProps.cooldown ?? 0)}" />
          </div>
          <div class="lb-field">
            <label class="lb-field-label">Delay (turns)</label>
            <input type="number" class="ent-delay lb-input" min="0" value="${Number(eProps.delay ?? 0)}" />
          </div>
        </div>

        <div class="lb-grid-3-even">
          <div class="lb-field">
            <label class="lb-field-label">Case Sensitive</label>
            <select class="ent-case lb-select">
              <option value="global" ${triStateVal(eProps.caseSensitive) === 'global' ? 'selected' : ''}>Use Global</option>
              <option value="true" ${triStateVal(eProps.caseSensitive) === 'true' ? 'selected' : ''}>Always On</option>
              <option value="false" ${triStateVal(eProps.caseSensitive) === 'false' ? 'selected' : ''}>Always Off</option>
            </select>
          </div>
          <div class="lb-field">
            <label class="lb-field-label">Whole Words</label>
            <select class="ent-whole lb-select">
              <option value="global" ${triStateVal(eProps.wholeWords) === 'global' ? 'selected' : ''}>Use Global</option>
              <option value="true" ${triStateVal(eProps.wholeWords) === 'true' ? 'selected' : ''}>Always On</option>
              <option value="false" ${triStateVal(eProps.wholeWords) === 'false' ? 'selected' : ''}>Always Off</option>
            </select>
          </div>
          <div class="lb-field">
            <label class="lb-field-label">Scan Depth Override</label>
            <input type="number" class="ent-scandepth lb-input" min="0" placeholder="Global" value="${eProps.scanDepth != null ? Number(eProps.scanDepth) : ''}" />
          </div>
        </div>
      </div>
    </details>
  `;

  const saveEntry = async (refreshList = false) => {
    book.entries[index] = eProps;
    await lorebookStore.save(book);
    if (refreshList) renderEntriesList(book);
  };

  editorEl.querySelector('.ent-enabled').onchange = (e) => {
    eProps.enabled = e.target.checked;
    saveEntry(true);
  };
  editorEl.querySelector('.ent-memo').onchange = (e) => {
    eProps.memo = e.target.value;
    saveEntry(true);
  };
  editorEl.querySelector('.ent-strategy').onchange = (e) => {
    eProps.strategy = e.target.value;
    eProps.constant = eProps.strategy === 'constant';
    saveEntry(true).then(() => renderEntryDetail(book, eProps));
  };
  editorEl.querySelector('.ent-position').onchange = (e) => {
    eProps.position = e.target.value;
    saveEntry(false);
  };
  editorEl.querySelector('.ent-order').onchange = (e) => {
    eProps.order = Number(e.target.value);
    saveEntry(false);
  };
  editorEl.querySelector('.ent-trigger').onchange = (e) => {
    eProps.triggerPercent = Math.max(0, Math.min(100, Number(e.target.value)));
    e.target.value = eProps.triggerPercent;
    saveEntry(false);
  };
  editorEl.querySelector('.ent-keys').onchange = (e) => {
    eProps.keys = e.target.value.split(',').map(s => s.trim()).filter(Boolean);
    saveEntry(true);
  };
  editorEl.querySelector('.ent-logic').onchange = (e) => {
    eProps.logic = e.target.value;
    saveEntry(false);
  };
  editorEl.querySelector('.ent-filter').onchange = (e) => {
    eProps.filter = e.target.value.split(',').map(s => s.trim()).filter(Boolean);
    saveEntry(false);
  };

  const contentArea = editorEl.querySelector('.ent-content');
  const tokenChip = editorEl.querySelector('.ent-token-chip');
  contentArea.oninput = (e) => {
    if (tokenChip) tokenChip.textContent = `~${estimateTokens(e.target.value)} tokens`;
  };
  contentArea.onchange = (e) => {
    eProps.content = e.target.value;
    saveEntry(true);
  };

  editorEl.querySelector('.ent-ingroup').onchange = (e) => { eProps.inclusionGroup = e.target.value.trim(); saveEntry(false); };
  editorEl.querySelector('.ent-weight').onchange = (e) => { eProps.groupWeight = Number(e.target.value); saveEntry(false); };
  editorEl.querySelector('.ent-depth').onchange = (e) => { eProps.depth = Number(e.target.value); saveEntry(false); };
  editorEl.querySelector('.ent-sticky').onchange = (e) => { eProps.sticky = Number(e.target.value); saveEntry(false); };
  editorEl.querySelector('.ent-cooldown').onchange = (e) => { eProps.cooldown = Number(e.target.value); saveEntry(false); };
  editorEl.querySelector('.ent-delay').onchange = (e) => { eProps.delay = Number(e.target.value); saveEntry(false); };
  editorEl.querySelector('.ent-case').onchange = (e) => {
    eProps.caseSensitive = e.target.value === 'global' ? null : e.target.value === 'true';
    saveEntry(false);
  };
  editorEl.querySelector('.ent-whole').onchange = (e) => {
    eProps.wholeWords = e.target.value === 'global' ? null : e.target.value === 'true';
    saveEntry(false);
  };
  editorEl.querySelector('.ent-scandepth').onchange = (e) => {
    eProps.scanDepth = e.target.value === '' ? null : Math.max(0, Number(e.target.value));
    saveEntry(false);
  };

  editorEl.querySelector('.btn-ent-duplicate').onclick = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const copy = {
      ...eProps,
      id: `${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      memo: eProps.memo ? `${eProps.memo} (Copy)` : 'Entry (Copy)',
      keys: [...(eProps.keys || [])],
      filter: [...(eProps.filter || [])],
    };
    book.entries.splice(index + 1, 0, copy);
    selectedEntryId = copy.id;
    await lorebookStore.save(book);
    renderSidebarListOnly();
    renderEntriesList(book);
    renderEntryDetail(book, copy);
  };

  editorEl.querySelector('.btn-ent-delete').onclick = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const label = eProps.memo || eProps.keys?.[0] || 'this entry';
    const ok = await confirmDialog('Delete Entry', `Delete entry "${label}"?`);
    if (!ok) return;
    book.entries.splice(index, 1);
    const nextEntry = book.entries[index] || book.entries[index - 1] || null;
    selectedEntryId = nextEntry ? nextEntry.id : null;
    await lorebookStore.save(book);
    renderSidebarListOnly();
    renderEntriesList(book);
    renderEntryDetail(book, nextEntry);
  };
}
