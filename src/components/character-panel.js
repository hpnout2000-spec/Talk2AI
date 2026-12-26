/* ════════════════════════════════════════════════════════════════════
   Character Panel — Character management UI & Spatial Gallery
   ════════════════════════════════════════════════════════════════════ */

import { characterStore } from '../services/character-store.js';
import { chatStore } from '../services/chat-store.js';
import { showToast, showConfirm, showPrompt, closeModal, openWindow } from '../main.js';
import { appState } from '../state.js';
import { selectCharacter } from './chat.js';
import { escapeHtml, readFileAsDataURL, formatTime } from '../utils/helpers.js';
import { parseCharacterCardFile, exportCharacterCard } from '../utils/character-card-parser.js';
import { lorebookStore } from '../services/lorebook-store.js';
import { openLightbox } from '../utils/lightbox.js';

let editingCharacterId = null;
let pendingImportedTags = null;

// ─── Spatial Gallery State ──────────────────────────────────────────

const STORAGE_VIEW_KEY = 'vc_char_gallery_view';
const STORAGE_SORT_KEY = 'vc_char_gallery_sort';
const STORAGE_FAV_FIRST_KEY = 'vc_char_gallery_fav_first';

const SORT_LABELS = {
  last_chat: 'Recent Chat',
  name_asc: 'Name (A → Z)',
  name_desc: 'Name (Z → A)',
  created_desc: 'Date Added (Newest)',
  created_asc: 'Date Added (Oldest)',
  chats_desc: 'Most Chats',
  tokens_desc: 'Card Size (Largest)',
  tokens_asc: 'Card Size (Smallest)',
};

const galleryState = {
  collection: 'all', // 'all' | 'favorites' | 'pinned' | 'recent' | 'untouched' | 'archived'
  selectedTags: new Set(), // lowercase tag keys
  quickFilters: new Set(), // 'greetings' | 'sysprompt' | 'notes'
  search: '',
  sortBy: localStorage.getItem(STORAGE_SORT_KEY) || 'last_chat',
  favoritesFirst: localStorage.getItem(STORAGE_FAV_FIRST_KEY) !== 'false',
  viewMode: localStorage.getItem(STORAGE_VIEW_KEY) || 'grid', // 'grid' | 'compact' | 'list'
  inspectedCharId: null,
  inspectorTab: 'overview', // 'overview' | 'greetings' | 'chats' | 'tokens'
  multiSelectMode: false,
  selectedIds: new Set(),
  bulkDeleteConfirming: false,
  bulkDeleteTimer: null,
  chatsPreloaded: false,
};

const AVATAR_PLACEHOLDER_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
    <circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/>
  </svg>
`;

// ─── Token & Chat Metrics Helpers ───────────────────────────────────

function estimateTokens(text) {
  const str = String(text || '').trim();
  if (!str) return 0;
  return Math.ceil(str.length / (/[а-яА-ЯёЁ]/.test(str) ? 2.3 : 3.3));
}

function getCharacterTokenBreakdown(char) {
  const fields = [
    { key: 'description', label: 'Description', val: char.description, opacity: 0.92 },
    { key: 'personality', label: 'Personality', val: char.personality, opacity: 0.76 },
    { key: 'scenario', label: 'Scenario', val: char.scenario, opacity: 0.62 },
    { key: 'system_prompt', label: 'System Prompt', val: char.system_prompt, opacity: 0.5 },
    { key: 'post_history_instructions', label: 'Post-History', val: char.post_history_instructions, opacity: 0.4 },
    { key: 'message_examples', label: 'Message Examples', val: char.message_examples, opacity: 0.3 },
    { key: 'first_message', label: 'First Message', val: char.first_message, opacity: 0.2 },
  ];

  let total = 0;
  const segments = fields.map(f => {
    const tokens = estimateTokens(f.val);
    total += tokens;
    return { ...f, tokens };
  });

  return { total, segments };
}

function formatCompactTokens(tokens) {
  if (!tokens) return '0t';
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${tokens}t`;
}

function getCharacterChatCount(charId) {
  const sessions = chatStore.getSessions(charId);
  return Array.isArray(sessions) ? sessions.length : 0;
}

function isWithinLastDays(dateStr, days = 7) {
  if (!dateStr) return false;
  const ts = new Date(dateStr).getTime();
  if (!Number.isFinite(ts)) return false;
  return (Date.now() - ts) <= days * 24 * 60 * 60 * 1000;
}

function isGalleryOpen() {
  const modal = document.getElementById('character-gallery-modal');
  return Boolean(modal && !modal.classList.contains('hidden'));
}

// ─── Initialization ─────────────────────────────────────────────────

export function initCharacterPanel() {
  renderCharacterList();

  window.addEventListener('local-sync-applied', async () => {
    await characterStore.load();
    renderCharacterList();
    if (isGalleryOpen()) renderGallery();
  });

  // Scroll blur logic for left sidebar character list
  const charSidebarSection = document.getElementById('char-sidebar-section');
  const blurTop = document.getElementById('char-blur-top');
  const blurBottom = document.getElementById('char-blur-bottom');

  const updateScrollBlur = () => {
    if (!charSidebarSection || !blurTop || !blurBottom) return;
    const { scrollTop, scrollHeight, clientHeight } = charSidebarSection;

    const topOpacity = Math.min(scrollTop / 20, 1);
    blurTop.style.opacity = topOpacity;

    const maxScroll = scrollHeight - clientHeight;
    const bottomOpacity = maxScroll <= 0 ? 0 : Math.min((maxScroll - scrollTop) / 20, 1);
    blurBottom.style.opacity = bottomOpacity;
  };

  if (charSidebarSection) {
    charSidebarSection.addEventListener('scroll', updateScrollBlur);
    window.addEventListener('resize', updateScrollBlur);
    window.updateCharacterScrollBlur = () => setTimeout(updateScrollBlur, 50);
    setTimeout(updateScrollBlur, 50);
  }

  // Sidebar Add character button
  document.getElementById('btn-add-character')?.addEventListener('click', () => {
    openCharacterEditor();
  });

  // Character Editor Modal controls
  const charModal = document.getElementById('character-modal');
  charModal?.querySelector('.btn-close-modal')?.addEventListener('click', closeCharacterEditor);
  document.getElementById('btn-cancel-character')?.addEventListener('click', closeCharacterEditor);
  document.getElementById('btn-save-character')?.addEventListener('click', saveCharacter);
  document.getElementById('btn-add-alt-greeting')?.addEventListener('click', () => {
    addAltGreetingField();
  });

  document.getElementById('char-system-prompt')?.addEventListener('input', updateEditorTokenBadges);
  document.getElementById('char-post-history-instructions')?.addEventListener('input', updateEditorTokenBadges);

  // Quick insert tags for Message Examples
  document.getElementById('btn-insert-start')?.addEventListener('click', () => {
    insertTextAtCursor('char-message-examples', '<START>\n');
  });
  document.getElementById('btn-insert-user')?.addEventListener('click', () => {
    insertTextAtCursor('char-message-examples', '{{user}}: ');
  });
  document.getElementById('btn-insert-char')?.addEventListener('click', () => {
    insertTextAtCursor('char-message-examples', '{{char}}: ');
  });

  // Avatar upload
  document.getElementById('btn-upload-avatar')?.addEventListener('click', () => {
    document.getElementById('avatar-input')?.click();
  });

  document.getElementById('avatar-input')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    try {
      const dataUrl = await readFileAsDataURL(file);
      const preview = document.getElementById('avatar-preview');
      preview.innerHTML = `<img src="${dataUrl}" alt="Avatar">`;
      preview.dataset.avatarData = dataUrl;
    } catch (err) {
      showToast('Failed to load image', 'error');
    }
  });

  // Sidebar Import button & multi-file input
  document.getElementById('btn-import-character')?.addEventListener('click', () => {
    document.getElementById('import-input')?.click();
  });

  document.getElementById('import-input')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length > 0) {
      await handleCharacterImportFiles(files);
    }
    e.target.value = '';
  });

  // Drag and Drop cards onto sidebar or character editor modal
  const dropTargets = [
    document.getElementById('characters-section'),
    document.getElementById('sidebar'),
    charModal?.querySelector('.modal-content')
  ].filter(Boolean);

  dropTargets.forEach(target => {
    target.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      target.classList.add('card-drop-active');
    });

    target.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      target.classList.remove('card-drop-active');
    });

    target.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      target.classList.remove('card-drop-active');

      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length > 0) {
        await handleCharacterImportFiles(files);
      }
    });
  });

  // Export card as SillyTavern PNG from editor
  document.getElementById('btn-export-character-png')?.addEventListener('click', async () => {
    const name = document.getElementById('char-name').value.trim() || 'Character';
    const preview = document.getElementById('avatar-preview');
    const existing = editingCharacterId ? characterStore.getById(editingCharacterId) : null;
    const charData = {
      name,
      avatar: preview.dataset.avatarData || '',
      description: document.getElementById('char-description').value,
      personality: document.getElementById('char-personality').value,
      image_tags: document.getElementById('char-image-tags').value,
      tags: existing?.tags || pendingImportedTags || [],
      scenario: document.getElementById('char-scenario').value,
      system_prompt: document.getElementById('char-system-prompt').value,
      post_history_instructions: document.getElementById('char-post-history-instructions')?.value || '',
      message_examples: document.getElementById('char-message-examples').value,
      creator_notes: document.getElementById('char-creator-notes')?.value || '',
      first_message: document.getElementById('char-first-message').value,
      alternate_greetings: Array.from(document.querySelectorAll('.alt-greeting-textarea')).map(ta => ta.value.trim()).filter(v => v !== ''),
    };

    try {
      showToast('Exporting SillyTavern PNG card...');
      await exportCharacterCard(charData, 'png');
      showToast('Character card exported as PNG!');
    } catch (err) {
      console.error('[CharacterPanel] Export failed:', err);
      showToast(`Export failed: ${err.message}`, 'error');
    }
  });

  // Close editor modal on backdrop click
  charModal?.querySelector('.modal-backdrop')?.addEventListener('click', closeCharacterEditor);

  // Initialize Spatial Gallery bindings
  initCharacterGalleryControls();

  // Listen for global character updates (e.g. from chat to re-sort)
  window.addEventListener('character-list-updated', () => {
    renderCharacterList();
    if (isGalleryOpen()) renderGallery();
  });

  window.addEventListener('character-selected', (e) => {
    const list = document.getElementById('character-list');
    if (!list) return;
    const items = list.querySelectorAll('.character-item');
    items.forEach(item => {
      if (item.dataset.charId === e.detail.id) {
        item.classList.add('active');
      } else {
        item.classList.remove('active');
      }
    });
  });
}

// ─── Character Card Import (Single & Batch) ─────────────────────────

async function handleCharacterImportFiles(files) {
  const validFiles = files.filter(Boolean);
  if (validFiles.length === 0) return;

  // Single file import outside batch: open Character Editor for review (unless > 1 file)
  if (validFiles.length === 1 && !isGalleryOpen()) {
    await importSingleToEditor(validFiles[0]);
    return;
  }

  // If 1 file is imported while Gallery is open, save directly OR open editor?
  // Opening editor for 1 file is consistent, while 2+ files run silent batch import!
  if (validFiles.length === 1) {
    await importSingleToEditor(validFiles[0]);
    return;
  }

  // Batch Import (2+ files)
  showToast(`Importing ${validFiles.length} character cards...`, 'info');
  let importedCount = 0;
  let lorebookCount = 0;
  let failedCount = 0;
  let lastSaved = null;

  for (const file of validFiles) {
    try {
      const { character, avatarDataUrl, lorebook } = await parseCharacterCardFile(file);
      const saved = await characterStore.save({
        name: character.name,
        description: character.description,
        personality: character.personality,
        image_tags: character.image_tags,
        tags: Array.isArray(character.tags) ? character.tags : [],
        scenario: character.scenario,
        system_prompt: character.system_prompt,
        post_history_instructions: character.post_history_instructions || '',
        message_examples: character.message_examples,
        creator_notes: character.creator_notes || '',
        first_message: character.first_message,
        alternate_greetings: character.alternate_greetings,
        avatar: avatarDataUrl || character.avatar || '',
      });
      lastSaved = saved;
      importedCount += 1;

      if (lorebook && lorebook.entries?.length) {
        try {
          await lorebookStore.save(lorebook);
          lorebookCount += 1;
        } catch (err) {
          console.warn('[CharacterPanel] Batch lorebook save failed:', err);
        }
      }
    } catch (err) {
      console.warn(`[CharacterPanel] Failed to batch-import "${file.name}":`, err);
      failedCount += 1;
    }
  }

  renderCharacterList();
  if (isGalleryOpen()) {
    if (lastSaved) galleryState.inspectedCharId = lastSaved.id;
    renderGallery();
  }

  if (importedCount > 0) {
    let summary = `Imported ${importedCount} character${importedCount === 1 ? '' : 's'}`;
    if (lorebookCount > 0) summary += ` · ${lorebookCount} lorebook${lorebookCount === 1 ? '' : 's'}`;
    if (failedCount > 0) summary += ` (${failedCount} failed)`;
    showToast(summary);
  } else {
    showToast('No valid character cards found in dropped files', 'error');
  }
}

async function importSingleToEditor(file) {
  try {
    showToast('Reading character card...', 'info');
    const { character, avatarDataUrl, lorebook } = await parseCharacterCardFile(file);

    pendingImportedTags = Array.isArray(character.tags) ? [...character.tags] : [];

    openCharacterEditor({
      name: character.name,
      description: character.description,
      personality: character.personality,
      image_tags: character.image_tags,
      scenario: character.scenario,
      system_prompt: character.system_prompt,
      post_history_instructions: character.post_history_instructions || '',
      message_examples: character.message_examples,
      creator_notes: character.creator_notes || '',
      first_message: character.first_message,
      alternate_greetings: character.alternate_greetings,
      avatar: avatarDataUrl || character.avatar || '',
    });

    let msg = `Loaded "${character.name}" from card`;
    if (lorebook && lorebook.entries?.length) {
      try {
        const savedBook = await lorebookStore.save(lorebook);
        msg += ` (Embedded lorebook "${savedBook.name}" imported!)`;
      } catch (err) {
        console.warn('[CharacterPanel] Failed to auto-save embedded lorebook:', err);
      }
    }
    showToast(msg);
  } catch (err) {
    console.error('[CharacterPanel] Failed to import character card:', err);
    showToast(`Failed to import character: ${err.message || 'Invalid card format'}`, 'error');
  }
}

// ─── Render Left Sidebar Character List ─────────────────────────────

export function renderCharacterList() {
  const list = document.getElementById('character-list');
  const btnShowAll = document.getElementById('btn-show-all-characters');
  if (!list) return;

  const allCharacters = characterStore.getAll().filter(c => !c.is_archived);

  // Sort: Pinned characters first, then by last_chat_at descending
  const sorted = [...allCharacters].sort((a, b) => {
    if (Boolean(a.is_pinned) !== Boolean(b.is_pinned)) {
      return a.is_pinned ? -1 : 1;
    }
    const timeA = new Date(a.last_chat_at || a.created_at || 0).getTime();
    const timeB = new Date(b.last_chat_at || b.created_at || 0).getTime();
    return timeB - timeA;
  });

  const characters = sorted.slice(0, 10);
  const activeId = appState.currentCharacter?.id;

  // Always show "Show all characters" button
  if (btnShowAll) {
    btnShowAll.style.display = '';
  }

  if (characters.length === 0) {
    list.innerHTML = `<div class="empty-state small"><p>No characters yet</p></div>`;
    return;
  }

  list.innerHTML = characters.map(char => {
    const isActive = char.id === activeId;
    const avatarHtml = char.avatar
      ? `<img src="${char.avatar}" alt="${escapeHtml(char.name)}">`
      : AVATAR_PLACEHOLDER_SVG;

    const pinHtml = char.is_pinned
      ? `<span class="character-item-pin" title="Pinned"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg></span>`
      : '';

    const favHtml = char.is_favorite
      ? `<span class="character-item-fav" title="Favorite"><svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg></span>`
      : '';

    return `
      <div class="character-item ${isActive ? 'active' : ''}" data-char-id="${char.id}">
        <div class="character-item-avatar">${avatarHtml}</div>
        <div class="character-item-info">
          <div class="character-item-name-row">
            <div class="character-item-name">${escapeHtml(char.name)}</div>
            ${pinHtml}${favHtml}
          </div>
          <div class="character-item-desc">${escapeHtml(char.personality || char.description || '').substring(0, 50)}</div>
        </div>
        <div class="character-item-actions">
          <button class="export-char" data-export-char="${char.id}" title="Export SillyTavern PNG Card">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
          </button>
          <button class="edit" data-edit-char="${char.id}" title="Edit">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
            </svg>
          </button>
          <button class="delete" data-delete-char="${char.id}" title="Delete">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
            </svg>
          </button>
        </div>
      </div>
    `;
  }).join('');

  // Click handlers — select character
  list.querySelectorAll('.character-item').forEach(item => {
    item.addEventListener('click', (e) => {
      if (e.target.closest('.character-item-actions')) return;
      const id = item.dataset.charId;
      const character = characterStore.getById(id);
      if (character) {
        selectCharacter(character);
      }
    });
  });

  // Export handlers
  list.querySelectorAll('[data-export-char]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.exportChar;
      const character = characterStore.getById(id);
      if (character) {
        try {
          showToast(`Exporting "${character.name}" card...`, 'info');
          await exportCharacterCard(character, 'png');
          showToast(`Exported "${character.name}" as PNG!`);
        } catch (err) {
          console.error('[CharacterPanel] Export error:', err);
          showToast(`Export failed: ${err.message}`, 'error');
        }
      }
    });
  });

  // Edit handlers
  list.querySelectorAll('[data-edit-char]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.editChar;
      const character = characterStore.getById(id);
      if (character) openCharacterEditor(character);
    });
  });

  // Delete handlers
  list.querySelectorAll('[data-delete-char]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.deleteChar;
      await deleteCharacterWithConfirm(id);
    });
  });

  if (window.updateCharacterScrollBlur) {
    setTimeout(window.updateCharacterScrollBlur, 50);
  }
}

async function deleteCharacterDirect(id) {
  await characterStore.delete(id);
  if (appState.currentCharacter?.id === id) {
    appState.currentCharacter = null;
    appState.currentChat = null;
    const headerName = document.getElementById('header-char-name');
    if (headerName) headerName.textContent = 'Select a character';
  }
  if (galleryState.inspectedCharId === id) {
    galleryState.inspectedCharId = null;
  }
  galleryState.selectedIds.delete(id);
  renderCharacterList();
  if (isGalleryOpen()) renderGallery();
  showToast('Character deleted');
  return true;
}

async function deleteCharacterWithConfirm(id) {
  const char = characterStore.getById(id);
  const label = char ? `"${char.name}"` : 'this character';
  const confirmed = await showConfirm('Delete Character', `Are you sure you want to delete ${label} and all their chats?`);
  if (!confirmed) return false;
  return await deleteCharacterDirect(id);
}

// ─── Character Editor Modal ─────────────────────────────────────────

export function openCharacterEditor(character = null) {
  editingCharacterId = character?.id || null;
  if (character?.id) pendingImportedTags = null;

  const modal = document.getElementById('character-modal');
  const title = document.getElementById('modal-title');
  const titleText = document.getElementById('modal-title-text');
  if (titleText) {
    titleText.textContent = character?.id ? 'Edit Character' : 'Create Character';
  } else if (title) {
    title.textContent = character?.id ? 'Edit Character' : 'Create Character';
  }

  // Fill form
  document.getElementById('char-name').value = character?.name || '';
  document.getElementById('char-description').value = character?.description || '';
  document.getElementById('char-personality').value = character?.personality || '';
  document.getElementById('char-image-tags').value = character?.image_tags || '';
  document.getElementById('char-scenario').value = character?.scenario || '';
  document.getElementById('char-system-prompt').value = character?.system_prompt || '';
  document.getElementById('char-post-history-instructions').value = character?.post_history_instructions || character?.post_history_instruction || '';
  document.getElementById('char-message-examples').value = character?.message_examples || '';
  document.getElementById('char-creator-notes').value = character?.creator_notes || character?.authors_note || character?.author_notes || character?.comment || '';
  document.getElementById('char-first-message').value = character?.first_message || '';

  updateEditorTokenBadges();

  const preview = document.getElementById('avatar-preview');
  if (character?.avatar) {
    preview.innerHTML = `<img src="${character.avatar}" alt="Avatar">`;
    preview.dataset.avatarData = character.avatar;
  } else {
    preview.innerHTML = AVATAR_PLACEHOLDER_SVG;
    preview.dataset.avatarData = '';
  }

  renderAltGreetings(character?.alternate_greetings || []);
  openWindow(modal);
}

export function updateEditorTokenBadges() {
  const sysEl = document.getElementById('char-system-prompt');
  const sysBadge = document.getElementById('char-system-prompt-token-count');
  if (sysEl && sysBadge) {
    const count = estimateTokens(sysEl.value);
    sysBadge.textContent = count > 0 ? `(~${count} tokens)` : '';
  }

  const phiEl = document.getElementById('char-post-history-instructions');
  const phiBadge = document.getElementById('char-phi-token-count');
  if (phiEl && phiBadge) {
    const count = estimateTokens(phiEl.value);
    phiBadge.textContent = count > 0 ? `(~${count} tokens)` : '';
  }
}

function renderAltGreetings(greetings) {
  const list = document.getElementById('alt-greetings-list');
  if (!list) return;
  list.innerHTML = '';
  greetings.forEach(g => addAltGreetingField(g));
}

function addAltGreetingField(value = '') {
  const list = document.getElementById('alt-greetings-list');
  if (!list) return;

  const div = document.createElement('div');
  div.className = 'alt-greeting-item';
  div.style.display = 'flex';
  div.style.gap = '8px';
  div.innerHTML = `
    <textarea class="alt-greeting-textarea" rows="2" style="flex: 1; padding: 8px; background: var(--bg-tertiary); border: 1px solid var(--border-light); border-radius: var(--radius-sm); color: var(--text-primary); font-family: var(--font-sans); font-size: var(--text-sm); outline: none; resize: vertical;" placeholder="Alternate greeting...">${escapeHtml(value)}</textarea>
    <button class="btn-delete-alt-greeting btn-icon small" type="button" style="margin-top: 4px;">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;">
        <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
      </svg>
    </button>
  `;

  div.querySelector('.btn-delete-alt-greeting').addEventListener('click', () => {
    div.remove();
  });

  list.appendChild(div);
  div.querySelector('textarea').focus();
}

function closeCharacterEditor() {
  closeModal('character-modal');
  editingCharacterId = null;
  pendingImportedTags = null;
}

async function saveCharacter() {
  const name = document.getElementById('char-name').value.trim();
  if (!name) {
    showToast('Character name is required', 'error');
    return;
  }

  const preview = document.getElementById('avatar-preview');
  const existing = editingCharacterId ? characterStore.getById(editingCharacterId) : null;
  const wasEditing = Boolean(editingCharacterId);

  const characterData = {
    id: editingCharacterId || undefined,
    name,
    avatar: preview.dataset.avatarData || '',
    description: document.getElementById('char-description').value,
    personality: document.getElementById('char-personality').value,
    image_tags: document.getElementById('char-image-tags').value,
    scenario: document.getElementById('char-scenario').value,
    system_prompt: document.getElementById('char-system-prompt').value,
    post_history_instructions: document.getElementById('char-post-history-instructions')?.value || '',
    message_examples: document.getElementById('char-message-examples').value,
    creator_notes: document.getElementById('char-creator-notes')?.value || '',
    first_message: document.getElementById('char-first-message').value,
    alternate_greetings: Array.from(document.querySelectorAll('.alt-greeting-textarea')).map(ta => ta.value.trim()).filter(v => v !== ''),
  };

  if (existing) {
    characterData.created_at = existing.created_at;
    characterData.tags = existing.tags || [];
  } else if (Array.isArray(pendingImportedTags) && pendingImportedTags.length > 0) {
    characterData.tags = pendingImportedTags;
  }

  const saved = await characterStore.save(characterData);
  closeCharacterEditor();
  renderCharacterList();

  if (isGalleryOpen()) {
    galleryState.inspectedCharId = saved.id;
    renderGallery();
  } else {
    selectCharacter(saved);
    renderCharacterList();
  }

  showToast(wasEditing ? 'Character updated' : 'Character created');
}

// ════════════════════════════════════════════════════════════════════
// Spatial Character Gallery
// ════════════════════════════════════════════════════════════════════

function initCharacterGalleryControls() {
  const modal = document.getElementById('character-gallery-modal');
  const btnShowAll = document.getElementById('btn-show-all-characters');
  const btnClose = document.querySelector('.btn-close-gallery');
  const searchInput = document.getElementById('gallery-search');
  const btnSearchClear = document.getElementById('btn-cg-search-clear');
  const btnRandom = document.getElementById('btn-cg-random');
  const btnMultiSelect = document.getElementById('btn-cg-multiselect');
  const btnClearTags = document.getElementById('btn-cg-clear-tags');
  const btnResetFilters = document.getElementById('btn-cg-reset-filters');
  const btnImport = document.getElementById('btn-cg-import');
  const btnNewChar = document.getElementById('btn-cg-new-char');

  btnShowAll?.addEventListener('click', openCharacterGallery);
  btnClose?.addEventListener('click', closeCharacterGallery);
  modal?.querySelector('.modal-backdrop')?.addEventListener('click', closeCharacterGallery);

  // Search
  searchInput?.addEventListener('input', () => {
    galleryState.search = searchInput.value;
    btnSearchClear?.classList.toggle('hidden', !galleryState.search);
    renderGallery();
  });

  btnSearchClear?.addEventListener('click', () => {
    galleryState.search = '';
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus();
    }
    btnSearchClear.classList.add('hidden');
    renderGallery();
  });

  // Collections navigation
  document.getElementById('cg-collections-nav')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.cg-nav-item');
    if (!btn) return;
    galleryState.collection = btn.dataset.collection || 'all';
    if (galleryState.multiSelectMode) {
      galleryState.selectedIds.clear();
      resetBulkDeleteConfirm();
    }
    renderGallery();
  });

  // Clear tags filter
  btnClearTags?.addEventListener('click', () => {
    galleryState.selectedTags.clear();
    renderGallery();
  });

  // Quick Filters
  document.getElementById('cg-quick-filters')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.cg-qfilter-chip');
    if (!chip) return;
    const key = chip.dataset.qfilter;
    if (!key) return;
    if (galleryState.quickFilters.has(key)) galleryState.quickFilters.delete(key);
    else galleryState.quickFilters.add(key);
    renderGallery();
  });

  // Reset all filters from empty state
  btnResetFilters?.addEventListener('click', () => {
    galleryState.collection = 'all';
    galleryState.selectedTags.clear();
    galleryState.quickFilters.clear();
    galleryState.search = '';
    if (searchInput) searchInput.value = '';
    btnSearchClear?.classList.add('hidden');
    renderGallery();
  });

  // Custom Sort Dropdown
  const sortWrap = document.getElementById('cg-sort-dropdown-wrap');
  const sortTrigger = document.getElementById('btn-cg-sort-trigger');
  const sortMenu = document.getElementById('cg-sort-menu');
  const favFirstCheck = document.getElementById('cg-sort-fav-first');

  if (favFirstCheck) {
    favFirstCheck.checked = galleryState.favoritesFirst;
    favFirstCheck.addEventListener('change', () => {
      galleryState.favoritesFirst = favFirstCheck.checked;
      localStorage.setItem(STORAGE_FAV_FIRST_KEY, String(galleryState.favoritesFirst));
      renderGallery();
    });
  }

  sortTrigger?.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = sortMenu?.classList.contains('hidden');
    sortMenu?.classList.toggle('hidden', !willOpen);
    sortTrigger.classList.toggle('open', Boolean(willOpen));
  });

  sortMenu?.addEventListener('click', (e) => {
    const opt = e.target.closest('.cg-sort-option');
    if (!opt) return;
    const val = opt.dataset.sort;
    if (val && SORT_LABELS[val]) {
      galleryState.sortBy = val;
      localStorage.setItem(STORAGE_SORT_KEY, val);
      syncSortDropdownUI();
      sortMenu.classList.add('hidden');
      sortTrigger?.classList.remove('open');
      renderGallery();
    }
  });

  // View Mode Switcher
  document.getElementById('cg-view-toggles')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.cg-view-btn');
    if (!btn) return;
    const mode = btn.dataset.view;
    if (!mode) return;
    galleryState.viewMode = mode;
    localStorage.setItem(STORAGE_VIEW_KEY, mode);
    syncViewToggleUI();
    renderGalleryGrid();
  });

  // Surprise Me (Random Character)
  btnRandom?.addEventListener('click', () => {
    const filtered = getFilteredSortedCharacters();
    if (filtered.length === 0) {
      showToast('No characters in current view', 'info');
      return;
    }
    let pool = filtered;
    if (filtered.length > 1 && galleryState.inspectedCharId) {
      pool = filtered.filter(c => c.id !== galleryState.inspectedCharId);
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) {
      galleryState.inspectedCharId = pick.id;
      galleryState.inspectorTab = 'overview';
      renderGallery();
      const cardEl = document.querySelector(`#gallery-grid [data-char-id="${pick.id}"]`);
      cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });

  // Multi-Select Toggle
  btnMultiSelect?.addEventListener('click', () => {
    toggleMultiSelectMode(!galleryState.multiSelectMode);
  });

  // Footer Buttons
  btnImport?.addEventListener('click', () => {
    document.getElementById('import-input')?.click();
  });

  btnNewChar?.addEventListener('click', () => {
    openCharacterEditor();
  });

  // Bulk Action Buttons
  document.getElementById('btn-cg-bulk-select-all')?.addEventListener('click', () => {
    const visible = getFilteredSortedCharacters();
    const allSelected = visible.length > 0 && visible.every(c => galleryState.selectedIds.has(c.id));
    if (allSelected) {
      visible.forEach(c => galleryState.selectedIds.delete(c.id));
    } else {
      visible.forEach(c => galleryState.selectedIds.add(c.id));
    }
    resetBulkDeleteConfirm();
    renderGalleryGrid();
    updateBulkBarUI();
  });

  document.getElementById('btn-cg-bulk-cancel')?.addEventListener('click', () => {
    toggleMultiSelectMode(false);
  });

  document.getElementById('btn-cg-bulk-tag')?.addEventListener('click', async () => {
    const ids = Array.from(galleryState.selectedIds);
    if (ids.length === 0) return;
    const raw = await showPrompt('Add Tags', `Enter comma-separated tags for ${ids.length} character(s):`, '');
    if (!raw || !raw.trim()) return;
    const toAdd = raw.split(',').map(t => t.trim()).filter(Boolean);
    if (toAdd.length === 0) return;

    for (const id of ids) {
      const char = characterStore.getById(id);
      if (!char) continue;
      await characterStore.updateFields(id, { tags: [...(char.tags || []), ...toAdd] });
    }
    renderCharacterList();
    renderGallery();
    showToast(`Tagged ${ids.length} character${ids.length === 1 ? '' : 's'}`);
  });

  document.getElementById('btn-cg-bulk-fav')?.addEventListener('click', async () => {
    const ids = Array.from(galleryState.selectedIds);
    if (ids.length === 0) return;
    const chars = ids.map(id => characterStore.getById(id)).filter(Boolean);
    const allFav = chars.every(c => c.is_favorite);
    const nextVal = !allFav;

    for (const c of chars) {
      await characterStore.updateFields(c.id, { is_favorite: nextVal });
    }
    renderCharacterList();
    renderGallery();
    showToast(nextVal ? `Added ${chars.length} to Favorites` : `Removed ${chars.length} from Favorites`);
  });

  document.getElementById('btn-cg-bulk-archive')?.addEventListener('click', async () => {
    const ids = Array.from(galleryState.selectedIds);
    if (ids.length === 0) return;
    const shouldRestore = galleryState.collection === 'archived';
    for (const id of ids) {
      await characterStore.updateFields(id, { is_archived: !shouldRestore, is_pinned: shouldRestore ? undefined : false });
    }
    galleryState.selectedIds.clear();
    renderCharacterList();
    renderGallery();
    showToast(shouldRestore ? `Restored ${ids.length} character(s)` : `Archived ${ids.length} character(s)`);
  });

  document.getElementById('btn-cg-bulk-export')?.addEventListener('click', async () => {
    const ids = Array.from(galleryState.selectedIds);
    if (ids.length === 0) return;
    showToast(`Exporting ${ids.length} character card(s)...`, 'info');
    let exported = 0;
    for (const id of ids) {
      const char = characterStore.getById(id);
      if (!char) continue;
      try {
        await exportCharacterCard(char, 'png');
        exported += 1;
        await new Promise(r => setTimeout(r, 180));
      } catch (err) {
        console.warn('[CharacterGallery] Bulk export error:', err);
      }
    }
    if (exported > 0) showToast(`Exported ${exported} PNG card(s)`);
  });

  document.getElementById('btn-cg-bulk-delete')?.addEventListener('click', async () => {
    const ids = Array.from(galleryState.selectedIds);
    if (ids.length === 0) return;

    if (!galleryState.bulkDeleteConfirming) {
      galleryState.bulkDeleteConfirming = true;
      updateBulkBarUI();
      clearTimeout(galleryState.bulkDeleteTimer);
      galleryState.bulkDeleteTimer = setTimeout(() => {
        resetBulkDeleteConfirm();
        updateBulkBarUI();
      }, 4000);
      return;
    }

    resetBulkDeleteConfirm();
    for (const id of ids) {
      await characterStore.delete(id);
      if (appState.currentCharacter?.id === id) {
        appState.currentCharacter = null;
        appState.currentChat = null;
        const headerName = document.getElementById('header-char-name');
        if (headerName) headerName.textContent = 'Select a character';
      }
      if (galleryState.inspectedCharId === id) {
        galleryState.inspectedCharId = null;
      }
    }
    galleryState.selectedIds.clear();
    renderCharacterList();
    renderGallery();
    showToast(`Deleted ${ids.length} character${ids.length === 1 ? '' : 's'}`);
  });

  // Batch Drag & Drop inside Gallery Workspace
  const workspace = document.getElementById('cg-workspace');
  const dropOverlay = document.getElementById('cg-drop-overlay');
  let dragDepth = 0;

  if (workspace && dropOverlay) {
    workspace.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepth += 1;
      dropOverlay.classList.remove('hidden');
    });

    workspace.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
    });

    workspace.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.classList.add('hidden');
    });

    workspace.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepth = 0;
      dropOverlay.classList.add('hidden');
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length > 0) {
        await handleCharacterImportFiles(files);
      }
    });
  }

  // Global dismiss for sort menu & context menu
  document.addEventListener('click', (e) => {
    if (sortMenu && !sortMenu.classList.contains('hidden') && !sortWrap?.contains(e.target)) {
      sortMenu.classList.add('hidden');
      sortTrigger?.classList.remove('open');
    }
    const ctxMenu = document.getElementById('cg-context-menu');
    if (ctxMenu && !ctxMenu.classList.contains('hidden') && !ctxMenu.contains(e.target)) {
      closeGalleryContextMenu();
    }
  });

  // Keyboard shortcuts when gallery is open
  document.addEventListener('keydown', (e) => {
    if (!isGalleryOpen()) return;
    // Ignore if another modal (like Character Editor or Confirm) is stacked above gallery
    const modal = document.getElementById('character-gallery-modal');
    if (modal?.classList.contains('ui-stacked')) return;

    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA';

    if (e.key === '/' && !isTyping && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      searchInput?.focus();
      searchInput?.select();
      return;
    }

    if (e.key === 'Escape') {
      const ctxMenu = document.getElementById('cg-context-menu');
      if (ctxMenu && !ctxMenu.classList.contains('hidden')) {
        e.stopPropagation();
        closeGalleryContextMenu();
        return;
      }
      if (sortMenu && !sortMenu.classList.contains('hidden')) {
        e.stopPropagation();
        sortMenu.classList.add('hidden');
        sortTrigger?.classList.remove('open');
        return;
      }
      if (galleryState.multiSelectMode) {
        e.stopPropagation();
        toggleMultiSelectMode(false);
        return;
      }
      if (galleryState.inspectedCharId && !isTyping) {
        e.stopPropagation();
        galleryState.inspectedCharId = null;
        renderGallery();
      }
    }
  });

  syncSortDropdownUI();
  syncViewToggleUI();
}

function openCharacterGallery() {
  openWindow('character-gallery-modal');
  closeGalleryContextMenu();
  syncSortDropdownUI();
  syncViewToggleUI();
  renderGallery();

  // Preload chat sessions in background so chat counts, Untouched, and Most Chats are exact
  preloadAllCharacterChats();
}

function closeCharacterGallery() {
  closeGalleryContextMenu();
  toggleMultiSelectMode(false, false);
  closeModal('character-gallery-modal');
}

async function preloadAllCharacterChats() {
  if (galleryState.chatsPreloaded) return;
  const all = characterStore.getAll();
  if (all.length === 0) return;
  try {
    await Promise.allSettled(all.map(c => chatStore.loadForCharacter(c.id)));
    galleryState.chatsPreloaded = true;
    if (isGalleryOpen()) {
      const pane = document.getElementById('cg-grid-pane');
      const savedScrollTop = pane ? pane.scrollTop : 0;
      renderGallerySidebar();
      renderInspector();
      const needsGridRefresh =
        galleryState.collection === 'recent' ||
        galleryState.collection === 'untouched' ||
        galleryState.sortBy === 'chats_desc';
      if (needsGridRefresh) {
        renderGalleryGrid();
      }
      if (pane) pane.scrollTop = savedScrollTop;
    }
  } catch (err) {
    console.warn('[CharacterGallery] Chat preload error:', err);
  }
}

function syncSortDropdownUI() {
  const label = document.getElementById('cg-sort-label');
  if (label) label.textContent = SORT_LABELS[galleryState.sortBy] || 'Recent Chat';

  document.querySelectorAll('#cg-sort-menu .cg-sort-option').forEach(opt => {
    opt.classList.toggle('active', opt.dataset.sort === galleryState.sortBy);
  });
}

function syncViewToggleUI() {
  document.querySelectorAll('#cg-view-toggles .cg-view-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === galleryState.viewMode);
  });
}

function toggleMultiSelectMode(enabled, rerender = true) {
  galleryState.multiSelectMode = Boolean(enabled);
  if (!galleryState.multiSelectMode) {
    galleryState.selectedIds.clear();
  }
  resetBulkDeleteConfirm();

  document.getElementById('btn-cg-multiselect')?.classList.toggle('active', galleryState.multiSelectMode);
  document.getElementById('cg-footer-normal')?.classList.toggle('hidden', galleryState.multiSelectMode);
  document.getElementById('cg-footer-bulk')?.classList.toggle('hidden', !galleryState.multiSelectMode);

  updateBulkBarUI();
  if (rerender && isGalleryOpen()) {
    renderGalleryGrid();
  }
}

function resetBulkDeleteConfirm() {
  galleryState.bulkDeleteConfirming = false;
  clearTimeout(galleryState.bulkDeleteTimer);
  galleryState.bulkDeleteTimer = null;
}

function updateBulkBarUI() {
  const count = galleryState.selectedIds.size;
  const countEl = document.getElementById('cg-bulk-count');
  if (countEl) countEl.textContent = `${count} selected`;

  const visible = getFilteredSortedCharacters();
  const selectAllBtn = document.getElementById('btn-cg-bulk-select-all');
  if (selectAllBtn) {
    const allSelected = visible.length > 0 && visible.every(c => galleryState.selectedIds.has(c.id));
    selectAllBtn.textContent = allSelected ? 'Deselect All' : 'Select All';
  }

  const archiveBtn = document.getElementById('btn-cg-bulk-archive');
  if (archiveBtn) {
    archiveBtn.textContent = galleryState.collection === 'archived' ? 'Restore' : 'Archive';
  }

  const actionIds = ['btn-cg-bulk-tag', 'btn-cg-bulk-fav', 'btn-cg-bulk-archive', 'btn-cg-bulk-export', 'btn-cg-bulk-delete'];
  actionIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = count === 0;
  });

  const delBtn = document.getElementById('btn-cg-bulk-delete');
  const delLabel = document.getElementById('cg-bulk-delete-label');
  if (delBtn && delLabel) {
    delBtn.classList.toggle('confirming', galleryState.bulkDeleteConfirming);
    delLabel.textContent = galleryState.bulkDeleteConfirming ? `Confirm (${count})` : 'Delete';
  }
}

// ─── Filtering & Sorting ────────────────────────────────────────────

function getFilteredSortedCharacters() {
  const all = characterStore.getAll();
  const col = galleryState.collection;

  let list = all.filter(c => {
    if (col === 'archived') return Boolean(c.is_archived);
    if (c.is_archived) return false;
    if (col === 'favorites') return Boolean(c.is_favorite);
    if (col === 'pinned') return Boolean(c.is_pinned);
    if (col === 'recent') return getCharacterChatCount(c.id) > 0 && isWithinLastDays(c.last_chat_at, 7);
    if (col === 'untouched') return getCharacterChatCount(c.id) === 0;
    return true;
  });

  // Tag filters (AND across selected tags)
  if (galleryState.selectedTags.size > 0) {
    list = list.filter(c => {
      const charTagKeys = new Set((c.tags || []).map(t => t.toLowerCase()));
      for (const req of galleryState.selectedTags) {
        if (!charTagKeys.has(req)) return false;
      }
      return true;
    });
  }

  // Quick feature filters
  if (galleryState.quickFilters.has('greetings')) {
    list = list.filter(c => Array.isArray(c.alternate_greetings) && c.alternate_greetings.length > 0);
  }
  if (galleryState.quickFilters.has('sysprompt')) {
    list = list.filter(c => Boolean((c.system_prompt || '').trim()));
  }
  if (galleryState.quickFilters.has('notes')) {
    list = list.filter(c => Boolean((c.creator_notes || '').trim()));
  }

  // Search query
  const q = galleryState.search.trim().toLowerCase();
  if (q) {
    list = list.filter(c => {
      const tagsJoined = (c.tags || []).join(' ').toLowerCase();
      return (
        (c.name || '').toLowerCase().includes(q) ||
        (c.description || '').toLowerCase().includes(q) ||
        (c.personality || '').toLowerCase().includes(q) ||
        (c.scenario || '').toLowerCase().includes(q) ||
        (c.creator_notes || '').toLowerCase().includes(q) ||
        tagsJoined.includes(q)
      );
    });
  }

  // Sort
  const sortBy = galleryState.sortBy;
  const favFirst = galleryState.favoritesFirst;

  list.sort((a, b) => {
    if (favFirst && col !== 'favorites' && Boolean(a.is_favorite) !== Boolean(b.is_favorite)) {
      return a.is_favorite ? -1 : 1;
    }
    if (sortBy === 'last_chat') {
      return new Date(b.last_chat_at || b.created_at || 0) - new Date(a.last_chat_at || a.created_at || 0);
    }
    if (sortBy === 'name_asc') {
      return (a.name || '').localeCompare(b.name || '');
    }
    if (sortBy === 'name_desc') {
      return (b.name || '').localeCompare(a.name || '');
    }
    if (sortBy === 'created_desc') {
      return new Date(b.created_at || 0) - new Date(a.created_at || 0);
    }
    if (sortBy === 'created_asc') {
      return new Date(a.created_at || 0) - new Date(b.created_at || 0);
    }
    if (sortBy === 'chats_desc') {
      const diff = getCharacterChatCount(b.id) - getCharacterChatCount(a.id);
      return diff !== 0 ? diff : (a.name || '').localeCompare(b.name || '');
    }
    if (sortBy === 'tokens_desc') {
      return getCharacterTokenBreakdown(b).total - getCharacterTokenBreakdown(a).total;
    }
    if (sortBy === 'tokens_asc') {
      return getCharacterTokenBreakdown(a).total - getCharacterTokenBreakdown(b).total;
    }
    return 0;
  });

  return list;
}

// ─── Render Whole Gallery ───────────────────────────────────────────

function renderGallery() {
  renderGallerySidebar();
  renderGalleryGrid();
  renderInspector();
  updateBulkBarUI();
}

function renderGallerySidebar() {
  const all = characterStore.getAll();
  const activeChars = all.filter(c => !c.is_archived);
  const archivedChars = all.filter(c => c.is_archived);
  const favCount = activeChars.filter(c => c.is_favorite).length;
  const pinCount = activeChars.filter(c => c.is_pinned).length;
  const recentCount = activeChars.filter(c => getCharacterChatCount(c.id) > 0 && isWithinLastDays(c.last_chat_at, 7)).length;
  const untouchedCount = activeChars.filter(c => getCharacterChatCount(c.id) === 0).length;

  let totalChats = 0;
  for (const c of all) totalChats += getCharacterChatCount(c.id);

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };

  setText('cg-header-count', activeChars.length);
  setText('cg-count-all', activeChars.length);
  setText('cg-count-favorites', favCount);
  setText('cg-count-pinned', pinCount);
  setText('cg-count-recent', recentCount);
  setText('cg-count-untouched', untouchedCount);
  setText('cg-count-archived', archivedChars.length);
  setText('cg-stat-roster', activeChars.length);
  setText('cg-stat-chats', totalChats);

  // Active collection highlight
  document.querySelectorAll('#cg-collections-nav .cg-nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.collection === galleryState.collection);
  });

  // Quick filter chips highlight
  document.querySelectorAll('#cg-quick-filters .cg-qfilter-chip').forEach(chip => {
    chip.classList.toggle('active', galleryState.quickFilters.has(chip.dataset.qfilter));
  });

  // Tags list
  const tagsContainer = document.getElementById('cg-tags-list');
  const clearTagsBtn = document.getElementById('btn-cg-clear-tags');
  clearTagsBtn?.classList.toggle('hidden', galleryState.selectedTags.size === 0);

  if (tagsContainer) {
    const tags = characterStore.getAllTags(galleryState.collection === 'archived');
    if (tags.length === 0) {
      tagsContainer.innerHTML = `<div class="cg-tags-empty">No tags yet</div>`;
    } else {
      tagsContainer.innerHTML = tags.map(({ tag, count }) => {
        const key = tag.toLowerCase();
        const isActive = galleryState.selectedTags.has(key);
        return `
          <button type="button" class="cg-tag-filter-btn ${isActive ? 'active' : ''}" data-tag-key="${escapeHtml(key)}">
            <span class="cg-tag-filter-name">${escapeHtml(tag)}</span>
            <span class="cg-tag-filter-count">${count}</span>
          </button>
        `;
      }).join('');

      tagsContainer.querySelectorAll('.cg-tag-filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.tagKey;
          if (!key) return;
          if (galleryState.selectedTags.has(key)) galleryState.selectedTags.delete(key);
          else galleryState.selectedTags.add(key);
          renderGallery();
        });
      });
    }
  }
}

// ─── Render Grid / List ─────────────────────────────────────────────

function renderActiveFiltersBar() {
  const bar = document.getElementById('cg-active-filters');
  if (!bar) return;

  const chips = [];
  for (const tagKey of galleryState.selectedTags) {
    chips.push(`<span class="cg-active-filter-chip">#${escapeHtml(tagKey)} <button type="button" data-clear-tag="${escapeHtml(tagKey)}">×</button></span>`);
  }
  const qLabels = { greetings: 'Alt Greetings', sysprompt: 'Sys Prompt', notes: 'Notes' };
  for (const qf of galleryState.quickFilters) {
    chips.push(`<span class="cg-active-filter-chip">${qLabels[qf] || qf} <button type="button" data-clear-qf="${escapeHtml(qf)}">×</button></span>`);
  }

  if (chips.length === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }

  bar.classList.remove('hidden');
  bar.innerHTML = chips.join('');

  bar.querySelectorAll('[data-clear-tag]').forEach(btn => {
    btn.addEventListener('click', () => {
      galleryState.selectedTags.delete(btn.dataset.clearTag);
      renderGallery();
    });
  });

  bar.querySelectorAll('[data-clear-qf]').forEach(btn => {
    btn.addEventListener('click', () => {
      galleryState.quickFilters.delete(btn.dataset.clearQf);
      renderGallery();
    });
  });
}

function renderGalleryGrid() {
  const grid = document.getElementById('gallery-grid');
  const pane = document.getElementById('cg-grid-pane');
  const savedScrollTop = pane ? pane.scrollTop : 0;
  const emptyState = document.getElementById('cg-empty-state');
  const emptyTitle = document.getElementById('cg-empty-title');
  const emptySub = document.getElementById('cg-empty-sub');
  const btnReset = document.getElementById('btn-cg-reset-filters');
  if (!grid) return;

  renderActiveFiltersBar();

  const characters = getFilteredSortedCharacters();
  const showingEl = document.getElementById('cg-stat-showing');
  if (showingEl) showingEl.textContent = String(characters.length);

  grid.classList.remove('view-compact', 'view-list');
  if (galleryState.viewMode === 'compact') grid.classList.add('view-compact');
  else if (galleryState.viewMode === 'list') grid.classList.add('view-list');

  if (characters.length === 0) {
    grid.innerHTML = '';
    grid.classList.add('hidden');
    emptyState?.classList.remove('hidden');

    const hasFilters = Boolean(
      galleryState.search.trim() ||
      galleryState.selectedTags.size > 0 ||
      galleryState.quickFilters.size > 0 ||
      galleryState.collection !== 'all'
    );

    if (emptyTitle) emptyTitle.textContent = hasFilters ? 'No matching characters' : 'Your gallery is empty';
    if (emptySub) {
      emptySub.textContent = hasFilters
        ? 'Try adjusting your search query, tags, or active collection.'
        : 'Create a new character or drop SillyTavern .png / .json cards anywhere here to import.';
    }
    btnReset?.classList.toggle('hidden', !hasFilters);
    return;
  }

  grid.classList.remove('hidden');
  emptyState?.classList.add('hidden');

  const activeCharId = appState.currentCharacter?.id;
  const isList = galleryState.viewMode === 'list';

  if (isList) {
    grid.innerHTML = characters.map(char => buildListRowHtml(char, activeCharId)).join('');
  } else {
    grid.innerHTML = characters.map(char => buildCardHtml(char, activeCharId)).join('');
  }

  attachGalleryItemHandlers(grid);
  if (pane && savedScrollTop > 0) {
    pane.scrollTop = savedScrollTop;
  }
}

function buildCardHtml(char, activeCharId) {
  const avatarHtml = char.avatar
    ? `<img src="${char.avatar}" alt="${escapeHtml(char.name)}" loading="lazy">`
    : AVATAR_PLACEHOLDER_SVG;

  const isInspected = galleryState.inspectedCharId === char.id;
  const isBulkSelected = galleryState.multiSelectMode && galleryState.selectedIds.has(char.id);
  const isCurrentActive = activeCharId === char.id;
  const chatsCount = getCharacterChatCount(char.id);
  const tokens = getCharacterTokenBreakdown(char).total;
  const altCount = Array.isArray(char.alternate_greetings) ? char.alternate_greetings.length : 0;
  const shownTags = (char.tags || []).slice(0, 2);

  const checkHtml = galleryState.multiSelectMode
    ? `<span class="cg-card-check ${isBulkSelected ? 'checked' : ''}">${isBulkSelected ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>' : ''}</span>`
    : `
      <button type="button" class="cg-card-badge-btn ${char.is_favorite ? 'is-active' : ''}" data-fav-char="${char.id}" title="${char.is_favorite ? 'Remove Favorite' : 'Favorite'}">
        <svg viewBox="0 0 24 24" fill="${char.is_favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
      </button>
      ${char.is_pinned ? `<span class="cg-card-badge-btn is-active" style="pointer-events:none;" title="Pinned to sidebar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg></span>` : ''}
      ${isCurrentActive ? '<span class="cg-card-active-dot" title="Active in chat"></span>' : ''}
    `;

  const actionsHtml = galleryState.multiSelectMode
    ? ''
    : `
      <div class="character-card-actions">
        <button type="button" class="cg-card-action-btn" data-open-chat="${char.id}" title="Open Chat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        </button>
        <button type="button" class="cg-card-action-btn" data-card-menu="${char.id}" title="More actions">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="12" r="1.5"/></svg>
        </button>
      </div>
    `;

  return `
    <div class="character-card ${isInspected ? 'selected' : ''} ${isBulkSelected ? 'bulk-selected' : ''}" data-char-id="${char.id}">
      <div class="character-card-avatar">${avatarHtml}</div>
      <div class="cg-card-top-left">${checkHtml}</div>
      ${actionsHtml}
      <div class="character-card-info">
        <div class="character-card-name">${escapeHtml(char.name)}</div>
        <div class="character-card-desc">${escapeHtml(char.personality || char.description || '')}</div>
        <div class="cg-card-meta-row">
          <span class="cg-meta-chip" title="Estimated card tokens">${formatCompactTokens(tokens)}</span>
          ${chatsCount > 0 ? `<span class="cg-meta-chip" title="Chat sessions">${chatsCount} chat${chatsCount === 1 ? '' : 's'}</span>` : ''}
          ${altCount > 0 ? `<span class="cg-meta-chip" title="Alternate greetings">+${altCount} greet</span>` : ''}
          ${shownTags.map(t => `<span class="cg-meta-chip">#${escapeHtml(t)}</span>`).join('')}
        </div>
      </div>
    </div>
  `;
}

function buildListRowHtml(char, activeCharId) {
  const avatarHtml = char.avatar
    ? `<img src="${char.avatar}" alt="${escapeHtml(char.name)}" loading="lazy">`
    : AVATAR_PLACEHOLDER_SVG;

  const isInspected = galleryState.inspectedCharId === char.id;
  const isBulkSelected = galleryState.multiSelectMode && galleryState.selectedIds.has(char.id);
  const isCurrentActive = activeCharId === char.id;
  const chatsCount = getCharacterChatCount(char.id);
  const tokens = getCharacterTokenBreakdown(char).total;
  const shownTags = (char.tags || []).slice(0, 3);

  const checkHtml = galleryState.multiSelectMode
    ? `<span class="cg-card-check ${isBulkSelected ? 'checked' : ''}">${isBulkSelected ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>' : ''}</span>`
    : '';

  return `
    <div class="cg-list-row ${isInspected ? 'selected' : ''} ${isBulkSelected ? 'bulk-selected' : ''}" data-char-id="${char.id}">
      ${checkHtml}
      <div class="cg-list-avatar">${avatarHtml}</div>
      <div class="cg-list-main">
        <div class="cg-list-name-row">
          <span class="cg-list-name">${escapeHtml(char.name)}</span>
          ${isCurrentActive ? '<span class="cg-card-active-dot" title="Active in chat"></span>' : ''}
          ${char.is_pinned ? '<span class="cg-meta-chip">Pinned</span>' : ''}
          ${char.is_archived ? '<span class="cg-meta-chip">Archived</span>' : ''}
        </div>
        <div class="cg-list-desc">${escapeHtml(char.personality || char.description || 'No description')}</div>
      </div>
      <div class="cg-list-tags">
        ${shownTags.map(t => `<span class="cg-meta-chip">#${escapeHtml(t)}</span>`).join('')}
      </div>
      <div class="cg-list-metrics">
        <span title="Card tokens">${formatCompactTokens(tokens)}</span>
        <span title="Chats">${chatsCount} chat${chatsCount === 1 ? '' : 's'}</span>
      </div>
      ${galleryState.multiSelectMode ? '' : `
        <div class="cg-list-actions">
          <button type="button" class="cg-card-action-btn ${char.is_favorite ? 'is-active' : ''}" data-fav-char="${char.id}" title="${char.is_favorite ? 'Remove Favorite' : 'Favorite'}" style="${char.is_favorite ? 'background:rgba(240,242,247,0.9);color:#14151a;' : ''}">
            <svg viewBox="0 0 24 24" fill="${char.is_favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          </button>
          <button type="button" class="cg-card-action-btn" data-open-chat="${char.id}" title="Open Chat">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          </button>
          <button type="button" class="cg-card-action-btn" data-card-menu="${char.id}" title="More actions">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="12" r="1.5"/></svg>
          </button>
        </div>
      `}
    </div>
  `;
}

function attachGalleryItemHandlers(grid) {
  grid.querySelectorAll('[data-char-id]').forEach(el => {
    const id = el.dataset.charId;

    // Single click: select & open Inspector (or toggle bulk selection)
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      closeGalleryContextMenu();

      if (galleryState.multiSelectMode) {
        if (galleryState.selectedIds.has(id)) galleryState.selectedIds.delete(id);
        else galleryState.selectedIds.add(id);
        resetBulkDeleteConfirm();
        renderGalleryGrid();
        updateBulkBarUI();
        return;
      }

      galleryState.inspectedCharId = id;
      renderGalleryGrid();
      renderInspector();
    });

    // Double click: jump straight into chat
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('button') || galleryState.multiSelectMode) return;
      const char = characterStore.getById(id);
      if (char) {
        openCharacterChatFromGallery(char);
      }
    });

    // Right click: context menu
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openGalleryContextMenu(id, e.clientX, e.clientY);
    });
  });

  // Favorite button
  grid.querySelectorAll('[data-fav-char]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.favChar;
      const char = characterStore.getById(id);
      if (!char) return;
      await characterStore.updateFields(id, { is_favorite: !char.is_favorite });
      renderCharacterList();
      renderGallery();
    });
  });

  // Quick Open Chat button
  grid.querySelectorAll('[data-open-chat]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const char = characterStore.getById(btn.dataset.openChat);
      if (char) openCharacterChatFromGallery(char);
    });
  });

  // More menu button
  grid.querySelectorAll('[data-card-menu]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rect = btn.getBoundingClientRect();
      openGalleryContextMenu(btn.dataset.cardMenu, rect.right, rect.bottom + 4);
    });
  });
}

function openCharacterChatFromGallery(character, sessionId = null, options = null) {
  selectCharacter(character, sessionId, options);
  closeCharacterGallery();
  renderCharacterList();
}

// ─── Right Inspector (Master-Detail) ────────────────────────────────

function renderInspector() {
  const panel = document.getElementById('cg-inspector');
  if (!panel) return;

  const char = galleryState.inspectedCharId ? characterStore.getById(galleryState.inspectedCharId) : null;
  if (!char) {
    panel.classList.add('hidden');
    panel.innerHTML = '';
    return;
  }

  panel.classList.remove('hidden');

  const avatarHtml = char.avatar
    ? `<img src="${char.avatar}" alt="${escapeHtml(char.name)}">`
    : AVATAR_PLACEHOLDER_SVG;

  const chatsCount = getCharacterChatCount(char.id);
  const altGreetings = Array.isArray(char.alternate_greetings) ? char.alternate_greetings : [];
  const totalGreetings = (char.first_message ? 1 : 0) + altGreetings.length;
  const breakdown = getCharacterTokenBreakdown(char);
  const tags = Array.isArray(char.tags) ? char.tags : [];

  panel.innerHTML = `
    <div class="cg-insp-header">
      <span class="cg-insp-header-title">Character Inspector</span>
      <button type="button" class="cg-insp-close" id="btn-cg-insp-close" title="Close Inspector">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>

    <div class="cg-insp-hero">
      <div class="cg-insp-avatar" id="cg-insp-avatar" title="${char.avatar ? 'Click to zoom avatar' : ''}">
        ${avatarHtml}
      </div>
      <div class="cg-insp-identity">
        <div class="cg-insp-name">${escapeHtml(char.name)}</div>
        <div class="cg-insp-submeta">
          <span>${breakdown.total.toLocaleString()} tok</span>
          <span>·</span>
          <span>${chatsCount} chat${chatsCount === 1 ? '' : 's'}</span>
          ${char.is_archived ? '<span>· Archived</span>' : ''}
        </div>
        <div class="cg-insp-flag-row">
          <button type="button" class="cg-insp-icon-toggle ${char.is_favorite ? 'active' : ''}" id="btn-cg-insp-fav">
            <svg viewBox="0 0 24 24" fill="${char.is_favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
            <span>${char.is_favorite ? 'Favorited' : 'Favorite'}</span>
          </button>
          <button type="button" class="cg-insp-icon-toggle ${char.is_pinned ? 'active' : ''}" id="btn-cg-insp-pin">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
            <span>${char.is_pinned ? 'Pinned' : 'Pin'}</span>
          </button>
        </div>
      </div>
    </div>

    <div class="cg-insp-cta-row">
      <button type="button" class="cg-primary-btn" id="btn-cg-insp-open">
        <span>${chatsCount > 0 ? 'Continue Chat' : 'Start Chat'}</span>
      </button>
      <button type="button" class="cg-secondary-btn" id="btn-cg-insp-newchat" title="Start a fresh chat session">New Chat</button>
      <button type="button" class="cg-secondary-btn" id="btn-cg-insp-edit" title="Edit Character">Edit</button>
    </div>

    <div class="cg-insp-tools-row">
      <button type="button" class="cg-insp-tool-btn" id="btn-cg-insp-dup" title="Duplicate character">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        <span>Duplicate</span>
      </button>
      <button type="button" class="cg-insp-tool-btn" id="btn-cg-insp-png" title="Export SillyTavern PNG Card">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        <span>PNG</span>
      </button>
      <button type="button" class="cg-insp-tool-btn" id="btn-cg-insp-json" title="Export V3 JSON Card">
        <span>JSON</span>
      </button>
      <button type="button" class="cg-insp-tool-btn" id="btn-cg-insp-archive" title="${char.is_archived ? 'Restore from Archive' : 'Move to Archive'}">
        <span>${char.is_archived ? 'Restore' : 'Archive'}</span>
      </button>
      <button type="button" class="cg-insp-tool-btn danger" id="btn-cg-insp-delete" title="Delete character">
        <span>Delete</span>
      </button>
    </div>

    <div class="cg-insp-tags-box" id="cg-insp-tags-box">
      ${tags.map(t => `
        <span class="cg-insp-tag-chip">
          <span>#${escapeHtml(t)}</span>
          <button type="button" class="cg-insp-tag-remove" data-remove-tag="${escapeHtml(t)}" title="Remove tag">×</button>
        </span>
      `).join('')}
      <input type="text" id="cg-insp-tag-input" class="cg-insp-tag-input" placeholder="+ add tag" autocomplete="off" />
    </div>

    <div class="cg-insp-tabs" id="cg-insp-tabs">
      <button type="button" class="cg-insp-tab ${galleryState.inspectorTab === 'overview' ? 'active' : ''}" data-insp-tab="overview">Overview</button>
      <button type="button" class="cg-insp-tab ${galleryState.inspectorTab === 'greetings' ? 'active' : ''}" data-insp-tab="greetings">Greetings${totalGreetings ? ` (${totalGreetings})` : ''}</button>
      <button type="button" class="cg-insp-tab ${galleryState.inspectorTab === 'chats' ? 'active' : ''}" data-insp-tab="chats">Chats${chatsCount ? ` (${chatsCount})` : ''}</button>
      <button type="button" class="cg-insp-tab ${galleryState.inspectorTab === 'tokens' ? 'active' : ''}" data-insp-tab="tokens">Tokens</button>
    </div>

    <div class="cg-insp-body" id="cg-insp-body"></div>
  `;

  // Wire inspector controls
  document.getElementById('btn-cg-insp-close')?.addEventListener('click', () => {
    galleryState.inspectedCharId = null;
    renderGalleryGrid();
    renderInspector();
  });

  document.getElementById('cg-insp-avatar')?.addEventListener('click', () => {
    if (char.avatar) openLightbox(char.avatar);
  });

  document.getElementById('btn-cg-insp-fav')?.addEventListener('click', async () => {
    await characterStore.updateFields(char.id, { is_favorite: !char.is_favorite });
    renderCharacterList();
    renderGallery();
  });

  document.getElementById('btn-cg-insp-pin')?.addEventListener('click', async () => {
    await characterStore.updateFields(char.id, { is_pinned: !char.is_pinned });
    renderCharacterList();
    renderGallery();
  });

  document.getElementById('btn-cg-insp-open')?.addEventListener('click', () => {
    openCharacterChatFromGallery(char);
  });

  document.getElementById('btn-cg-insp-newchat')?.addEventListener('click', () => {
    openCharacterChatFromGallery(char, 'NEW');
  });

  document.getElementById('btn-cg-insp-edit')?.addEventListener('click', () => {
    openCharacterEditor(char);
  });

  document.getElementById('btn-cg-insp-dup')?.addEventListener('click', async () => {
    const copy = await characterStore.duplicate(char.id);
    if (copy) {
      galleryState.inspectedCharId = copy.id;
      renderCharacterList();
      renderGallery();
      showToast(`Duplicated as "${copy.name}"`);
    }
  });

  document.getElementById('btn-cg-insp-png')?.addEventListener('click', async () => {
    try {
      showToast(`Exporting "${char.name}" PNG...`, 'info');
      await exportCharacterCard(char, 'png');
      showToast('Exported PNG card!');
    } catch (err) {
      showToast(`Export failed: ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-cg-insp-json')?.addEventListener('click', async () => {
    try {
      await exportCharacterCard(char, 'json');
      showToast('Exported JSON card!');
    } catch (err) {
      showToast(`Export failed: ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-cg-insp-archive')?.addEventListener('click', async () => {
    const nextArchived = !char.is_archived;
    await characterStore.updateFields(char.id, {
      is_archived: nextArchived,
      ...(nextArchived ? { is_pinned: false } : {}),
    });
    renderCharacterList();
    renderGallery();
    showToast(nextArchived ? `Archived "${char.name}"` : `Restored "${char.name}"`);
  });

  document.getElementById('btn-cg-insp-delete')?.addEventListener('click', async () => {
    await deleteCharacterWithConfirm(char.id);
  });

  // Inline tags add/remove
  panel.querySelectorAll('[data-remove-tag]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const rem = btn.dataset.removeTag.toLowerCase();
      const nextTags = (char.tags || []).filter(t => t.toLowerCase() !== rem);
      await characterStore.updateFields(char.id, { tags: nextTags });
      renderGallery();
    });
  });

  const tagInput = document.getElementById('cg-insp-tag-input');
  tagInput?.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      const raw = tagInput.value.replace(/,/g, '').trim();
      if (!raw) return;
      const nextTags = [...(char.tags || []), raw];
      await characterStore.updateFields(char.id, { tags: nextTags });
      renderGallery();
      document.getElementById('cg-insp-tag-input')?.focus();
    }
  });

  // Tabs
  panel.querySelectorAll('.cg-insp-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      galleryState.inspectorTab = btn.dataset.inspTab || 'overview';
      panel.querySelectorAll('.cg-insp-tab').forEach(b => b.classList.toggle('active', b === btn));
      renderInspectorTabBody(char);
    });
  });

  renderInspectorTabBody(char);
}

function renderInspectorTabBody(char) {
  const body = document.getElementById('cg-insp-body');
  if (!body) return;

  const tab = galleryState.inspectorTab;

  if (tab === 'overview') {
    const sections = [
      { title: 'Description', text: char.description },
      { title: 'Personality', text: char.personality },
      { title: 'Scenario', text: char.scenario },
      { title: "Author's Notes", text: char.creator_notes },
      { title: 'System Prompt', text: char.system_prompt },
    ].filter(s => (s.text || '').trim().length > 0);

    if (sections.length === 0) {
      body.innerHTML = `<div class="cg-insp-card"><div class="cg-insp-card-text">No text fields filled yet. Click Edit to add character details.</div></div>`;
      return;
    }

    body.innerHTML = sections.map(s => `
      <div class="cg-insp-card">
        <div class="cg-insp-card-title">
          <span>${s.title}</span>
          <span>${estimateTokens(s.text)}t</span>
        </div>
        <div class="cg-insp-card-text cg-inspector-selectable">${escapeHtml(s.text)}</div>
      </div>
    `).join('');
    return;
  }

  if (tab === 'greetings') {
    const items = [];
    if ((char.first_message || '').trim()) {
      items.push({ index: 0, label: 'Primary Greeting', text: char.first_message });
    }
    const alts = Array.isArray(char.alternate_greetings) ? char.alternate_greetings : [];
    alts.forEach((g, idx) => {
      if ((g || '').trim()) {
        items.push({ index: idx + 1, label: `Alternate #${idx + 1}`, text: g });
      }
    });

    if (items.length === 0) {
      body.innerHTML = `<div class="cg-insp-card"><div class="cg-insp-card-text">No greetings configured for this character.</div></div>`;
      return;
    }

    body.innerHTML = items.map(item => `
      <div class="cg-greeting-card">
        <div class="cg-greeting-head">
          <span class="cg-greeting-label">${item.label}</span>
          <button type="button" class="cg-greeting-start-btn" data-start-greeting="${item.index}">Start chat</button>
        </div>
        <div class="cg-greeting-preview cg-inspector-selectable">${escapeHtml(item.text)}</div>
      </div>
    `).join('');

    body.querySelectorAll('[data-start-greeting]').forEach(btn => {
      btn.addEventListener('click', () => {
        const gIdx = parseInt(btn.dataset.startGreeting, 10) || 0;
        openCharacterChatFromGallery(char, 'NEW', { greetingIndex: gIdx });
      });
    });
    return;
  }

  if (tab === 'chats') {
    const sessions = chatStore.getSessions(char.id);
    if (!sessions || sessions.length === 0) {
      body.innerHTML = `
        <div class="cg-insp-card">
          <div class="cg-insp-card-text">No saved chat sessions yet. Click Start Chat to begin a conversation.</div>
        </div>
      `;
      // Trigger lazy load in case sessions haven't been loaded from disk yet
      chatStore.loadForCharacter(char.id).then(loaded => {
        if (loaded && loaded.length > 0 && galleryState.inspectedCharId === char.id && galleryState.inspectorTab === 'chats') {
          renderInspector();
        }
      }).catch(() => {});
      return;
    }

    body.innerHTML = sessions.map(s => {
      const msgCount = Array.isArray(s.messages) ? s.messages.length : 0;
      const firstUser = (s.messages || []).find(m => m.role === 'user');
      const title = s.custom_title || s.title || (firstUser?.content ? firstUser.content.substring(0, 48) : 'Chat Session');
      const timeText = s.updated_at ? formatTime(s.updated_at) : '';
      return `
        <div class="cg-chat-session-row" data-open-session="${s.id}">
          <div class="cg-chat-session-info">
            <div class="cg-chat-session-title">${escapeHtml(title)}</div>
            <div class="cg-chat-session-meta">${msgCount} message${msgCount === 1 ? '' : 's'}${timeText ? ` · ${escapeHtml(timeText)}` : ''}</div>
          </div>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;color:var(--text-tertiary);flex-shrink:0;">
            <polyline points="9 18 15 12 9 6"/>
          </svg>
        </div>
      `;
    }).join('');

    body.querySelectorAll('[data-open-session]').forEach(row => {
      row.addEventListener('click', () => {
        openCharacterChatFromGallery(char, row.dataset.openSession);
      });
    });
    return;
  }

  if (tab === 'tokens') {
    const { total, segments } = getCharacterTokenBreakdown(char);
    const barHtml = total > 0
      ? segments.filter(s => s.tokens > 0).map(s => {
          const pct = Math.max(2, (s.tokens / total) * 100);
          return `<div class="cg-token-seg" style="width:${pct.toFixed(1)}%;opacity:${s.opacity};" title="${s.label}: ${s.tokens} tokens"></div>`;
        }).join('')
      : '';

    body.innerHTML = `
      <div class="cg-token-total-box">
        <span style="font-size:12px;color:var(--text-secondary);">Estimated Permanent Card Size</span>
        <span class="cg-token-total-val">${total.toLocaleString()} tok</span>
      </div>
      <div class="cg-token-bar">${barHtml}</div>
      <div class="cg-insp-card">
        ${segments.map(s => `
          <div class="cg-token-row">
            <span class="cg-token-row-label">${s.label}</span>
            <span class="cg-token-row-val">${s.tokens.toLocaleString()} tok</span>
          </div>
        `).join('')}
      </div>
    `;
  }
}

// ─── Right-Click Context Menu ───────────────────────────────────────

let ctxDeleteConfirmTimer = null;

function resetCtxDeleteConfirm() {
  if (ctxDeleteConfirmTimer) {
    clearTimeout(ctxDeleteConfirmTimer);
    ctxDeleteConfirmTimer = null;
  }
  const btn = document.querySelector('#cg-context-menu [data-ctx="delete"]');
  if (btn) {
    btn.classList.remove('is-confirming');
    btn.dataset.confirming = '0';
  }
}

function closeGalleryContextMenu() {
  resetCtxDeleteConfirm();
  const menu = document.getElementById('cg-context-menu');
  if (menu) menu.classList.add('hidden');
}

function openGalleryContextMenu(charId, x, y) {
  const menu = document.getElementById('cg-context-menu');
  const char = characterStore.getById(charId);
  if (!menu || !char) return;

  menu.innerHTML = `
    <button type="button" class="cg-context-item" data-ctx="open">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
      <span>Open Chat</span>
    </button>
    <button type="button" class="cg-context-item" data-ctx="newchat">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
      <span>Start New Chat</span>
    </button>
    <div class="cg-context-divider"></div>
    <button type="button" class="cg-context-item" data-ctx="favorite">
      <svg viewBox="0 0 24 24" fill="${char.is_favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
      <span>${char.is_favorite ? 'Remove Favorite' : 'Favorite'}</span>
    </button>
    <button type="button" class="cg-context-item" data-ctx="pin">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
      <span>${char.is_pinned ? 'Unpin from Sidebar' : 'Pin to Sidebar'}</span>
    </button>
    <button type="button" class="cg-context-item" data-ctx="edit">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
      <span>Edit Character</span>
    </button>
    <button type="button" class="cg-context-item" data-ctx="duplicate">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
      <span>Duplicate</span>
    </button>
    <button type="button" class="cg-context-item" data-ctx="addtag">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
      <span>Add Tags...</span>
    </button>
    <div class="cg-context-divider"></div>
    <button type="button" class="cg-context-item" data-ctx="export_png">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
      <span>Export PNG Card</span>
    </button>
    <button type="button" class="cg-context-item" data-ctx="export_json">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      <span>Export JSON (V3)</span>
    </button>
    <button type="button" class="cg-context-item" data-ctx="archive">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>
      <span>${char.is_archived ? 'Restore' : 'Archive'}</span>
    </button>
    <button type="button" class="cg-context-item" data-ctx="select">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
      <span>Select</span>
    </button>
    <div class="cg-context-divider"></div>
    <button type="button" class="cg-context-item danger cg-ctx-delete-btn" data-ctx="delete" data-confirming="0">
      <svg class="cg-ctx-icon-trash" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
      <svg class="cg-ctx-icon-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
      <span class="cg-ctx-delete-labels">
        <span class="cg-ctx-label-default">Delete</span>
        <span class="cg-ctx-label-confirm">Confirm</span>
      </span>
      <span class="cg-ctx-confirm-bar" aria-hidden="true"></span>
    </button>
  `;

  resetCtxDeleteConfirm();
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 10);
  const top = Math.min(y, window.innerHeight - rect.height - 10);
  menu.style.left = `${Math.max(10, left)}px`;
  menu.style.top = `${Math.max(10, top)}px`;

  menu.querySelectorAll('[data-ctx]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const action = btn.dataset.ctx;

      // Two-step inline confirmation for Delete (keeps context menu open on first click)
      if (action === 'delete') {
        if (btn.dataset.confirming !== '1') {
          btn.dataset.confirming = '1';
          btn.classList.add('is-confirming');
          if (ctxDeleteConfirmTimer) clearTimeout(ctxDeleteConfirmTimer);
          ctxDeleteConfirmTimer = setTimeout(() => {
            resetCtxDeleteConfirm();
          }, 3500);
          return;
        }
        closeGalleryContextMenu();
        await deleteCharacterDirect(char.id);
        return;
      }

      closeGalleryContextMenu();

      if (action === 'open') {
        openCharacterChatFromGallery(char);
      } else if (action === 'newchat') {
        openCharacterChatFromGallery(char, 'NEW');
      } else if (action === 'favorite') {
        await characterStore.updateFields(char.id, { is_favorite: !char.is_favorite });
        renderCharacterList();
        renderGallery();
      } else if (action === 'pin') {
        await characterStore.updateFields(char.id, { is_pinned: !char.is_pinned });
        renderCharacterList();
        renderGallery();
      } else if (action === 'edit') {
        openCharacterEditor(char);
      } else if (action === 'duplicate') {
        const copy = await characterStore.duplicate(char.id);
        if (copy) {
          galleryState.inspectedCharId = copy.id;
          renderCharacterList();
          renderGallery();
          showToast(`Duplicated as "${copy.name}"`);
        }
      } else if (action === 'addtag') {
        const raw = await showPrompt('Add Tags', `Enter comma-separated tags for "${char.name}":`, '');
        if (raw && raw.trim()) {
          const toAdd = raw.split(',').map(t => t.trim()).filter(Boolean);
          await characterStore.updateFields(char.id, { tags: [...(char.tags || []), ...toAdd] });
          renderGallery();
        }
      } else if (action === 'export_png') {
        try {
          showToast(`Exporting "${char.name}" PNG...`, 'info');
          await exportCharacterCard(char, 'png');
          showToast('Exported PNG card!');
        } catch (err) {
          showToast(`Export failed: ${err.message}`, 'error');
        }
      } else if (action === 'export_json') {
        try {
          await exportCharacterCard(char, 'json');
          showToast('Exported JSON card!');
        } catch (err) {
          showToast(`Export failed: ${err.message}`, 'error');
        }
      } else if (action === 'archive') {
        const nextArchived = !char.is_archived;
        await characterStore.updateFields(char.id, {
          is_archived: nextArchived,
          ...(nextArchived ? { is_pinned: false } : {}),
        });
        renderCharacterList();
        renderGallery();
        showToast(nextArchived ? `Archived "${char.name}"` : `Restored "${char.name}"`);
      } else if (action === 'select') {
        galleryState.selectedIds.add(char.id);
        toggleMultiSelectMode(true);
      }
    });
  });
}

function insertTextAtCursor(textareaId, text) {
  const el = document.getElementById(textareaId);
  if (!el) return;
  const start = el.selectionStart || 0;
  const end = el.selectionEnd || 0;
  const val = el.value;
  el.value = val.substring(0, start) + text + val.substring(end);
  el.selectionStart = el.selectionEnd = start + text.length;
  el.focus();
}
