/* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
   LLM Chat â€” Main Entry Point
   â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */

import { settingsStore } from './services/settings-store.js';
import { characterStore } from './services/character-store.js';
import { chatStore } from './services/chat-store.js';
import { api } from './services/api.js';
import { memoryService } from './services/memory-service.js';
import { appState } from './state.js';
import { initChat, openAiCommentsSidebar, closeAiCommentsSidebar } from './components/chat.js';
import { initCharacterPanel } from './components/character-panel.js';
import { initSettingsPanel } from './components/settings-panel.js';
import { initStorageSettings } from './components/storage-panel.js';
import { initMemoryViewer } from './components/memory-viewer.js';
import { initNoveltyLedgerViewer } from './components/novelty-ledger-viewer.js';
import { initAdvancedSettings } from './components/advanced-settings.js';
import { cowriterStore } from './services/cowriter-store.js';
import { initBookPanel } from './components/cowriter-panel.js';
import { initBookView } from './components/cowriter-view.js';
import { uiManager } from './utils/ui-manager.js';
import { initGenAIPanel, openGenAIPanel, closeGenAIPanel } from './components/genai-panel.js';
import { initGroupChatPanel } from './components/group-chat-panel.js';
import { initGroupChatView } from './components/group-chat-view.js';
import { groupChatStore } from './services/group-chat-store.js';
import { initGameView } from './components/game-view.js';
import { gameStore } from './services/game-store.js';
import { initGenAIMemoriesMgr } from './components/genai-memories-mgr.js';
import { initSmartContextMgr } from './components/genai-smart-context-mgr.js';
import { initGenAISkillsMgr } from './components/genai-skills-mgr.js';
import { initGenAISkillCreator } from './components/genai-skill-creator.js';
import { initWebSearchSettingsMgr } from './components/genai-web-search-mgr.js';
import { initGenAIFetchedDataMgr } from './components/genai-fetched-data-mgr.js';
import { initLightbox } from './utils/lightbox.js';
import { initAlbumView } from './components/album-view.js';
import { localSyncService } from './services/local-sync-service.js';
import { genaiMemoryStore } from './services/genai-memory-store.js';
import { lorebookStore } from './services/lorebook-store.js';
import { startRelativeTimeUpdater, updateAllRelativeTimes, escapeHtml } from './utils/helpers.js';
import { animateLayoutTransition } from './utils/text-reflow-flip.js';
import { initSelectionToolbar } from './components/selection-toolbar.js';
import './components/lorebook-ui.js';

// â”€â”€â”€ Initialize App â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

async function init() {
  console.log('LLM Chat initializing...');

  // Listen for pushes from clients if we are acting as host
  if (window.__TAURI__ && window.__TAURI__.event) {
    window.__TAURI__.event.listen('host-data-updated', () => {
      if (localSyncService.isClientMode) {
        console.log('[Sync] Host data updated event ignored because we are in client mode.');
        return;
      }
      console.log('[Sync] Host data updated from client push. Firing local-sync-applied.');
      window.dispatchEvent(new CustomEvent('local-sync-applied'));
    });
  }

  window.addEventListener('local-sync-applied', async () => {
    console.log('[Sync] Local sync applied. Reloading settings, GenAI memories, lorebooks, and stores...');
    await settingsStore.load();
    await genaiMemoryStore.load();
    await lorebookStore.load(true);
    await gameStore.load().catch(() => {});
    await groupChatStore.loadGroups().catch(() => {});
    await cowriterStore.load().catch(() => {});
    applyGlobalSettingsStyles();
    if (window.updateUserNameDisplay) window.updateUserNameDisplay();
    if (window.refreshGenAIThinkingEffortUI) window.refreshGenAIThinkingEffortUI();
    if (window.syncLorebookIndicators) window.syncLorebookIndicators();
    if (window.renderChatLorebooksList) window.renderChatLorebooksList();
  });

  // Load settings first
  await settingsStore.load();
  await genaiMemoryStore.load();
  await lorebookStore.load();
  const settings = settingsStore.get();

  // Host updates notification banner (Client Mode)
  const hostSyncBanner = document.getElementById('host-sync-banner');
  const btnHostSyncNow = document.getElementById('btn-host-sync-banner-now');
  const btnHostSyncClose = document.getElementById('btn-host-sync-banner-close');
  let latestAvailableRevision = 0;
  let dismissedSyncRevision = 0;

  if (hostSyncBanner) {
    // Ensure hidden state takes priority over inline display:flex
    const hideHostSyncBanner = () => {
      hostSyncBanner.classList.add('hidden');
      hostSyncBanner.style.display = 'none';
    };
    const showHostSyncBanner = () => {
      hostSyncBanner.classList.remove('hidden');
      hostSyncBanner.style.display = 'flex';
    };
    hideHostSyncBanner();

    window.addEventListener('local-sync-host-updates-available', (e) => {
      const rev = Number(e?.detail?.revision || 0);
      if (rev && rev <= dismissedSyncRevision) return;
      latestAvailableRevision = rev;
      showHostSyncBanner();
    });

    window.addEventListener('local-sync-up-to-date', () => {
      dismissedSyncRevision = Math.max(dismissedSyncRevision, latestAvailableRevision);
      hideHostSyncBanner();
    });

    btnHostSyncClose?.addEventListener('click', () => {
      dismissedSyncRevision = latestAvailableRevision;
      hideHostSyncBanner();
    });

    btnHostSyncNow?.addEventListener('click', async () => {
      if (!btnHostSyncNow) return;
      btnHostSyncNow.disabled = true;
      const origText = btnHostSyncNow.textContent;
      btnHostSyncNow.textContent = 'Синхронизация…';
      const res = await localSyncService.syncFromHost();
      btnHostSyncNow.disabled = false;
      btnHostSyncNow.textContent = origText;
      if (res.ok) {
        hideHostSyncBanner();
        showToast('Синхронизация с хостом завершена');
      } else {
        showToast(`Ошибка синхронизации: ${res.error}`, 'error');
      }
    });
  }

  // Auto-connect and sync local network client if configured
  try {
    const persisted = localSyncService.loadPersisted();
    if (persisted.ip && persisted.key) {
      console.log('[Sync] Restoring client mode connection to host:', persisted.ip);
      localSyncService.connectToHost(persisted.ip, persisted.port, persisted.key).then(async (res) => {
        if (res.ok) {
          console.log('[Sync] Auto-connected to host. Performing startup sync...');
          const syncRes = await localSyncService.syncFromHost();
          if (syncRes.ok) {
            console.log('[Sync] Startup sync complete.');
          } else {
            console.warn('[Sync] Startup sync failed:', syncRes.error);
          }
        } else {
          console.warn('[Sync] Auto-connection failed:', res.error);
        }
      });
    }
  } catch (err) {
    console.warn('[Sync] Auto-connection error:', err);
  }

  // Apply font size
  document.documentElement.style.setProperty('--text-base', `${settings.font_size / 16}rem`);

  // Update user name display
  const userNameDisplay = document.getElementById('user-name-display');
  const userMorphContainer = document.getElementById('user-name-morph-container');
  const userNameMeasureCanvas = document.createElement('canvas');
  const measureUserNameWidth = (el, text) => {
    if (!text) return 30;
    try {
      const ctx = userNameMeasureCanvas.getContext('2d');
      if (ctx && el) {
        const cs = window.getComputedStyle(el);
        ctx.font = cs.font || `${cs.fontWeight || '500'} ${cs.fontSize || '13.6px'} ${cs.fontFamily || 'Inter, sans-serif'}`;
        return Math.ceil(ctx.measureText(text).width);
      }
    } catch {
      // Fallback to DOM measurement below
    }
    return el?.scrollWidth || 30;
  };
  const updateUserNameDisplay = () => {
    const settings = settingsStore.get();
    const personaId = appState.currentChat?.persona_id || 'default';
    const personas = settings.personas || [];
    const activePersona = personas.find(p => p.id === personaId);
    const isCustomPersona = activePersona && activePersona.id !== 'default';

    const name = isCustomPersona
      ? activePersona.name
      : (appState.currentChat?.user_name || settings.user_name || 'User');

    if (userNameDisplay) {
      userNameDisplay.textContent = name;
    }
    if (userMorphContainer) {
      requestAnimationFrame(() => {
        const textWidth = measureUserNameWidth(userNameDisplay, name);
        // 56px = 16px*2 padding + 16px icon + 8px gap, + 4px rounding buffer
        // Cap at 220px (160px text area, matching #user-name-display max-width)
        const triggerWidth = Math.max(96, Math.min(220, textWidth + 60));
        userMorphContainer.style.setProperty('--morph-collapsed-width', `${triggerWidth}px`);
      });
    }
  };
  updateUserNameDisplay();
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => updateUserNameDisplay());
  }
  
  // Expose to window so other files can trigger it
  window.updateUserNameDisplay = updateUserNameDisplay;

  // User persona morphing container logic
  const btnSetName = document.getElementById('btn-set-user-name');
  const btnCloseUserMorph = document.getElementById('btn-close-user-morph');
  const userNameInput = document.getElementById('user-name-edit-input');
  const userNameChatOnly = document.getElementById('user-name-chat-only');
  const btnConfirmName = document.getElementById('btn-confirm-name');
  const btnPersonas = document.getElementById('btn-personas');
  const userMorphPersonaDropdownWrap = document.getElementById('user-morph-persona-dropdown-wrap');
  const btnUserMorphPersonaTrigger = document.getElementById('btn-user-morph-persona-trigger');
  const userMorphPersonaSelectedName = document.getElementById('user-morph-persona-selected-name');
  const userMorphPersonaMenu = document.getElementById('user-morph-persona-menu');
  const userMorphPersonaList = document.getElementById('user-morph-persona-list');
  const lockedNotice = document.getElementById('user-name-locked-notice');

  function closeUserMorphPersonaMenu() {
    userMorphPersonaMenu?.classList.add('hidden');
    btnUserMorphPersonaTrigger?.classList.remove('open');
  }

  function renderUserMorphPersonaDropdown(activePersonaId) {
    if (!userMorphPersonaList || !userMorphPersonaSelectedName) return;
    const settings = settingsStore.get();
    const personas = settings.personas || [{ id: 'default', name: 'Name only', description: '' }];
    const chosenPersona = personas.find(p => p.id === activePersonaId) || personas[0];

    userMorphPersonaSelectedName.textContent = chosenPersona?.name || 'Name only';
    userMorphPersonaList.innerHTML = '';

    personas.forEach(p => {
      const isSelected = p.id === activePersonaId;
      const isDefault = p.id === 'default';
      const itemBtn = document.createElement('button');
      itemBtn.type = 'button';
      itemBtn.className = `user-morph-persona-option ${isSelected ? 'active' : ''}`;
      itemBtn.dataset.id = p.id;
      itemBtn.innerHTML = `
        <div class="user-morph-persona-option-left">
          <span class="user-morph-persona-option-title">${escapeHtml(p.name)}</span>
          ${isDefault ? '<span class="user-morph-persona-option-badge">Default</span>' : ''}
        </div>
        ${isSelected ? `
          <svg class="user-morph-persona-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
        ` : ''}
      `;

      itemBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        closeUserMorphPersonaMenu();
        await onSelectUserMorphPersona(p.id);
      });

      userMorphPersonaList.appendChild(itemBtn);
    });
  }

  async function onSelectUserMorphPersona(selectedId) {
    const isChatOnly = userNameChatOnly ? userNameChatOnly.checked : false;
    const settings = settingsStore.get();
    const personas = settings.personas || [];
    const chosenPersona = personas.find(p => p.id === selectedId);
    const inputWrap = document.getElementById('user-morph-input-wrap');

    if (selectedId === 'default' || !chosenPersona) {
      // Switched to Name only
      if (isChatOnly && appState.currentChat) {
        appState.currentChat.persona_id = 'default';
        await chatStore.saveCurrentSession();
      } else {
        await settingsStore.save({ active_persona_id: 'default' });
        if (appState.currentChat) {
          appState.currentChat.persona_id = 'default';
          await chatStore.saveCurrentSession();
        }
      }
      if (inputWrap) inputWrap.classList.remove('hidden');
      if (btnConfirmName) btnConfirmName.classList.remove('hidden');
      if (lockedNotice) lockedNotice.classList.add('hidden');
      userMorphContainer?.classList.remove('is-preset');
      userNameInput.value = appState.currentChat?.user_name || settings.user_name || 'User';
      userNameInput.disabled = false;
      renderUserMorphPersonaDropdown('default');
      userNameInput.focus();
    } else {
      // Switched to custom persona
      if (isChatOnly && appState.currentChat) {
        appState.currentChat.persona_id = chosenPersona.id;
        await chatStore.saveCurrentSession();
      } else {
        await settingsStore.save({ active_persona_id: chosenPersona.id });
        if (appState.currentChat) {
          appState.currentChat.persona_id = chosenPersona.id;
          await chatStore.saveCurrentSession();
        }
      }
      // Hide input and Save button completely for presets
      if (inputWrap) inputWrap.classList.add('hidden');
      if (btnConfirmName) btnConfirmName.classList.add('hidden');
      if (lockedNotice) lockedNotice.classList.add('hidden');
      userMorphContainer?.classList.add('is-preset');
      renderUserMorphPersonaDropdown(chosenPersona.id);
    }
    updateUserNameDisplay();
    if (window.updateContextIndicator) window.updateContextIndicator(true);
    if (appState.currentCharacter && window.updateCharMorphCard) {
      window.updateCharMorphCard(appState.currentCharacter);
    }
  }

  if (btnUserMorphPersonaTrigger) {
    btnUserMorphPersonaTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = userMorphPersonaMenu?.classList.contains('hidden');
      if (isHidden) {
        userMorphPersonaMenu?.classList.remove('hidden');
        btnUserMorphPersonaTrigger?.classList.add('open');
      } else {
        closeUserMorphPersonaMenu();
      }
    });
  }

  // Click outside to close dropdown menu
  document.addEventListener('click', (e) => {
    if (userMorphPersonaDropdownWrap && !userMorphPersonaDropdownWrap.contains(e.target)) {
      closeUserMorphPersonaMenu();
    }
  });

  function openUserMorph() {
    closeUserMorphPersonaMenu();
    const settings = settingsStore.get();
    const personaId = appState.currentChat?.persona_id || 'default';
    const personas = settings.personas || [];
    const activePersona = personas.find(p => p.id === personaId);
    const isCustomPersona = activePersona && activePersona.id !== 'default';

    renderUserMorphPersonaDropdown(personaId);

    const inputWrap = document.getElementById('user-morph-input-wrap');

    if (isCustomPersona) {
      if (inputWrap) inputWrap.classList.add('hidden');
      if (btnConfirmName) btnConfirmName.classList.add('hidden');
      if (lockedNotice) lockedNotice.classList.add('hidden');
      userMorphContainer?.classList.add('is-preset');
    } else {
      if (inputWrap) inputWrap.classList.remove('hidden');
      if (btnConfirmName) btnConfirmName.classList.remove('hidden');
      if (lockedNotice) lockedNotice.classList.add('hidden');
      userMorphContainer?.classList.remove('is-preset');
      if (userNameInput) {
        const chatOverride = appState.currentChat?.user_name;
        userNameInput.value = chatOverride || settings.user_name || 'User';
        userNameInput.disabled = false;
      }
    }

    if (userNameChatOnly) {
      userNameChatOnly.checked = !!appState.currentChat?.user_name || (!!appState.currentChat?.persona_id && appState.currentChat?.persona_id !== 'default');
    }

    userMorphContainer?.classList.add('open');
    if (!isCustomPersona) {
      setTimeout(() => userNameInput?.focus(), 150);
    }
  }

  function closeUserMorph() {
    closeUserMorphPersonaMenu();
    userMorphContainer?.classList.remove('open');
  }

  if (btnSetName) {
    btnSetName.addEventListener('click', (e) => {
      e.stopPropagation();
      if (userMorphContainer?.classList.contains('open')) {
        closeUserMorph();
      } else {
        openUserMorph();
      }
    });
  }

  if (btnCloseUserMorph) {
    btnCloseUserMorph.addEventListener('click', (e) => {
      e.stopPropagation();
      closeUserMorph();
    });
  }

  // Prevent clicks inside morph container from bubbling up
  userMorphContainer?.addEventListener('click', (e) => {
    e.stopPropagation();
  });

  // Close morph container on outside click
  document.addEventListener('click', (e) => {
    if (userMorphContainer?.classList.contains('open')) {
      closeUserMorph();
    }
  });

  if (btnConfirmName) {
    btnConfirmName.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (userNameInput.disabled) return;
      const newName = userNameInput.value.trim();
      if (newName !== '') {
        const isChatOnly = userNameChatOnly.checked;
        if (isChatOnly && appState.currentChat) {
          appState.currentChat.user_name = newName;
          appState.currentChat.persona_id = 'default';
          await chatStore.saveCurrentSession();
        } else {
          await settingsStore.save({ user_name: newName, active_persona_id: 'default' });
          if (appState.currentChat) {
            delete appState.currentChat.user_name;
            appState.currentChat.persona_id = 'default';
            await chatStore.saveCurrentSession();
          }
        }
        updateUserNameDisplay();
        closeUserMorph();
        showToast(`Name updated to ${newName}`);
        if (window.updateContextIndicator) window.updateContextIndicator(true);
        if (appState.currentCharacter && window.updateCharMorphCard) {
          window.updateCharMorphCard(appState.currentCharacter);
        }
      }
    });
  }

  // Handle Enter key in name input
  userNameInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      btnConfirmName?.click();
    }
  });

  // â”€â”€â”€ Left Sidebar Collapse / Expand Logic â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
  const savedSidebarCollapsed = localStorage.getItem('sidebar_collapsed') === 'true';
  if (savedSidebarCollapsed) {
    document.body.classList.add('sidebar-collapsed');
    if (btnToggleSidebar) btnToggleSidebar.title = 'Expand sidebar';
  }

  function toggleLeftSidebar() {
    let isCollapsed = false;
    animateLayoutTransition(() => {
      isCollapsed = document.body.classList.toggle('sidebar-collapsed');
    }, { targets: 'main' });
    if (btnToggleSidebar) {
      btnToggleSidebar.title = isCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
    }
    localStorage.setItem('sidebar_collapsed', isCollapsed ? 'true' : 'false');
  }

  if (btnToggleSidebar) {
    btnToggleSidebar.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleLeftSidebar();
    });
  }
  window.toggleLeftSidebar = toggleLeftSidebar;

  // Personas modal logic
  const personaModal = document.getElementById('persona-modal');
  const btnClosePersonaModal = document.querySelector('.btn-close-persona-modal');
  const btnCancelPersona = document.getElementById('btn-cancel-persona');
  const btnApplyPersona = document.getElementById('btn-apply-persona');
  const personaList = document.getElementById('persona-list');
  const btnAddPersona = document.getElementById('btn-add-persona');
  const personaEditForm = document.getElementById('persona-edit-form');
  const personaName = document.getElementById('persona-name');
  const personaNameHint = document.getElementById('persona-name-hint');
  const personaDesc = document.getElementById('persona-description');
  const personaDescHint = document.getElementById('persona-desc-hint');
  const btnDeletePersona = document.getElementById('btn-delete-persona');
  const btnCopyPersona = document.getElementById('btn-copy-persona');
  const personaChatOnly = document.getElementById('persona-chat-only');
  let editingPersonaId = null;

  const renderPersonasList = () => {
    const settings = settingsStore.get();
    const personas = settings.personas || [{ id: 'default', name: 'Name only', description: '' }];
    personaList.innerHTML = '';
    
    const chatOverrideId = appState.currentChat?.persona_id;
    const activeId = chatOverrideId || settings.active_persona_id || 'default';

    personas.forEach(p => {
      const el = document.createElement('div');
      el.className = 'persona-item ' + (p.id === activeId ? 'active' : '');
      el.style.padding = '10px 12px';
      el.style.cursor = 'pointer';
      el.style.flex = 'none'; // Prevent vertical stretching
      el.dataset.personaId = p.id;

      if (p.id === 'default') {
        el.innerHTML = `<span>${escapeHtml(p.name || 'Name only')}</span><span style="margin-left:auto;font-size:10px;opacity:0.6;border:1px solid var(--border-light);padding:1px 5px;border-radius:3px;">Default</span>`;
      } else {
        el.textContent = p.name;
      }

      el.onclick = () => selectPersona(p);
      personaList.appendChild(el);
    });
  };

  const selectPersona = (p) => {
    editingPersonaId = p.id;
    personaEditForm.classList.remove('hidden');

    if (p.id === 'default') {
      personaName.value = p.name || 'Name only';
      personaName.disabled = true;
      personaDesc.value = '';
      personaDesc.disabled = true;
      if (personaNameHint) {
        personaNameHint.textContent = 'Name is set directly in the chat header input.';
      }
      if (personaDescHint) {
        personaDescHint.textContent = 'Description is locked for "Name only" mode.';
      }
      btnDeletePersona.style.visibility = 'hidden';
      btnCopyPersona.style.visibility = 'hidden';
    } else {
      personaName.value = p.name || '';
      personaName.disabled = false;
      personaDesc.value = p.description || '';
      personaDesc.disabled = false;
      if (personaNameHint) {
        personaNameHint.textContent = 'Locks your chat name to this persona.';
      }
      if (personaDescHint) {
        personaDescHint.textContent = 'Custom persona traits & background injected into context.';
      }
      btnDeletePersona.style.visibility = 'visible';
      btnCopyPersona.style.visibility = 'visible';
    }
    
    // Update active class in list
    Array.from(personaList.children).forEach(el => {
      if (el.dataset?.personaId === p.id) el.classList.add('active');
      else el.classList.remove('active');
    });
  };

  if (btnPersonas) {
    btnPersonas.addEventListener('click', () => {
      closeUserMorph();
      openWindow(personaModal);
      const chatOverride = appState.currentChat?.persona_id;
      personaChatOnly.checked = !!chatOverride;
      renderPersonasList();
      
      // Auto-select active persona
      const settings = settingsStore.get();
      const activeId = chatOverride || settings.active_persona_id || 'default';
      const personas = settings.personas || [];
      const activeP = personas.find(p => p.id === activeId) || personas[0];
      if (activeP) selectPersona(activeP);
    });
  }

  [btnClosePersonaModal, btnCancelPersona].forEach(btn => {
    if (btn) btn.addEventListener('click', () => closeWindow(personaModal));
  });

  if (btnAddPersona) {
    btnAddPersona.addEventListener('click', () => {
      editingPersonaId = 'new';
      personaName.value = 'New Persona';
      personaName.disabled = false;
      personaDesc.value = '';
      personaDesc.disabled = false;
      if (personaNameHint) {
        personaNameHint.textContent = 'Locks your chat name to this persona.';
      }
      if (personaDescHint) {
        personaDescHint.textContent = 'Custom persona traits & background injected into context.';
      }
      personaEditForm.classList.remove('hidden');
      btnDeletePersona.style.visibility = 'hidden';
      btnCopyPersona.style.visibility = 'hidden';
      personaName.focus();
      personaName.select();
    });
  }

  if (btnCopyPersona) {
    btnCopyPersona.addEventListener('click', async () => {
      if (!editingPersonaId || editingPersonaId === 'new') return;
      const settings = settingsStore.get();
      let personas = settings.personas || [];
      const p = personas.find(x => x.id === editingPersonaId);
      if (p) {
        const newId = 'p_' + Date.now();
        const newP = { id: newId, name: p.name + ' (Copy)', description: p.description || '' };
        personas.push(newP);
        await settingsStore.save({ personas });
        renderPersonasList();
        selectPersona(newP);
        showToast('Persona duplicated');
      }
    });
  }

  if (btnDeletePersona) {
    btnDeletePersona.addEventListener('click', async () => {
      if (!editingPersonaId || editingPersonaId === 'default' || editingPersonaId === 'new') return;
      const settings = settingsStore.get();
      settings.personas = (settings.personas || []).filter(p => p.id !== editingPersonaId);
      if (settings.active_persona_id === editingPersonaId) {
        settings.active_persona_id = 'default';
      }
      await settingsStore.save({ personas: settings.personas, active_persona_id: settings.active_persona_id });
      
      if (appState.currentChat && appState.currentChat.persona_id === editingPersonaId) {
        appState.currentChat.persona_id = 'default';
        await chatStore.saveCurrentSession();
      }
      
      updateUserNameDisplay();
      if (window.updateContextIndicator) window.updateContextIndicator();
      renderPersonasList();
      const defaultP = (settings.personas || []).find(p => p.id === 'default') || { id: 'default', name: 'Name only', description: '' };
      selectPersona(defaultP);
      showToast('Persona deleted');
    });
  }

  // Auto-save persona when typing
  const autoSavePersona = async () => {
    if (!editingPersonaId || editingPersonaId === 'default') return;
    const settings = settingsStore.get();
    let personas = settings.personas || [];
    
    if (editingPersonaId === 'new') {
      const newId = 'p_' + Date.now();
      const newP = { id: newId, name: personaName.value.trim() || 'New Persona', description: personaDesc.value };
      personas.push(newP);
      editingPersonaId = newId;
    } else {
      const p = personas.find(x => x.id === editingPersonaId);
      if (p) {
        p.name = personaName.value;
        p.description = personaDesc.value;
      }
    }
    await settingsStore.save({ personas });
    renderPersonasList();
    updateUserNameDisplay();
    if (window.updateContextIndicator) window.updateContextIndicator();
  };

  personaName.addEventListener('input', autoSavePersona);
  personaDesc.addEventListener('input', autoSavePersona);

  if (btnApplyPersona) {
    btnApplyPersona.addEventListener('click', async () => {
      if (!editingPersonaId || editingPersonaId === 'new') {
        showToast('Select a persona first');
        return;
      }
      
      const settings = settingsStore.get();
      const chosenPersona = (settings.personas || []).find(p => p.id === editingPersonaId);
      const isChatOnly = personaChatOnly.checked;
      
      if (isChatOnly && appState.currentChat) {
        appState.currentChat.persona_id = editingPersonaId;
        await chatStore.saveCurrentSession();
      } else {
        await settingsStore.save({ active_persona_id: editingPersonaId });
        if (appState.currentChat) {
          appState.currentChat.persona_id = editingPersonaId;
          await chatStore.saveCurrentSession();
        }
      }
      updateUserNameDisplay();
      if (window.updateContextIndicator) window.updateContextIndicator();
      showToast(`Persona applied: ${chosenPersona?.name || 'Name only'}`);
      closeWindow(personaModal);
    });
  }


  // Load characters and books
  const characters = await characterStore.load();
  await cowriterStore.load();
  await groupChatStore.loadGroups();


  // Initialize all components
  initCharacterPanel();
  initChat();
  initSettingsPanel();
  initStorageSettings();
  initMemoryViewer();
  initNoveltyLedgerViewer();
  initAdvancedSettings();
  initBookPanel();
  initBookView();
  initGenAIPanel();
  initSelectionToolbar();
  initGenAIMemoriesMgr();
  initSmartContextMgr();
  initGenAISkillsMgr();
  initGenAISkillCreator();
  initWebSearchSettingsMgr();
  initGenAIFetchedDataMgr();
  initGroupChatPanel();
  initGroupChatView();
  initGameView();
  initAlbumView();
  initLightbox();
  applyGlobalSettingsStyles();
  startRelativeTimeUpdater();

  // GenAI button
  const btnGenAI = document.getElementById('btn-genai');
  if (btnGenAI) {
    // Initial UI state setup
    updateGenAIToggleUI();

    btnGenAI.addEventListener('click', async () => {
      const settings = settingsStore.get();
      const newMode = !settings.genai_mode_enabled;
      
      await settingsStore.save({ ...settings, genai_mode_enabled: newMode });
      updateGenAIToggleUI();

      // If any right sidebar is currently open, switch it!
      const isGenAIOpen = document.body.classList.contains('genai-sidebar-open');
      const isCommentsOpen = document.body.classList.contains('ai-sidebar-open');
      
      if (isGenAIOpen || isCommentsOpen) {
        if (newMode) {
          // Switch to GenAI
          closeAiCommentsSidebar();
          openGenAIPanel();
        } else {
          // Switch to Comment History
          closeGenAIPanel();
          openAiCommentsSidebar();
        }
      }
    });
  }

  // Initialize Window Controls (for Tauri frameless)
  initWindowControls();

  // Check API connection
  checkConnection();

  console.log('LLM Chat ready!');
}

// â”€â”€â”€ Tauri Window Controls â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

async function initWindowControls() {
  // Logic removed: using native window decorations instead of custom frameless controls
}

// â”€â”€â”€ Check Connection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export async function checkConnection() {
  const statusEl = document.querySelector('.connection-status');
  const textEl = document.getElementById('connection-text');

  try {
    const connected = await api.checkConnection();
    if (connected) {
      statusEl.classList.add('connected');
      textEl.textContent = 'Connected';
    } else {
      statusEl.classList.remove('connected');
      textEl.textContent = 'Disconnected';
    }
  } catch {
    statusEl.classList.remove('connected');
    textEl.textContent = 'Disconnected';
  }
}

export function updateGenAIToggleUI() {
  const settings = settingsStore.get();
  const isActive = settings.genai_mode_enabled;
  const dot = document.getElementById('genai-status-dot');
  const text = document.getElementById('genai-status-text');
  
  if (dot && text) {
    if (isActive) {
      dot.classList.add('active');
      dot.classList.remove('inactive');
      dot.style.background = ''; // Clear inline styles
      text.textContent = 'Active';
      text.style.color = 'var(--success)';
    } else {
      dot.classList.add('inactive');
      dot.classList.remove('active');
      dot.style.background = ''; // Clear inline styles
      text.textContent = 'Inactive';
      text.style.color = 'var(--danger, #ef4444)';
    }
  }
}

// â”€â”€â”€ Global Styles Application â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export function applyGlobalSettingsStyles() {
  const settings = settingsStore.get();
  document.body.classList.toggle('settings-italic-asterisks', !!settings.italic_asterisks);
  document.body.classList.toggle('ai-comments-enabled', !!settings.ai_comments_enabled);
  document.body.classList.toggle('advanced-animations-blur-enabled', !!settings.advanced_animations_blur);
}

// â”€â”€â”€ Toast Notification â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export function showToast(message, type = 'success') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(-50%) translateY(10px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 2500);
}

// â”€â”€â”€ Custom Dialogs â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * Custom alternative to window.confirm
 */
export function showConfirm(title, message) {
  return new Promise((resolve) => {
    const modal = document.getElementById('generic-dialog');
    const titleEl = document.getElementById('dialog-title');
    const messageEl = document.getElementById('dialog-message');
    const inputContainer = document.getElementById('dialog-input-container');
    const btnCancel = document.getElementById('btn-dialog-cancel');
    const btnConfirm = document.getElementById('btn-dialog-confirm');

    titleEl.textContent = title;
    messageEl.textContent = message;
    inputContainer.classList.add('hidden');
    btnCancel.classList.remove('hidden');

    const handleConfirm = () => {
      cleanup();
      resolve(true);
    };
    const handleCancel = () => {
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      closeModal(modal);
      btnConfirm.removeEventListener('click', handleConfirm);
      btnCancel.removeEventListener('click', handleCancel);
    };

    btnConfirm.addEventListener('click', handleConfirm);
    btnCancel.addEventListener('click', handleCancel);
    openWindow(modal);
  });
}

/**
 * Global function to open any window/modal/panel
 */
export function openWindow(idOrElement) {
  uiManager.open(idOrElement);
}

/**
 * Global function to close any window/modal/panel
 */
export function closeWindow(idOrElement) {
  uiManager.close(idOrElement);
}

/**
 * Custom alternative to window.confirm with arbitrary buttons
 */
export function showCustomConfirm(title, message, buttons = ['Cancel', 'Confirm']) {
  return new Promise((resolve) => {
    const modal = document.getElementById('generic-dialog');
    const titleEl = document.getElementById('dialog-title');
    const messageEl = document.getElementById('dialog-message');
    const inputContainer = document.getElementById('dialog-input-container');
    const footer = modal.querySelector('.modal-footer');

    titleEl.textContent = title;
    messageEl.textContent = message;
    inputContainer.classList.add('hidden');
    
    // Hide ALL current footer content to start fresh and avoid button duplication
    Array.from(footer.children).forEach(child => child.classList.add('hidden'));

    const tempContainer = document.createElement('div');
    tempContainer.className = 'custom-confirm-buttons';
    tempContainer.style.display = 'flex';
    tempContainer.style.gap = '1rem';
    tempContainer.style.marginLeft = 'auto';

    const cleanup = () => {
      closeModal(modal);
      tempContainer.remove();
      // Restore default buttons for next use (showConfirm/showPrompt)
      const btnCancel = document.getElementById('btn-dialog-cancel');
      const btnConfirm = document.getElementById('btn-dialog-confirm');
      if (btnCancel) btnCancel.classList.remove('hidden');
      if (btnConfirm) btnConfirm.classList.remove('hidden');
    };

    buttons.forEach((btnText, i) => {
      const btn = document.createElement('button');
      btn.className = i === buttons.length - 1 ? 'btn-primary' : 'btn-secondary';
      btn.textContent = btnText;
      btn.addEventListener('click', () => {
        cleanup();
        resolve(btnText);
      });
      tempContainer.appendChild(btn);
    });

    footer.appendChild(tempContainer);
    openWindow(modal);
  });
}


/**
 * Smoothly closes a modal with animation (legacy wrapper for closeWindow)
 */
export function closeModal(modalIdOrElement) {
  closeWindow(modalIdOrElement);
}

/**
 * Custom alternative to window.prompt
 */
export function showPrompt(title, message, defaultValue = '') {
  return new Promise((resolve) => {
    const modal = document.getElementById('generic-dialog');
    const titleEl = document.getElementById('dialog-title');
    const messageEl = document.getElementById('dialog-message');
    const inputContainer = document.getElementById('dialog-input-container');
    const inputEl = document.getElementById('dialog-input');
    const btnCancel = document.getElementById('btn-dialog-cancel');
    const btnConfirm = document.getElementById('btn-dialog-confirm');

    titleEl.textContent = title;
    messageEl.textContent = message;
    inputContainer.classList.remove('hidden');
    inputEl.value = defaultValue;
    btnCancel.classList.remove('hidden');

    const handleConfirm = () => {
      const val = inputEl.value;
      cleanup();
      resolve(val);
    };
    const handleCancel = () => {
      cleanup();
      resolve(null);
    };
    const cleanup = () => {
      closeModal(modal);
      btnConfirm.removeEventListener('click', handleConfirm);
      btnCancel.removeEventListener('click', handleCancel);
    };

    btnConfirm.addEventListener('click', handleConfirm);
    btnCancel.addEventListener('click', handleCancel);
    openWindow(modal);
    setTimeout(() => inputEl.focus(), 100);
  });
}

// â”€â”€â”€ Start App â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// Expose helpers globally to prevent circular dependencies in components
window.showToast = showToast;
window.showConfirm = showConfirm;
window.showPrompt = showPrompt;
window.updateAllRelativeTimes = updateAllRelativeTimes;

// Close modals when clicking on their backdrop
document.addEventListener('click', (e) => {
  if (e.target.classList.contains('modal-backdrop')) {
    const modal = e.target.closest('.modal');
    if (modal) {
      closeWindow(modal);
    }
  }
});

// Disable default browser context menu globally
document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

document.addEventListener('DOMContentLoaded', init);

// Global custom tooltip logic (supports optional idle delay via data-tooltip-delay="ms")
const globalTooltip = document.getElementById('global-custom-tooltip');
if (globalTooltip) {
  let tooltipRafId = null;
  let tooltipDelayTimer = null;

  const hideGlobalTooltip = () => {
    if (tooltipRafId) {
      cancelAnimationFrame(tooltipRafId);
      tooltipRafId = null;
    }
    if (tooltipDelayTimer) {
      clearTimeout(tooltipDelayTimer);
      tooltipDelayTimer = null;
    }
    globalTooltip.classList.add('hidden');
  };

  const positionAndShowTooltip = (text, clientX, clientY) => {
    if (tooltipRafId) cancelAnimationFrame(tooltipRafId);
    tooltipRafId = requestAnimationFrame(() => {
      tooltipRafId = null;
      globalTooltip.textContent = text;
      globalTooltip.classList.remove('hidden');

      const tooltipRect = globalTooltip.getBoundingClientRect();
      let left = clientX + 12;
      let top = clientY + 12;

      if (left + tooltipRect.width > window.innerWidth - 10) {
        left = window.innerWidth - tooltipRect.width - 10;
      }
      if (top + tooltipRect.height > window.innerHeight - 10) {
        top = clientY - tooltipRect.height - 10;
      }

      globalTooltip.style.left = left + 'px';
      globalTooltip.style.top = top + 'px';
    });
  };

  document.addEventListener('mousemove', (e) => {
    const target = e.target.closest('[data-custom-tooltip]');
    if (target) {
      const text = target.getAttribute('data-custom-tooltip');
      if (text) {
        const delayMs = parseInt(target.getAttribute('data-tooltip-delay') || '0', 10) || 0;
        const clientX = e.clientX;
        const clientY = e.clientY;

        if (delayMs > 0) {
          // Delayed idle tooltip: hide on any movement and wait for full idle duration
          hideGlobalTooltip();
          tooltipDelayTimer = setTimeout(() => {
            tooltipDelayTimer = null;
            if (!target.isConnected || !target.matches(':hover')) return;
            const liveText = target.getAttribute('data-custom-tooltip');
            if (liveText) {
              positionAndShowTooltip(liveText, clientX, clientY);
            }
          }, delayMs);
          return;
        }

        if (tooltipDelayTimer) {
          clearTimeout(tooltipDelayTimer);
          tooltipDelayTimer = null;
        }
        positionAndShowTooltip(text, clientX, clientY);
        return;
      }
    }
    hideGlobalTooltip();
  });

  document.addEventListener('pointerdown', hideGlobalTooltip, true);
  document.addEventListener('keydown', hideGlobalTooltip, true);
  document.addEventListener('wheel', hideGlobalTooltip, { passive: true, capture: true });
  window.addEventListener('blur', hideGlobalTooltip);
}
