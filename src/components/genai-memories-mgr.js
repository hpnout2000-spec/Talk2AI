/* ════════════════════════════════════════════════════════════════════
   GenAI Memories Manager — View and manage GenAI memories
   ════════════════════════════════════════════════════════════════════ */

import { genaiMemoryStore } from '../services/genai-memory-store.js';
import { settingsStore } from '../services/settings-store.js';
import { showToast, showConfirm, openWindow, closeWindow } from '../main.js';
import { openSettingsView } from './settings-panel.js';
import { escapeHtml, formatTime, formatExactTime } from '../utils/helpers.js';

let currentlyEditingId = null;

export function initGenAIMemoriesMgr() {
  const btnOpen = document.getElementById('btn-open-genai-memories');
  const btnOpenGear = document.getElementById('btn-genai-personalization-settings');
  const btnClose = document.getElementById('btn-close-genai-memories');
  const modal = document.getElementById('modal-genai-memories');
  const backdrop = modal ? modal.querySelector('.modal-backdrop') : null;
  const btnAdd = document.getElementById('btn-add-genai-memory');
  const btnClearAll = document.getElementById('btn-clear-all-genai-memories');
  const inputNew = document.getElementById('input-new-genai-memory');
  const togglePersonalization = document.getElementById('toggle-genai-personalization');

  if (!modal) {
    console.error('modal-genai-memories element not found');
    return;
  }

  const syncAddBtnState = () => {
    if (!btnAdd || !inputNew) return;
    btnAdd.classList.toggle('is-ready', inputNew.value.trim().length > 0);
  };

  // Open inside Settings Float & Morph (level 2 under GenAI)
  if (btnOpen) {
    btnOpen.addEventListener('click', () => {
      currentlyEditingId = null;
      if (inputNew) inputNew.value = '';
      syncAddBtnState();
      renderMemories();
      openSettingsView('genai-memories');
    });
  }

  // Close modal via X button
  if (btnClose) {
    btnClose.addEventListener('click', () => {
      closeWindow(modal);
    });
  }

  // Close modal via backdrop click
  if (backdrop) {
    backdrop.addEventListener('click', () => {
      closeWindow(modal);
    });
  }

  // Add memory
  if (btnAdd) {
    btnAdd.addEventListener('click', addMemory);
  }

  // Support Ctrl+Enter to submit inside the textarea + live button state
  if (inputNew) {
    inputNew.addEventListener('input', syncAddBtnState);
    inputNew.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        addMemory();
      }
    });
  }

  // Clear all
  if (btnClearAll) {
    btnClearAll.addEventListener('click', clearAllMemories);
  }

  // Open directly from chat menu popover gear icon
  if (btnOpenGear) {
    btnOpenGear.addEventListener('click', (e) => {
      e.stopPropagation();
      const chatMenuPopover = document.getElementById('genai-chat-menu-popover');
      if (chatMenuPopover) {
        chatMenuPopover.classList.add('hidden');
      }
      currentlyEditingId = null;
      if (inputNew) inputNew.value = '';
      syncAddBtnState();
      renderMemories();
      openSettingsView('genai-memories', { fromExternal: true });
    });
  }


  // Personalization toggle in chat menu popover
  if (togglePersonalization) {
    togglePersonalization.checked = settingsStore.get().genai_personalization !== false;

    togglePersonalization.addEventListener('change', (e) => {
      const checked = e.target.checked;
      settingsStore.save({ genai_personalization: checked });
      showToast(checked ? 'Personalization enabled' : 'Personalization disabled');
    });
  }

  // Sync when settings change elsewhere
  window.addEventListener('settings-updated', () => {
    if (togglePersonalization) {
      togglePersonalization.checked = settingsStore.get().genai_personalization !== false;
    }
  });
}

async function addMemory() {
  const inputNew = document.getElementById('input-new-genai-memory');
  if (!inputNew) return;

  const content = inputNew.value.trim();
  if (!content) {
    showToast('Memory text cannot be empty', 'error');
    return;
  }

  genaiMemoryStore.add(content);
  inputNew.value = '';
  const btnAdd = document.getElementById('btn-add-genai-memory');
  if (btnAdd) btnAdd.classList.remove('is-ready');
  showToast('Fact added to GenAI memory');
  renderMemories();
}

async function clearAllMemories() {
  const memories = genaiMemoryStore.getAll();
  if (memories.length === 0) {
    showToast('GenAI has no saved memories', 'error');
    return;
  }

  const confirmed = await showConfirm(
    'Clear GenAI Memories',
    'Are you sure you want to clear all facts GenAI has saved? This action cannot be undone.'
  );

  if (confirmed) {
    genaiMemoryStore.clear();
    showToast('All GenAI memories cleared');
    renderMemories();
  }
}

export function renderMemories() {
  const container = document.getElementById('genai-memories-list-container');
  const countEl = document.getElementById('genai-memories-count');
  const btnClearAll = document.getElementById('btn-clear-all-genai-memories');
  if (!container) return;

  const memories = genaiMemoryStore.getAll();

  if (countEl) {
    countEl.textContent = memories.length;
  }

  if (btnClearAll) {
    btnClearAll.classList.toggle('is-empty', memories.length === 0);
  }

  if (memories.length === 0) {
    container.innerHTML = `
      <div class="genai-mem-empty">
        <div class="genai-mem-empty-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="16" y1="13" x2="8" y2="13"></line>
            <line x1="16" y1="17" x2="8" y2="17"></line>
          </svg>
        </div>
        <div class="genai-mem-empty-title">No memories saved yet</div>
        <div class="genai-mem-empty-desc">GenAI will remember facts you tell it, or you can manually add facts above.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = memories.map(entry => {
    const isEditing = entry.id === currentlyEditingId;

    if (isEditing) {
      return `
        <div class="genai-mem-card editing" data-id="${entry.id}">
          <div class="genai-mem-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </div>
          <div class="genai-mem-body genai-mem-edit-body">
            <textarea class="edit-memory-textarea genai-mem-edit-textarea">${escapeHtml(entry.content)}</textarea>
            <div class="genai-mem-edit-footer">
              <span class="genai-mem-shortcut-hint">
                <kbd>Ctrl</kbd><span class="genai-mem-shortcut-plus">+</span><kbd>Enter</kbd> save · <kbd>Esc</kbd> cancel
              </span>
              <div class="genai-mem-edit-actions">
                <button class="genai-mem-pill-btn genai-mem-pill-ghost btn-edit-cancel" type="button">Cancel</button>
                <button class="genai-mem-pill-btn genai-mem-pill-save btn-edit-save" type="button">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                  <span>Save</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="genai-mem-card" data-id="${entry.id}">
        <div class="genai-mem-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="16" y1="13" x2="8" y2="13"></line>
            <line x1="13" y1="17" x2="8" y2="17"></line>
          </svg>
        </div>
        <div class="genai-mem-body">
          <div class="genai-mem-content">${escapeHtml(entry.content)}</div>
          <div class="genai-mem-meta">
            <span class="genai-mem-time" data-timestamp="${entry.timestamp || ''}" data-custom-tooltip="${formatExactTime(entry.timestamp)}">${formatTime(entry.timestamp)}</span>
          </div>
        </div>
        <div class="genai-mem-actions">
          <button class="genai-mem-action-btn memory-entry-edit" data-id="${entry.id}" type="button" title="Edit memory" aria-label="Edit memory">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </button>
          <button class="genai-mem-action-btn genai-mem-action-delete memory-entry-delete" data-id="${entry.id}" type="button" title="Delete memory" aria-label="Delete memory">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
      </div>
    `;
  }).join('');

  // Attach event handlers to list items
  if (currentlyEditingId) {
    const textarea = container.querySelector('.edit-memory-textarea');
    if (textarea) {
      textarea.focus();
      // Place cursor at the end of the text
      const len = textarea.value.length;
      textarea.setSelectionRange(len, len);

      // Support Ctrl+Enter to save, Esc to cancel
      textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          saveEdit(currentlyEditingId, textarea.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          currentlyEditingId = null;
          renderMemories();
        }
      });
    }

    const btnSave = container.querySelector('.btn-edit-save');
    const btnCancel = container.querySelector('.btn-edit-cancel');

    if (btnSave) {
      btnSave.addEventListener('click', () => {
        if (textarea) {
          saveEdit(currentlyEditingId, textarea.value);
        }
      });
    }

    if (btnCancel) {
      btnCancel.addEventListener('click', () => {
        currentlyEditingId = null;
        renderMemories();
      });
    }
  } else {
    // Edit buttons
    container.querySelectorAll('.memory-entry-edit').forEach(btn => {
      btn.addEventListener('click', () => {
        currentlyEditingId = btn.dataset.id;
        renderMemories();
      });
    });

    // Delete buttons
    container.querySelectorAll('.memory-entry-delete').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const confirmed = await showConfirm(
          'Delete Memory',
          'Are you sure you want to delete this memory?'
        );
        if (confirmed) {
          genaiMemoryStore.delete(id);
          showToast('Memory deleted');
          renderMemories();
        }
      });
    });
  }
}

function saveEdit(id, newValue) {
  const content = newValue.trim();
  if (!content) {
    showToast('Memory text cannot be empty', 'error');
    return;
  }

  genaiMemoryStore.update(id, content);
  showToast('Memory updated');
  currentlyEditingId = null;
  renderMemories();
}
