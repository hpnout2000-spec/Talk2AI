/* ════════════════════════════════════════════════════════════════════
   Novelty Ledger Viewer — Spatial Double-Blur Archive Manager
   ════════════════════════════════════════════════════════════════════ */

import { noveltyLedgerService, LEDGER_CATEGORIES } from '../services/novelty-ledger-service.js';
import { settingsStore } from '../services/settings-store.js';
import { chatStore } from '../services/chat-store.js';
import { showToast, showConfirm, openWindow, closeWindow } from '../main.js';
import { appState } from '../state.js';
import { escapeHtml, formatTime, formatExactTime } from '../utils/helpers.js';

let activeFilter = 'all';
let selectedCategory = 'plot';
let searchQuery = '';
let isBusy = false;

const CATEGORY_SVGS = {
  plot: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M6 9v9a3 3 0 0 0 3 3h6"/><path d="M9 6h6"/></svg>`,
  setting: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`,
  pattern: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`,
};

const FILTER_TITLES = {
  all: 'All Entries',
  plot: 'Plot Beats',
  setting: 'Settings & Activities',
  pattern: 'Tropes & Habits',
  manual: 'Manual Rules',
};

function getElements() {
  return {
    modal: document.getElementById('novelty-ledger-modal'),
    btnClose: document.getElementById('btn-close-novelty-ledger'),
    btnDone: document.getElementById('btn-novelty-ledger-done'),
    subtitle: document.getElementById('novelty-ledger-char-subtitle'),
    toggleInput: document.getElementById('novelty-ledger-modal-toggle-input'),
    statusDot: document.getElementById('novelty-ledger-status-dot'),
    statusLabel: document.getElementById('novelty-ledger-status-label'),
    statActive: document.getElementById('nl-stat-active'),
    statCurrent: document.getElementById('nl-stat-current'),
    statsEl: document.getElementById('novelty-ledger-stats'),
    countAll: document.getElementById('nl-count-all'),
    countPlot: document.getElementById('nl-count-plot'),
    countSetting: document.getElementById('nl-count-setting'),
    countPattern: document.getElementById('nl-count-pattern'),
    countManual: document.getElementById('nl-count-manual'),
    btnScanChat: document.getElementById('btn-ledger-scan-chat'),
    btnCompact: document.getElementById('btn-ledger-compact'),
    btnClear: document.getElementById('btn-ledger-clear'),
    addForm: document.getElementById('novelty-ledger-add-form'),
    catPillsWrap: document.getElementById('novelty-ledger-cat-pills'),
    addInput: document.getElementById('novelty-ledger-add-input'),
    addSubmitBtn: document.getElementById('btn-ledger-add-submit'),
    searchInput: document.getElementById('novelty-ledger-search-input'),
    activeViewTitle: document.getElementById('nl-active-view-title'),
    filtersWrap: document.getElementById('novelty-ledger-filters'),
    listEl: document.getElementById('novelty-ledger-list'),
  };
}

export function initNoveltyLedgerViewer() {
  const {
    modal,
    btnClose,
    btnDone,
    toggleInput,
    btnScanChat,
    btnCompact,
    btnClear,
    addForm,
    catPillsWrap,
    addInput,
    searchInput,
    filtersWrap,
  } = getElements();

  if (!modal) return;

  btnClose?.addEventListener('click', () => closeWindow(modal));
  btnDone?.addEventListener('click', () => closeWindow(modal));

  modal.querySelector('.modal-backdrop')?.addEventListener('click', () => {
    closeWindow(modal);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      closeWindow(modal);
    }
  });

  toggleInput?.addEventListener('change', async () => {
    const enabled = toggleInput.checked;
    const settings = settingsStore.get();
    await settingsStore.save({ ...settings, novelty_ledger_enabled: enabled });
    if (enabled && appState.currentCharacter) {
      await noveltyLedgerService.loadForCharacter(appState.currentCharacter.id);
    }
    window.dispatchEvent(new CustomEvent('novelty-ledger-toggle-changed', { detail: { enabled } }));
    if (window.updateContextIndicator) window.updateContextIndicator(true);
    renderNoveltyLedgerModal();
  });

  catPillsWrap?.addEventListener('click', (e) => {
    const pill = e.target.closest('.nl-cat-pill');
    if (!pill) return;
    selectedCategory = pill.dataset.cat || 'plot';
    catPillsWrap.querySelectorAll('.nl-cat-pill').forEach(el => {
      el.classList.toggle('active', el === pill);
    });
  });

  addForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const char = appState.currentCharacter;
    if (!char) {
      showToast('Select a character first', 'warning');
      return;
    }
    const text = (addInput?.value || '').trim();
    if (!text) return;
    const entry = await noveltyLedgerService.addManualEntry(char.id, selectedCategory, text);
    if (entry) {
      if (addInput) addInput.value = '';
      showToast('Added to Novelty Ledger', 'success');
      renderNoveltyLedgerModal();
    } else {
      showToast('Enter at least 4 characters', 'warning');
    }
  });

  filtersWrap?.addEventListener('click', (e) => {
    const btn = e.target.closest('.nl-nav-item');
    if (!btn) return;
    activeFilter = btn.dataset.filter || 'all';
    filtersWrap.querySelectorAll('.nl-nav-item').forEach(el => {
      el.classList.toggle('active', el === btn);
    });
    renderNoveltyLedgerModal();
  });

  searchInput?.addEventListener('input', () => {
    searchQuery = (searchInput.value || '').trim().toLowerCase();
    renderNoveltyLedgerModal();
  });

  btnScanChat?.addEventListener('click', async () => {
    if (isBusy) return;
    const char = appState.currentCharacter;
    const session = appState.currentChat;
    if (!char || !session) {
      showToast('Open a character chat first', 'warning');
      return;
    }
    isBusy = true;
    const labelSpan = btnScanChat.querySelector('span');
    const origLabel = labelSpan ? labelSpan.textContent : 'Scan Chat';
    btnScanChat.disabled = true;
    if (labelSpan) labelSpan.textContent = 'Scanning…';
    try {
      const res = await noveltyLedgerService.recordFromSession(char, session, {
        force: true,
        scanFullChat: true,
        onSessionUpdated: (s) => chatStore.saveSession(s),
      });
      const addedCount = res.added?.length || 0;
      const reinforcedCount = res.reinforced?.length || 0;
      if (addedCount > 0 || reinforcedCount > 0) {
        const parts = [];
        if (addedCount > 0) parts.push(`${addedCount} added`);
        if (reinforcedCount > 0) parts.push(`${reinforcedCount} repeat${reinforcedCount === 1 ? '' : 's'} flagged`);
        showToast(`Novelty Ledger: ${parts.join(', ')}`, 'success');
      } else {
        showToast('No new notable plot beats or clichés found in this chat', 'info');
      }
    } catch (err) {
      console.warn('[NoveltyLedger] Manual scan failed:', err);
      showToast('Failed to scan current chat', 'error');
    } finally {
      isBusy = false;
      if (labelSpan) labelSpan.textContent = origLabel;
      renderNoveltyLedgerModal();
    }
  });

  btnCompact?.addEventListener('click', async () => {
    if (isBusy) return;
    const char = appState.currentCharacter;
    if (!char) return;
    isBusy = true;
    const labelSpan = btnCompact.querySelector('span');
    const origLabel = labelSpan ? labelSpan.textContent : 'Compact';
    btnCompact.disabled = true;
    if (labelSpan) labelSpan.textContent = 'Compacting…';
    try {
      const res = await noveltyLedgerService.compactLedger(char.id, char.name);
      showToast(`Archive compacted: ${res.before} → ${res.after} entries`, 'success');
    } catch (err) {
      console.warn('[NoveltyLedger] Compact failed:', err);
      showToast('Could not compact archive', 'error');
    } finally {
      isBusy = false;
      if (labelSpan) labelSpan.textContent = origLabel;
      renderNoveltyLedgerModal();
    }
  });

  btnClear?.addEventListener('click', async () => {
    const char = appState.currentCharacter;
    if (!char) return;
    const ledger = noveltyLedgerService.getLedger(char.id);
    if (!ledger.entries?.length) return;

    const confirmed = await showConfirm(
      'Clear Novelty Ledger',
      `Delete all ${ledger.entries.length} archived entries for ${char.name}? Future chats will no longer avoid previously explored paths.`
    );
    if (!confirmed) return;

    await noveltyLedgerService.clearCharacter(char.id);
    showToast('Novelty Ledger cleared');
    renderNoveltyLedgerModal();
  });

  window.addEventListener('novelty-ledger-updated', () => {
    if (!modal.classList.contains('hidden')) {
      renderNoveltyLedgerModal();
    }
  });

  window.addEventListener('novelty-ledger-toggle-changed', () => {
    if (!modal.classList.contains('hidden')) {
      renderNoveltyLedgerModal();
    }
  });

  window.addEventListener('character-selected', () => {
    if (!modal.classList.contains('hidden')) {
      renderNoveltyLedgerModal();
    }
  });
}

export async function openNoveltyLedgerModal() {
  const { modal, searchInput } = getElements();
  if (!modal) return;
  searchQuery = '';
  if (searchInput) searchInput.value = '';
  if (appState.currentCharacter) {
    await noveltyLedgerService.loadForCharacter(appState.currentCharacter.id);
  }
  renderNoveltyLedgerModal();
  openWindow(modal);
}

export function renderNoveltyLedgerModal() {
  const {
    subtitle,
    toggleInput,
    statusDot,
    statusLabel,
    statActive,
    statCurrent,
    statsEl,
    countAll,
    countPlot,
    countSetting,
    countPattern,
    countManual,
    btnScanChat,
    btnCompact,
    btnClear,
    addInput,
    addSubmitBtn,
    activeViewTitle,
    listEl,
  } = getElements();

  if (!listEl) return;

  const settings = settingsStore.get();
  const isEnabled = Boolean(settings.novelty_ledger_enabled);
  const char = appState.currentCharacter;
  const session = appState.currentChat;

  if (toggleInput) toggleInput.checked = isEnabled;
  if (statusDot) statusDot.classList.toggle('active', isEnabled);
  if (statusLabel) {
    statusLabel.textContent = isEnabled ? 'Active' : 'Off';
    statusLabel.style.color = isEnabled ? '#ffffff' : 'var(--text-tertiary)';
  }
  if (activeViewTitle) {
    activeViewTitle.textContent = FILTER_TITLES[activeFilter] || 'All Entries';
  }

  if (!char) {
    if (subtitle) subtitle.textContent = 'No character';
    if (statActive) statActive.textContent = '0';
    if (statCurrent) statCurrent.textContent = '0';
    if (countAll) countAll.textContent = '0';
    if (countPlot) countPlot.textContent = '0';
    if (countSetting) countSetting.textContent = '0';
    if (countPattern) countPattern.textContent = '0';
    if (countManual) countManual.textContent = '0';
    if (btnScanChat) btnScanChat.disabled = true;
    if (btnCompact) btnCompact.disabled = true;
    if (btnClear) btnClear.disabled = true;
    if (addInput) addInput.disabled = true;
    if (addSubmitBtn) addSubmitBtn.disabled = true;
    listEl.innerHTML = `<div class="nl-empty-state"><p>Select a character to inspect their Novelty Ledger</p></div>`;
    return;
  }

  if (subtitle) subtitle.textContent = char.name;
  if (addInput) addInput.disabled = false;
  if (addSubmitBtn) addSubmitBtn.disabled = false;

  const ledger = noveltyLedgerService.getLedger(char.id);
  const allEntries = ledger.entries || [];
  const stats = noveltyLedgerService.getStats(char.id, session?.id || null);

  if (statActive) statActive.textContent = String(stats.activeForChat);
  if (statCurrent) statCurrent.textContent = String(stats.fromCurrentChat);
  if (countAll) countAll.textContent = String(allEntries.length);
  if (countPlot) countPlot.textContent = String(allEntries.filter(e => e.category === 'plot').length);
  if (countSetting) countSetting.textContent = String(allEntries.filter(e => e.category === 'setting').length);
  if (countPattern) countPattern.textContent = String(allEntries.filter(e => e.category === 'pattern').length);
  if (countManual) countManual.textContent = String(allEntries.filter(e => e.manual).length);

  if (statsEl) {
    statsEl.textContent = isEnabled
      ? 'Entries from this chat apply in future chats & branches so KV cache stays intact.'
      : 'Ledger is paused. Existing archive stays saved and resumes when toggled back on.';
  }

  const autoCount = allEntries.filter(e => !e.manual).length;
  if (btnScanChat) btnScanChat.disabled = isBusy || !session || (session.messages?.length || 0) < 2;
  if (btnCompact) btnCompact.disabled = isBusy || autoCount < 4;
  if (btnClear) btnClear.disabled = isBusy || allEntries.length === 0;

  let filtered = allEntries;
  if (activeFilter === 'manual') {
    filtered = allEntries.filter(e => e.manual);
  } else if (activeFilter !== 'all') {
    filtered = allEntries.filter(e => e.category === activeFilter);
  }

  if (searchQuery) {
    filtered = filtered.filter(e =>
      (e.text || '').toLowerCase().includes(searchQuery) ||
      (e.session_title || '').toLowerCase().includes(searchQuery)
    );
  }

  if (filtered.length === 0) {
    const headline = allEntries.length === 0
      ? `No archived entries yet for ${escapeHtml(char.name)}`
      : (searchQuery ? 'No matching entries found' : 'No entries in this category');
    const subtext = allEntries.length === 0
      ? 'Enable Novelty Ledger to automatically archive explored plots, settings, and clichés during chats — or add a manual rule above.'
      : (searchQuery ? 'Try a different search query or switch category.' : 'Select another category on the left or add a rule above.');
    listEl.innerHTML = `
      <div class="nl-empty-state">
        <p>${headline}</p>
        <p class="nl-empty-sub">${subtext}</p>
      </div>
    `;
    return;
  }

  const sorted = [...filtered].sort((a, b) => {
    if (a.manual !== b.manual) return a.manual ? -1 : 1;
    if ((b.hits || 1) !== (a.hits || 1)) return (b.hits || 1) - (a.hits || 1);
    return new Date(b.last_seen_at || 0).getTime() - new Date(a.last_seen_at || 0).getTime();
  });

  listEl.innerHTML = sorted.map(entry => {
    const cat = LEDGER_CATEGORIES[entry.category] || LEDGER_CATEGORIES.plot;
    const iconSvg = CATEGORY_SVGS[entry.category] || CATEGORY_SVGS.plot;
    const isCurrentChat = Boolean(!entry.manual && session?.id && entry.session_id === session.id);
    const hits = entry.hits || 1;
    return `
      <div class="nl-entry-card" data-entry-id="${escapeHtml(entry.id)}">
        <div class="nl-entry-icon-wrap" title="${escapeHtml(cat.label)}">${iconSvg}</div>
        <div class="nl-entry-body">
          <div class="nl-entry-text">${escapeHtml(entry.text)}</div>
          <div class="nl-entry-meta">
            <span class="nl-badge">${escapeHtml(cat.shortLabel)}</span>
            ${hits >= 2 ? `<span class="nl-badge overused" title="Repeated across ${hits} chats — prioritized for avoidance">×${hits}</span>` : ''}
            ${entry.manual ? `<span class="nl-badge manual">Manual</span>` : ''}
            ${isCurrentChat ? `<span class="nl-badge current-chat" title="Logged from this active chat — kept out of current prompt to preserve KV cache, avoided in future chats">This chat</span>` : ''}
            ${entry.session_title && !entry.manual ? `<span>· ${escapeHtml(entry.session_title)}</span>` : ''}
            <span>· <span data-timestamp="${escapeHtml(entry.last_seen_at || entry.created_at || '')}" data-custom-tooltip="${escapeHtml(formatExactTime(entry.last_seen_at || entry.created_at))}">${formatTime(entry.last_seen_at || entry.created_at)}</span></span>
          </div>
        </div>
        <button class="nl-entry-delete" type="button" data-delete-ledger-entry="${escapeHtml(entry.id)}" title="Remove from archive">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-delete-ledger-entry]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const entryId = btn.dataset.deleteLedgerEntry;
      await noveltyLedgerService.deleteEntry(char.id, entryId);
      showToast('Removed from Novelty Ledger');
      renderNoveltyLedgerModal();
    });
  });
}
