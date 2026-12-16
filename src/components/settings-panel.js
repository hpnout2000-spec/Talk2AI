/* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
   Settings Panel â€” Configuration UI
   â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */

import { settingsStore } from '../services/settings-store.js';
import { showToast, checkConnection, applyGlobalSettingsStyles, openWindow, closeWindow } from '../main.js';
import { api } from '../services/api.js';
import { checkComfyUIConnection } from '../services/comfyui-service.js';
import { localSyncService } from '../services/local-sync-service.js';
import { translationService } from '../services/translation-service.js';
import { escapeHtml } from '../utils/helpers.js';

let currentSettings = {};
let editingGamePresetId = null;
let editingLoras = [];

// Multi-level Settings Float & Morph controller API
let morphApi = null;
const viewHooks = new Map();

export function registerSettingsViewHook(viewId, hook) {
  if (!viewId || !hook) return;
  const existing = viewHooks.get(viewId) || [];
  existing.push(hook);
  viewHooks.set(viewId, existing);
}

export function openSettingsView(viewId, options = {}) {
  if (morphApi) {
    morphApi.openView(viewId, options);
  }
}

export function pushSettingsView(viewId) {
  if (morphApi) {
    morphApi.pushView(viewId);
  }
}

export function popSettingsView() {
  if (morphApi) {
    morphApi.popView();
  }
}

export function getCurrentSettingsView() {
  return morphApi ? morphApi.getCurrentView() : 'root';
}

export function resetSettingsMorphToRoot() {
  if (morphApi) {
    morphApi.resetToRoot();
  }
}

export function initSettingsPanel() {
  const panel = document.getElementById('settings-panel');
  const btnOpen = document.getElementById('btn-settings');
  const btnClose = document.getElementById('btn-close-settings');
  const btnTestConnection = document.getElementById('btn-test-connection');

  // External modals (Advanced Settings & Game Mode stay as separate windows;
  // all other categories morph directly inside #settings-panel)
  const externalCategories = [
    { id: 'card-advanced', modalId: 'advanced-settings-modal' },
    { id: 'card-game', modalId: 'modal-settings-game' }
  ];

  const btnTranslationInstall = document.getElementById('btn-translation-model-install');
  const labelTranslationStatus = document.getElementById('label-translation-model-status');
  const btnTranslationManual = document.getElementById('btn-translation-model-manual');

  async function updateTranslationModelUI(allowAutoLoad = true) {
    if (!btnTranslationInstall || !labelTranslationStatus) return;

    let isInstalled = translationService.isModelInstalledSync('en-ru');
    if (!isInstalled) {
      isInstalled = await translationService.checkInstalled('en-ru');
    }
    const isLoaded = translationService.isModelLoaded('en-ru');
    const isInitializing = translationService.isModelInitializing();

    if (isLoaded) {
      labelTranslationStatus.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5" style="width: 12px; height: 12px; display: inline-block; vertical-align: middle; margin-right: 2px;">
          <polyline points="20 6 9 17 4 12"/>
        </svg>
        Ready
      `;
      btnTranslationInstall.disabled = true;
      btnTranslationInstall.style.opacity = '0.7';
      btnTranslationInstall.style.cursor = 'default';
    } else if (isInitializing) {
      labelTranslationStatus.textContent = 'Installing...';
      btnTranslationInstall.disabled = true;
      btnTranslationInstall.style.opacity = '0.7';
      btnTranslationInstall.style.cursor = 'default';
    } else if (isInstalled && allowAutoLoad) {
      labelTranslationStatus.textContent = 'Loading...';
      btnTranslationInstall.disabled = true;
      btnTranslationInstall.style.opacity = '0.7';
      btnTranslationInstall.style.cursor = 'default';

      translationService.init(false, 'en-ru').then(() => {
        updateTranslationModelUI(false);
      });
    } else if (isInstalled) {
      labelTranslationStatus.textContent = 'Retry';
      btnTranslationInstall.disabled = false;
      btnTranslationInstall.style.opacity = '1';
      btnTranslationInstall.style.cursor = 'pointer';
    } else {
      labelTranslationStatus.textContent = 'Install';
      btnTranslationInstall.disabled = false;
      btnTranslationInstall.style.opacity = '1';
      btnTranslationInstall.style.cursor = 'pointer';
    }
  }

  if (btnTranslationInstall) {
    btnTranslationInstall.addEventListener('click', async () => {
      if (translationService.isModelLoaded('en-ru') || translationService.isModelInitializing()) return;
      labelTranslationStatus.textContent = 'Installing...';
      btnTranslationInstall.disabled = true;
      btnTranslationInstall.style.opacity = '0.7';

      try {
        await translationService.init(true, 'en-ru');
      } catch (err) {
        console.error('Translation install error:', err);
      } finally {
        updateTranslationModelUI(false);
      }
    });
  }

  if (btnTranslationManual) {
    btnTranslationManual.addEventListener('click', async (e) => {
      e.stopPropagation();
      const modelRepoUrl = 'https://huggingface.co/Xenova/opus-mt-en-ru/tree/main';
      try {
        if (window.__TAURI__?.opener?.openUrl) {
          await window.__TAURI__.opener.openUrl(modelRepoUrl);
        } else if (window.__TAURI__?.shell?.open) {
          await window.__TAURI__.shell.open(modelRepoUrl);
        } else {
          window.open(modelRepoUrl, '_blank');
        }
      } catch (err) {
        window.open(modelRepoUrl, '_blank');
      }
      if (window.showToast) {
        window.showToast('Opening Xenova/opus-mt-en-ru page on Hugging Face...', 'info');
      }
    });
  }

  const btnOpenTranslationFolder = document.getElementById('btn-open-translation-folder');
  if (btnOpenTranslationFolder) {
    btnOpenTranslationFolder.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        if (window.__TAURI_INTERNALS__?.invoke) {
          const folderPath = await window.__TAURI_INTERNALS__.invoke('open_models_folder');
          if (window.showToast) {
            window.showToast('Opened models directory in Explorer', 'success');
          }
        } else {
          if (window.showToast) {
            window.showToast('Folder: src/models/Xenova/opus-mt-en-ru/', 'info');
          }
        }
      } catch (err) {
        console.error('Failed to open models folder:', err);
        if (window.showToast) {
          window.showToast('Could not open folder automatically', 'error');
        }
      }
    });
  }

  // Initial check on load
  updateTranslationModelUI();

  window.addEventListener('translation-model-status-changed', updateTranslationModelUI);

  externalCategories.forEach(cat => {
    const card = document.getElementById(cat.id);
    if (card) {
      card.addEventListener('click', () => {
        loadSettingsToUI();
        if (cat.modalId === 'advanced-settings-modal') {
          window.dispatchEvent(new CustomEvent('open-advanced-settings'));
        } else {
          openWindow(cat.modalId);
        }
      });
    }
  });

  // GenAI -> Generation settings shortcut (bound once here instead of loadSettingsToUI)
  const btnOpenGenaiAdvanced = document.getElementById('btn-open-genai-advanced-settings');
  if (btnOpenGenaiAdvanced) {
    btnOpenGenaiAdvanced.addEventListener('click', () => {
      closeWindow(panel);
      resetSettingsMorphToRoot();
      window.dispatchEvent(new CustomEvent('open-advanced-settings'));
      setTimeout(() => {
        const genaiTabBtn = document.querySelector('.nav-item[data-tab="genai-generation"]');
        if (genaiTabBtn) genaiTabBtn.click();
      }, 50);
    });
  }

  // Global open settings menu
  btnOpen.addEventListener('click', () => {
    loadSettingsToUI();
    if (morphApi) morphApi.resetImmediate();
    openWindow(panel);
    closeWindow('memory-panel');
  });
  btnClose.addEventListener('click', () => closeWindow(panel));

  // Save buttons in remaining external sub-modals (e.g. Game Mode)
  const saveButtons = document.querySelectorAll('.btn-save-settings');
  saveButtons.forEach(btn => {
    btn.addEventListener('click', async (e) => {
      if (btn.closest('#settings-panel')) return; // Handled by Float & Morph footer
      await saveSettings();
      const modal = e.target.closest('.modal');
      if (modal) closeWindow(modal);
    });
  });

  // Close sub-modals via X button
  const subModalCloseButtons = document.querySelectorAll('.btn-close-submodal');
  subModalCloseButtons.forEach(btn => {
    btn.addEventListener('click', (e) => {
      const modal = e.target.closest('.modal');
      if (modal) closeWindow(modal);
    });
  });

  // Test connection
  if (btnTestConnection) {
    btnTestConnection.addEventListener('click', testConnection);
  }

  // Auto-detect max context button
  const btnAutoContext = document.getElementById('btn-auto-context');
  if (btnAutoContext) {
    btnAutoContext.addEventListener('click', toggleAutoMaxContext);
  }

  const gemmaSupportEl = document.getElementById('setting-gemma4-support');
  if (gemmaSupportEl) {
    gemmaSupportEl.addEventListener('change', updateGemmaSubsettingsState);
  }

  initConnectionModelSelector();
  initConnectionAdvancedAccordion();

  // Range inputs: show values in real-time
  setupRangeInput('setting-streaming-speed', 'streaming-speed-value', v => v);
  setupRangeInput('setting-font-size', 'font-size-value', v => v);
  setupRangeInput('adv-setting-max-tokens', 'adv-max-tokens-value', v => v);
  setupRangeInput('adv-setting-temperature', 'adv-temperature-value', v => parseFloat(v).toFixed(2));
  setupRangeInput('adv-setting-top-p', 'adv-top-p-value', v => parseFloat(v).toFixed(2));
  setupRangeInput('adv-setting-top-k', 'adv-top-k-value', v => v);
  setupRangeInput('adv-setting-rep-penalty', 'adv-rep-penalty-value', v => parseFloat(v).toFixed(2));
  setupRangeInput('setting-music-volume', 'music-volume-value', v => v + '%');

  const syncToggles = [];

  syncToggles.forEach(sync => {
    const el = document.getElementById(sync.id);
    if (el) {
      el.addEventListener('change', (e) => {
        const target = document.getElementById(sync.target);
        if (target) target.checked = e.target.checked;
      });
    }
  });

  // Bind GM prompt presets editor events
  const btnAddGamePreset = document.getElementById('btn-add-game-preset');
  if (btnAddGamePreset) {
    btnAddGamePreset.addEventListener('click', createNewGamePreset);
  }

  const settingGamePresetName = document.getElementById('setting-game-preset-name');
  if (settingGamePresetName) {
    settingGamePresetName.addEventListener('input', updateEditingGamePreset);
  }

  const settingGameSystemPrompt = document.getElementById('setting-game-system-prompt');
  if (settingGameSystemPrompt) {
    settingGameSystemPrompt.addEventListener('input', updateEditingGamePreset);
  }

  // Load initial values
  loadSettingsToUI();
  initVibeDropdowns();
  initImageGenSettings();
  initLocalNetworkSection();
  setupSettingsMorphing(panel, { updateTranslationModelUI });

  // Listen for global settings updates
  window.addEventListener('settings-updated', () => {
    loadSettingsToUI();
    applyGlobalSettingsStyles();
  });
}

function setupSettingsMorphing(panel, helpers = {}) {
  if (!panel) return;
  const settingsContent = panel.querySelector('.settings-menu-modal');
  if (!settingsContent) return;

  const modalHeader = settingsContent.querySelector('.modal-header');
  const modalBody = settingsContent.querySelector('.modal-body');
  const h2 = modalHeader?.querySelector('h2');
  const btnClose = settingsContent.querySelector('#btn-close-settings');
  const rootCardsGrid = modalBody?.querySelector('.settings-cards-grid');

  if (!modalHeader || !modalBody || !h2 || !rootCardsGrid) return;

  // Cloud progressive blur helper (Apple Liquid Glass multi-step blur)
  function createCloudBlur() {
    const cloud = document.createElement('div');
    cloud.className = 'cloud-progressive-blur';
    cloud.setAttribute('aria-hidden', 'true');
    cloud.innerHTML = `
      <span class="c-layer c-layer--1"></span>
      <span class="c-layer c-layer--2"></span>
      <span class="c-layer c-layer--3"></span>
      <span class="c-layer c-layer--4"></span>
      <span class="c-layer c-layer--5"></span>
    `;
    return cloud;
  }

  // Registry of all Float & Morph views (Root + Level 1 + Level 2)
  const VIEW_CONFIG = {
    root: {
      title: 'Settings',
      maxWidth: 680,
      footer: 'none',
      parent: null,
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`
    },
    connection: {
      title: 'Connections',
      cardId: 'card-connection',
      sourceModalId: 'modal-settings-connection',
      maxWidth: 540,
      footer: 'save',
      parent: 'root',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>`
    },
    features: {
      title: 'Features',
      cardId: 'card-features',
      sourceModalId: 'modal-settings-features',
      maxWidth: 480,
      footer: 'save',
      parent: 'root',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`
    },
    language: {
      title: 'Language',
      cardId: 'card-language',
      sourceModalId: 'modal-settings-language',
      maxWidth: 520,
      footer: 'save',
      parent: 'root',
      onEnter: () => helpers.updateTranslationModelUI?.(),
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`
    },
    interface: {
      title: 'Interface',
      cardId: 'card-interface',
      sourceModalId: 'modal-settings-interface',
      maxWidth: 480,
      footer: 'save',
      parent: 'root',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`
    },
    imagegen: {
      title: 'Image Gen',
      cardId: 'card-imagegen',
      sourceModalId: 'modal-settings-imagegen',
      maxWidth: 540,
      footer: 'save',
      parent: 'root',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`
    },
    genai: {
      title: 'GenAI Assistant',
      cardId: 'card-genai',
      sourceModalId: 'modal-settings-genai',
      maxWidth: 500,
      footer: 'save',
      parent: 'root',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 20px; height: 20px; color: var(--text-accent);"><path d="M11.5 12.5 C 14 10, 17.5 5.5, 23 1 C 18.5 6.5, 14 11, 13 14" /><path d="M10 11 C 12.5 8.5, 16 4, 23 1" /><path d="M9 4 Q9 15 20 15 Q9 15 9 23 Q9 15 1 15 Q9 15 9 4 Z" /></svg>`
    },
    'genai-memories': {
      title: 'GenAI Memories',
      sourceModalId: 'modal-genai-memories',
      maxWidth: 600,
      footer: 'none',
      parent: 'genai',
      flexColumn: true,
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-2.5 2.5M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 2.5 2.5"/><path d="M12 5h8M12 9h6M12 13h8M12 17h6M4 5h8M6 9h6M4 13h8M6 17h6"/></svg>`
    },
    'genai-smart-context': {
      title: 'Smart Context',
      sourceModalId: 'modal-smart-context',
      maxWidth: 620,
      footer: 'none',
      parent: 'genai',
      flexColumn: true,
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`
    },
    'genai-skills': {
      title: 'Manage Skills',
      sourceModalId: 'modal-genai-skills',
      maxWidth: 620,
      footer: 'none',
      parent: 'genai',
      flexColumn: true,
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>`
    },
    'genai-web-search': {
      title: 'Web Search',
      sourceModalId: 'modal-web-search-settings',
      maxWidth: 480,
      footer: 'none',
      parent: 'genai',
      flexColumn: true,
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`
    },
    storage: {
      title: 'Storage Analyzer',
      cardId: 'card-storage',
      sourceModalId: 'modal-settings-storage',
      maxWidth: 760,
      fixedHeight: true,
      footer: 'storage',
      parent: 'root',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><rect x="2" y="4" width="20" height="16" rx="2" ry="2"/><line x1="6" y1="8" x2="6.01" y2="8"/><line x1="6" y1="12" x2="6.01" y2="12"/><line x1="6" y1="16" x2="6.01" y2="16"/></svg>`
    },
    'storage-inspect': {
      title: 'Item Inspection',
      sourceModalId: 'modal-storage-inspect',
      preserveBodyId: 'storage-inspect-body',
      maxWidth: 540,
      footer: 'storage-inspect',
      parent: 'storage',
      flexColumn: true,
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 20px; height: 20px; color: var(--text-accent);"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`
    }
  };

  // 1. Back button with progressive blur
  const backBtn = document.createElement('button');
  backBtn.id = 'btn-settings-back';
  backBtn.className = 'settings-back-bubble';
  backBtn.type = 'button';
  backBtn.setAttribute('aria-label', 'Back');
  backBtn.appendChild(createCloudBlur());

  const backIcon = document.createElement('span');
  backIcon.style.cssText = 'position: relative; z-index: 1; display: flex; align-items: center; justify-content: center;';
  backIcon.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="width: 20px; height: 20px;">
      <polyline points="15 18 9 12 15 6"></polyline>
    </svg>
  `;
  backBtn.appendChild(backIcon);

  // Progressive blur on close button
  if (btnClose && !btnClose.querySelector('.cloud-progressive-blur')) {
    btnClose.prepend(createCloudBlur());
  }

  // Header Left container
  const headerLeft = document.createElement('div');
  headerLeft.className = 'settings-header-left';
  modalHeader.insertBefore(headerLeft, h2);
  headerLeft.appendChild(backBtn);
  headerLeft.appendChild(h2);

  // 2. Setup h2 title with cloud blur and crossfading title items for every view
  h2.innerHTML = '';
  h2.appendChild(createCloudBlur());

  const titleContainer = document.createElement('div');
  titleContainer.className = 'settings-title-container';
  const titleItems = {};
  Object.entries(VIEW_CONFIG).forEach(([viewId, cfg]) => {
    const item = document.createElement('div');
    item.className = `settings-title-item${viewId === 'root' ? ' active' : ''}`;
    item.dataset.titleView = viewId;
    item.innerHTML = `${cfg.icon}<span>${cfg.title}</span>`;
    titleContainer.appendChild(item);
    titleItems[viewId] = item;
  });
  h2.appendChild(titleContainer);

  // 3. Wrap root cards grid in morph view
  const viewElements = {};
  const rootView = document.createElement('div');
  rootView.className = 'settings-morph-view active';
  rootView.setAttribute('data-view', 'root');
  modalBody.insertBefore(rootView, rootCardsGrid);
  rootView.appendChild(rootCardsGrid);
  viewElements.root = rootView;

  // 4. Create morph views & transplant DOM nodes from each source modal
  Object.entries(VIEW_CONFIG).forEach(([viewId, cfg]) => {
    if (viewId === 'root' || !cfg.sourceModalId) return;
    const srcModal = document.getElementById(cfg.sourceModalId);
    if (!srcModal) return;

    const viewEl = document.createElement('div');
    viewEl.className = `settings-morph-view${cfg.flexColumn ? ' is-flex-col' : ''}${cfg.footer !== 'none' ? ' has-float-footer' : ''}`;
    viewEl.setAttribute('data-view', viewId);

    const srcBody = srcModal.querySelector('.modal-body');
    if (srcBody) {
      if (cfg.preserveBodyId && srcBody.id === cfg.preserveBodyId) {
        // Move the body container itself as an inner wrapper so JS targeting its ID works seamlessly
        srcBody.className = 'settings-inspect-inner';
        srcBody.style.cssText = 'display: flex; flex-direction: column; gap: var(--space-3);';
        viewEl.appendChild(srcBody);
      } else {
        while (srcBody.firstChild) {
          viewEl.appendChild(srcBody.firstChild);
        }
      }
    }

    modalBody.appendChild(viewEl);
    viewElements[viewId] = viewEl;
  });

  // 5. Build floating liquid-glass footers
  // 5a. Standard Save Changes floating pod
  const saveFooter = document.createElement('div');
  saveFooter.className = 'settings-float-footer';
  saveFooter.setAttribute('data-footer', 'save');

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.id = 'btn-settings-float-save';
  saveBtn.className = 'chat-pod btn-save-settings';
  saveBtn.appendChild(createCloudBlur());
  const saveSpan = document.createElement('span');
  saveSpan.style.cssText = 'position: relative; z-index: 1;';
  saveSpan.textContent = 'Save Changes';
  saveBtn.appendChild(saveSpan);
  saveFooter.appendChild(saveBtn);
  settingsContent.appendChild(saveFooter);

  // 5b. Storage Analyzer floating footer (stats pill + cleanup action pill)
  const storageSrcModal = document.getElementById('modal-settings-storage');
  const storageStatsEl = storageSrcModal?.querySelector('#storage-selected-stats');
  const storageCleanupBtn = storageSrcModal?.querySelector('#btn-storage-cleanup');
  if (storageStatsEl || storageCleanupBtn) {
    const storageFooter = document.createElement('div');
    storageFooter.className = 'settings-float-footer settings-float-footer-split';
    storageFooter.setAttribute('data-footer', 'storage');

    if (storageStatsEl) {
      const statsPill = document.createElement('div');
      statsPill.className = 'settings-float-status-pill';
      statsPill.appendChild(createCloudBlur());
      storageStatsEl.style.cssText = 'position: relative; z-index: 1; font-size: var(--text-xs); color: var(--text-secondary); font-weight: 500; white-space: nowrap;';
      statsPill.appendChild(storageStatsEl);
      storageFooter.appendChild(statsPill);
    }

    if (storageCleanupBtn) {
      storageCleanupBtn.className = 'chat-pod settings-float-action-btn settings-float-danger-btn';
      storageCleanupBtn.removeAttribute('style');
      const initialLabel = storageCleanupBtn.textContent || 'Select items to delete';
      storageCleanupBtn.innerHTML = '';
      storageCleanupBtn.appendChild(createCloudBlur());
      const labelSpan = document.createElement('span');
      labelSpan.className = 'btn-storage-cleanup-label';
      labelSpan.style.cssText = 'position: relative; z-index: 1;';
      labelSpan.textContent = initialLabel;
      storageCleanupBtn.appendChild(labelSpan);
      storageFooter.appendChild(storageCleanupBtn);
    }

    settingsContent.appendChild(storageFooter);
  }

  // 5c. Storage Item Inspection floating footer (Back + Delete Item pill)
  const inspectSrcModal = document.getElementById('modal-storage-inspect');
  const inspectCloseBtn = inspectSrcModal?.querySelector('#btn-storage-inspect-close');
  const inspectDeleteBtn = inspectSrcModal?.querySelector('#btn-storage-inspect-delete');
  if (inspectCloseBtn || inspectDeleteBtn) {
    const inspectFooter = document.createElement('div');
    inspectFooter.className = 'settings-float-footer settings-float-footer-actions';
    inspectFooter.setAttribute('data-footer', 'storage-inspect');

    if (inspectCloseBtn) {
      inspectCloseBtn.className = 'chat-pod settings-float-action-btn';
      inspectCloseBtn.removeAttribute('style');
      inspectCloseBtn.innerHTML = '';
      inspectCloseBtn.appendChild(createCloudBlur());
      const lbl = document.createElement('span');
      lbl.style.cssText = 'position: relative; z-index: 1;';
      lbl.textContent = 'Back';
      inspectCloseBtn.appendChild(lbl);
      inspectFooter.appendChild(inspectCloseBtn);
    }

    if (inspectDeleteBtn) {
      inspectDeleteBtn.className = 'chat-pod settings-float-action-btn settings-float-danger-btn is-danger';
      inspectDeleteBtn.removeAttribute('style');
      inspectDeleteBtn.innerHTML = '';
      inspectDeleteBtn.appendChild(createCloudBlur());
      const lbl = document.createElement('span');
      lbl.style.cssText = 'position: relative; z-index: 1;';
      lbl.textContent = 'Delete Item';
      inspectDeleteBtn.appendChild(lbl);
      inspectFooter.appendChild(inspectDeleteBtn);
    }

    settingsContent.appendChild(inspectFooter);
  }

  // 6. Multi-level navigation state & synchronized width/height morph engine
  let navStack = ['root'];
  let currentView = 'root';
  let openedFromExternal = false;
  let activeCleanup = null;
  let activeTimeout = null;
  let resetTimer = null;

  settingsContent.dataset.activeView = 'root';
  settingsContent.dataset.footer = 'none';

  function buildCanonicalStack(viewId) {
    const stack = [];
    let cur = viewId;
    const guard = new Set();
    while (cur && VIEW_CONFIG[cur] && !guard.has(cur)) {
      guard.add(cur);
      stack.unshift(cur);
      cur = VIEW_CONFIG[cur].parent;
    }
    if (stack[0] !== 'root') stack.unshift('root');
    return stack;
  }

  function runHooks(viewId, phase) {
    const cfg = VIEW_CONFIG[viewId];
    if (phase === 'enter' && cfg?.onEnter) cfg.onEnter();
    if (phase === 'leave' && cfg?.onLeave) cfg.onLeave();
    const registered = viewHooks.get(viewId);
    if (registered) {
      registered.forEach(h => {
        if (phase === 'enter' && h.onEnter) h.onEnter();
        if (phase === 'leave' && h.onLeave) h.onLeave();
      });
    }
  }

  function applyDomState(targetView) {
    const cfg = VIEW_CONFIG[targetView] || VIEW_CONFIG.root;
    settingsContent.dataset.activeView = targetView;
    settingsContent.dataset.footer = cfg.footer || 'none';
    settingsContent.classList.toggle('is-subview', targetView !== 'root');

    Object.entries(viewElements).forEach(([id, el]) => {
      el.classList.toggle('active', id === targetView);
    });
    Object.entries(titleItems).forEach(([id, el]) => {
      el.classList.toggle('active', id === targetView);
    });
    modalBody.scrollTop = 0;
  }

  function switchSettingsView(targetView, instant = false) {
    if (!VIEW_CONFIG[targetView] || !viewElements[targetView]) return;
    if (currentView === targetView && !instant) return;

    const prevView = currentView;
    const targetCfg = VIEW_CONFIG[targetView];
    const targetMaxWidth = targetCfg.maxWidth || 680;

    // Interrupt any in-flight morph smoothly
    if (activeCleanup) {
      activeCleanup(true);
    }

    if (prevView !== targetView) {
      runHooks(prevView, 'leave');
    }

    if (instant) {
      currentView = targetView;
      settingsContent.style.transition = 'none';
      settingsContent.style.height = '';
      settingsContent.style.maxWidth = `${targetMaxWidth}px`;
      applyDomState(targetView);
      runHooks(targetView, 'enter');
      return;
    }

    // Record exact live starting dimensions
    const startHeight = settingsContent.offsetHeight;
    const startMaxWidth = parseFloat(getComputedStyle(settingsContent).maxWidth) || (VIEW_CONFIG[prevView]?.maxWidth || 680);

    // Lock starting dimensions before swapping views
    settingsContent.style.transition = 'none';
    settingsContent.style.height = `${startHeight}px`;
    settingsContent.style.maxWidth = `${startMaxWidth}px`;
    void settingsContent.offsetHeight; // force reflow

    // Switch active view in DOM and crossfade titles
    currentView = targetView;
    applyDomState(targetView);
    runHooks(targetView, 'enter');

    // Measure natural target height at targetMaxWidth
    const maxHeight = Math.floor(window.innerHeight * 0.85);
    let targetHeight;
    if (targetCfg.fixedHeight) {
      targetHeight = Math.min(760, maxHeight);
    } else {
      settingsContent.style.maxWidth = `${targetMaxWidth}px`;
      settingsContent.style.height = 'auto';
      const naturalHeight = settingsContent.offsetHeight;
      targetHeight = Math.min(naturalHeight, maxHeight);
    }

    // Snap back to starting dimensions before starting transition
    settingsContent.style.height = `${startHeight}px`;
    settingsContent.style.maxWidth = `${startMaxWidth}px`;
    void settingsContent.offsetHeight; // force reflow

    // Animate BOTH height and maxWidth smoothly together
    settingsContent.style.transition = 'height 0.4s cubic-bezier(0.22, 1, 0.36, 1), max-width 0.4s cubic-bezier(0.22, 1, 0.36, 1)';
    requestAnimationFrame(() => {
      settingsContent.style.height = `${targetHeight}px`;
      settingsContent.style.maxWidth = `${targetMaxWidth}px`;
    });

    const onEnd = (e) => {
      if (e.target !== settingsContent) return;
      if (e.propertyName !== 'height' && e.propertyName !== 'max-width') return;
      cleanup(false);
    };

    const cleanup = (interrupted = false) => {
      settingsContent.removeEventListener('transitionend', onEnd);
      if (activeTimeout) {
        clearTimeout(activeTimeout);
        activeTimeout = null;
      }
      activeCleanup = null;
      if (!interrupted) {
        settingsContent.style.height = '';
        settingsContent.style.transition = '';
      }
    };

    activeCleanup = cleanup;
    settingsContent.addEventListener('transitionend', onEnd);
    activeTimeout = setTimeout(() => cleanup(false), 460);
  }

  function pushView(viewId) {
    if (!VIEW_CONFIG[viewId]) return;
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    if (navStack[navStack.length - 1] !== viewId) {
      navStack.push(viewId);
    }
    switchSettingsView(viewId, false);
  }

  function popView() {
    if (navStack.length > 1) {
      navStack.pop();
      const target = navStack[navStack.length - 1] || 'root';
      switchSettingsView(target, false);
    } else if (currentView !== 'root') {
      navStack = ['root'];
      switchSettingsView('root', false);
    }
  }

  function openView(viewId, options = {}) {
    if (!VIEW_CONFIG[viewId]) return;
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    const isPanelHidden = panel.classList.contains('hidden');
    if (isPanelHidden) {
      loadSettingsToUI();
      openedFromExternal = !!options.fromExternal;
      navStack = buildCanonicalStack(viewId);
      switchSettingsView(viewId, true);
      openWindow(panel);
      closeWindow('memory-panel');
    } else {
      pushView(viewId);
    }
  }

  function resetImmediate() {
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    openedFromExternal = false;
    navStack = ['root'];
    switchSettingsView('root', true);
  }

  function resetToRoot() {
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      resetTimer = null;
      openedFromExternal = false;
      navStack = ['root'];
      switchSettingsView('root', true);
    }, 260);
  }

  // Expose API for other modules (chat.js, genai-panel.js, storage-panel.js, genai-*-mgr.js)
  morphApi = {
    openView,
    pushView,
    popView,
    resetToRoot,
    resetImmediate,
    getCurrentView: () => currentView
  };

  // 7. Wire Level-1 Settings Cards -> Morph
  Object.entries(VIEW_CONFIG).forEach(([viewId, cfg]) => {
    if (!cfg.cardId) return;
    const card = document.getElementById(cfg.cardId);
    if (card) {
      card.addEventListener('click', () => {
        loadSettingsToUI();
        pushView(viewId);
      });
    }
  });

  // Back bubble steps back one level in the navigation stack
  backBtn.addEventListener('click', () => {
    popView();
  });

  // Floating Save Changes pod: saves and returns to previous view (or closes if opened directly from chat/GenAI)
  saveBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    e.stopImmediatePropagation();
    await saveSettings();
    if (openedFromExternal && navStack.length <= 2) {
      closeWindow(panel);
      resetToRoot();
    } else {
      popView();
    }
  }, true);

  if (btnClose) {
    btnClose.addEventListener('click', resetToRoot);
  }

  const modalBackdrop = panel.querySelector('.modal-backdrop');
  if (modalBackdrop) {
    modalBackdrop.addEventListener('click', resetToRoot);
  }
}

function setupRangeInput(inputId, valueId, formatter) {
  const input = document.getElementById(inputId);
  const valueEl = document.getElementById(valueId);
  if (!input || !valueEl) return;

  const updateValue = () => {
    valueEl.textContent = formatter(input.value);
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const val = parseFloat(input.value);
    const pct = ((val - min) / (max - min)) * 100;
    input.style.setProperty('--range-fill', `${pct}%`);
  };

  input.addEventListener('input', updateValue);
  updateValue();
}

let currentSelectedModelType = 'glm53';

function applyModelSelection(modelType) {
  currentSelectedModelType = modelType;
  const labelEl = document.getElementById('chosen-model-label');
  const gemmaOptions = document.getElementById('model-options-gemma4');
  const glmOptions = document.getElementById('model-options-glm53');
  const qwen4Options = document.getElementById('model-options-qwen4');
  const options = document.querySelectorAll('.choose-model-option');

  if (labelEl) {
    const labels = { glm53: 'GLM 5.3 (flash)', gemma4: 'Gemma 4', qwen4: 'Qwen 4', none: 'None' };
    labelEl.textContent = labels[modelType] || 'Gemma 4';
  }

  if (gemmaOptions && glmOptions) {
    const showGlm = modelType === 'glm53';
    const showQwen4 = modelType === 'qwen4';
    const showGemma = modelType === 'gemma4';

    glmOptions.style.display = showGlm ? 'flex' : 'none';
    if (qwen4Options) qwen4Options.style.display = showQwen4 ? 'flex' : 'none';
    gemmaOptions.style.display = showGemma ? 'flex' : 'none';

    if (showGemma) {
      const gemmaCheck = document.getElementById('setting-gemma4-support');
      if (gemmaCheck && !gemmaCheck.checked) {
        gemmaCheck.checked = true;
      }
      updateGemmaSubsettingsState();
    } else {
      const gemmaCheck = document.getElementById('setting-gemma4-support');
      if (gemmaCheck && gemmaCheck.checked && modelType !== 'gemma4') {
        gemmaCheck.checked = false;
      }
      updateGemmaSubsettingsState();
    }
  }

  const preserveCheck = document.getElementById('setting-preserve-thinking');
  if (preserveCheck) {
    preserveCheck.disabled = false;
    preserveCheck.closest('.form-group-row')?.removeAttribute('title');
  }
  if (false) {
    if (modelType === 'glm53') {

      preserveCheck.disabled = false;
      preserveCheck.closest('.form-group-row')?.removeAttribute('title');
    } else {
      preserveCheck.disabled = false;
      preserveCheck.closest('.form-group-row')?.removeAttribute('title');
    }
  }



  options.forEach(opt => {
    const isMatch = opt.dataset.model === modelType;
    opt.classList.toggle('active', isMatch);
    const check = opt.querySelector('.choose-model-check');
    if (check) {
      check.classList.toggle('hidden', !isMatch);
    }
  });
}

function initConnectionModelSelector() {
  const btnChooseModel = document.getElementById('btn-choose-model');
  const chooseModelMenu = document.getElementById('choose-model-menu');
  const wrapper = document.getElementById('choose-model-wrapper');
  const options = document.querySelectorAll('.choose-model-option');
  const btnSetRecommended = document.getElementById('btn-set-glm-recommended');

  if (btnChooseModel && chooseModelMenu) {
    btnChooseModel.addEventListener('click', (e) => {
      e.stopPropagation();
      const isClosed = chooseModelMenu.classList.contains('hidden');
      chooseModelMenu.classList.toggle('hidden', !isClosed);
      wrapper?.classList.toggle('open', isClosed);
    });

    document.addEventListener('click', (e) => {
      if (wrapper && !wrapper.contains(e.target)) {
        chooseModelMenu.classList.add('hidden');
        wrapper.classList.remove('open');
      }
    });
  }



  options.forEach(opt => {
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      const model = opt.dataset.model;
      if (model) {
        applyModelSelection(model);
        chooseModelMenu?.classList.add('hidden');
        wrapper?.classList.remove('open');
        const cur = settingsStore.get();
        const updateData = { selected_model_type: model };
        if (model === 'glm53') {
          updateData.glm53_thinking_support = true;
        } else if (model === 'qwen4') {
          updateData.glm53_thinking_support = false;
          updateData.qwen4_thinking_support = true;
          // Qwen 4 official levels: off/low/high/xhigh
          if (!['none', 'low', 'high', 'xhigh'].includes(cur.reasoning_effort)) {
            updateData.reasoning_effort = 'high';
          }
          if (!['none', 'low', 'high', 'xhigh', 'auto'].includes(cur.genai_reasoning_effort)) {
            updateData.genai_reasoning_effort = 'high';
          }
          if (!['low', 'high', 'xhigh'].includes(cur.global_tools_reasoning_effort)) {
            updateData.global_tools_reasoning_effort = 'xhigh';
          }
        } else if (model === 'gemma4') {
          updateData.glm53_thinking_support = false;
          updateData.gemma4_support = true;
          if (cur.reasoning_effort === 'max' || cur.reasoning_effort === 'xhigh') {
            updateData.reasoning_effort = 'high';
          }
          if (cur.genai_reasoning_effort === 'max' || cur.genai_reasoning_effort === 'xhigh') {
            updateData.genai_reasoning_effort = 'high';
          }
        }
        settingsStore.save({ ...cur, ...updateData });
        if (window.refreshThinkingEffortUI) window.refreshThinkingEffortUI();
        if (window.refreshGenAIThinkingEffortUI) window.refreshGenAIThinkingEffortUI();
      }
    });
  });

  const effortPills = document.querySelectorAll('.glm-effort-pill');
  effortPills.forEach(pill => {
    pill.addEventListener('click', async (e) => {
      e.stopPropagation();
      const level = pill.dataset.level;
      if (!level) return;
      const cur = settingsStore.get();
      await settingsStore.save({
        ...cur,
        global_tools_reasoning_effort: level
      });
      const container = pill.closest('.glm-effort-pills');
      const scoped = container ? container.querySelectorAll('.glm-effort-pill') : effortPills;
      scoped.forEach(p => p.classList.toggle('active', p.dataset.level === level));
      showToast(`Global thinking level set to ${level === 'xhigh' ? 'xHigh' : level.toUpperCase()}`);
    });
  });

  const clearThinkingEl = document.getElementById('setting-glm53-clear-thinking');
  if (clearThinkingEl) {
    clearThinkingEl.addEventListener('change', async () => {
      const cur = settingsStore.get();
      await settingsStore.save({
        ...cur,
        glm53_clear_thinking: clearThinkingEl.checked
      });
    });
  }

  if (btnSetRecommended) {
    btnSetRecommended.addEventListener('click', async () => {
      const cur = settingsStore.get();
      const glmEffort = ['low', 'high', 'max'].includes(cur.reasoning_effort) ? cur.reasoning_effort : 'max';
      const updated = {
        ...cur,
        // Standard Generation Settings
        active_generation_preset_id: 'glm53',
        temperature: 1.0,
        top_p: 0.95,
        top_k: 0,
        min_p_enabled: false,
        adaptive_target_enabled: false,
        adaptive_decay_enabled: false,
        dynatemp_enabled: false,
        split_temp_enabled: false,
        dry_multiplier_enabled: false,
        typical_p_enabled: false,
        frequency_penalty_enabled: false,
        top_a_enabled: false,
        tfs_enabled: false,
        mirostat_enabled: false,
        xtc_enabled: false,
        top_n_sigma_enabled: false,
        rep_pen_range_enabled: false,
        rep_penalty: 1.0,
        presence_penalty: 0.0,
        smoothing_factor: 0,
        reasoning_effort: glmEffort,

        // GenAI Generation Settings
        active_genai_generation_preset_id: 'glm53',
        genai_temperature: 1.0,
        genai_top_p: 0.95,
        genai_top_k: 0,
        genai_min_p_enabled: false,
        genai_adaptive_target_enabled: false,
        genai_adaptive_decay_enabled: false,
        genai_dynatemp_enabled: false,
        genai_split_temp_enabled: false,
        genai_dry_multiplier_enabled: false,
        genai_typical_p_enabled: false,
        genai_frequency_penalty_enabled: false,
        genai_top_a_enabled: false,
        genai_tfs_enabled: false,
        genai_mirostat_enabled: false,
        genai_xtc_enabled: false,
        genai_top_n_sigma_enabled: false,
        genai_rep_pen_range_enabled: false,
        genai_rep_penalty: 1.0,
        genai_presence_penalty: 0.0,
        genai_smoothing_factor: 0,
        genai_reasoning_effort: glmEffort,
        glm53_clear_thinking: true
      };

      if (Array.isArray(updated.generation_presets)) {
        const pIndex = updated.generation_presets.findIndex(p => p.id === 'glm53');
        const glmPresetData = {
          id: 'glm53',
          name: 'GLM 5.3 (Flash)',
          completion_mode: 'chat_completion',
          active_instruct_template_id: 'gemma2',
          active_context_template_id: 'gemma2',
          max_tokens: 4096,
          temperature: 1.0,
          top_p: 0.95,
          top_k: 0,
          rep_penalty: 1.0,
          smoothing_factor: 0,
          min_p: 0.05,
          min_p_enabled: false,
          adaptive_target: 0.8,
          adaptive_target_enabled: false,
          adaptive_decay: 0.9,
          adaptive_decay_enabled: false,
          presence_penalty: 0.0,
          force_reasoning: false,
          reasoning_tag_open: '<think>',
          reasoning_tag_close: '</think>',
          dry_multiplier_enabled: false
        };
        if (pIndex >= 0) {
          updated.generation_presets[pIndex] = { ...updated.generation_presets[pIndex], ...glmPresetData };
        } else {
          updated.generation_presets.unshift(glmPresetData);
        }
      }

      await settingsStore.save(updated);
      loadSettingsToUI();
      if (window.refreshThinkingEffortUI) window.refreshThinkingEffortUI();
      if (window.refreshGenAIThinkingEffortUI) window.refreshGenAIThinkingEffortUI();
      if (window.updateReasoningUI) window.updateReasoningUI();
      showToast('Set reccomended settings applied to Generation & GenAI (Temp 1.0, Top P 0.95)');
    });
  }

  const btnSetQwen4Recommended = document.getElementById('btn-set-qwen4-recommended');
  if (btnSetQwen4Recommended) {
    btnSetQwen4Recommended.addEventListener('click', async () => {
      const cur = settingsStore.get();
      const effort = ['none', 'low', 'high', 'xhigh'].includes(cur.reasoning_effort) ? cur.reasoning_effort : 'high';
      const isReasoning = effort !== 'none';

      const nonThinking = {
        temperature: 0.7,
        top_p: 0.8,
        top_k: 20,
        presence_penalty: 1.5,
        min_p: 0.05,
        min_p_enabled: false,
        adaptive_target: 0.8,
        adaptive_target_enabled: false,
        adaptive_decay: 0.9,
        adaptive_decay_enabled: false,
        rep_penalty: 1.0,
        smoothing_factor: 0,
        dynatemp_enabled: false,
        split_temp_enabled: false,
        dry_multiplier_enabled: false,
        typical_p_enabled: false,
        frequency_penalty_enabled: false,
        top_a_enabled: false,
        tfs_enabled: false,
        mirostat_enabled: false,
        xtc_enabled: false,
        top_n_sigma_enabled: false,
        rep_pen_range_enabled: false
      };
      const thinking = {
        temperature: 1.0,
        top_p: 0.95,
        top_k: 20,
        presence_penalty: 0.0
      };
      const active = isReasoning ? { ...nonThinking, ...thinking } : nonThinking;

      const updated = {
        ...cur,
        selected_model_type: 'qwen4',
        qwen4_thinking_support: true,
        active_generation_preset_id: 'qwen4',
        active_genai_generation_preset_id: 'qwen4',
        ...active,
        ...Object.fromEntries(Object.entries(active).map(([k, v]) => [`genai_${k}`, v])),
        reasoning_effort: effort,
        genai_reasoning_effort: ['none', 'low', 'high', 'xhigh', 'auto'].includes(cur.genai_reasoning_effort) ? cur.genai_reasoning_effort : effort,
        global_tools_reasoning_effort: ['low', 'high', 'xhigh'].includes(cur.global_tools_reasoning_effort) ? cur.global_tools_reasoning_effort : 'xhigh'
      };

      if (Array.isArray(updated.generation_presets)) {
        const pIndex = updated.generation_presets.findIndex(p => p.id === 'qwen4');
        const qwen4PresetData = {
          id: 'qwen4',
          name: 'Qwen 4',
          completion_mode: 'chat_completion',
          active_instruct_template_id: 'chatml',
          active_context_template_id: 'standard',
          max_tokens: 4096,
          ...nonThinking,
          force_reasoning: false,
          reasoning_tag_open: '<think>',
          reasoning_tag_close: '</think>',
          dry_multiplier: 0.8,
          dry_base: 1.75,
          dry_allowed_length: 2,
          dry_sequence_breakers: ["\n", ":", "\"", "*"],
          is_sync: false,
          preset_mode: 'thinking',
          thinking_settings: { ...nonThinking, ...thinking }
        };
        if (pIndex >= 0) {
          updated.generation_presets[pIndex] = { ...updated.generation_presets[pIndex], ...qwen4PresetData };
        } else {
          updated.generation_presets.unshift(qwen4PresetData);
        }
      }

      await settingsStore.save(updated);
      loadSettingsToUI();
      if (window.refreshThinkingEffortUI) window.refreshThinkingEffortUI();
      if (window.refreshGenAIThinkingEffortUI) window.refreshGenAIThinkingEffortUI();
      if (window.updateReasoningUI) window.updateReasoningUI();
      showToast('Qwen 4 recommended settings applied (Reasoning: 1.0/0.95/20, No-thinking: 0.7/0.8/20, PP 1.5)');
    });
  }
}

function initConnectionAdvancedAccordion() {
  const trigger = document.getElementById('btn-toggle-connection-advanced');
  const accordion = document.getElementById('connection-advanced-accordion');
  const content = document.getElementById('connection-advanced-content');

  if (trigger && accordion && content) {
    trigger.addEventListener('click', () => {
      const isCurrentlyOpen = accordion.classList.contains('open');
      accordion.classList.toggle('open', !isCurrentlyOpen);
      content.classList.toggle('hidden', isCurrentlyOpen);
    });
  }
}

function updateGemmaSubsettingsState() {
  const gemmaSupportEl = document.getElementById('setting-gemma4-support');
  const subsettings = [
    document.getElementById('setting-change-gemma4-thinking-style'),
    document.getElementById('setting-gemma4-google-thinking-preset')
  ];
  if (gemmaSupportEl) {
    const isEnabled = gemmaSupportEl.checked;
    subsettings.forEach(el => {
      if (el) {
        el.disabled = !isEnabled;
        const row = el.closest('.form-group-row');
        if (row) {
          if (isEnabled) {
            row.style.opacity = '1';
            row.style.pointerEvents = 'auto';
          } else {
            row.style.opacity = '0.5';
            row.style.pointerEvents = 'none';
          }
        }
      }
    });
  }
}

function loadSettingsToUI() {
  const settings = settingsStore.get();

  const apiUrlInput = document.getElementById('setting-api-url');
  if (apiUrlInput) apiUrlInput.value = settings.api_url;

  const apiNinjasKeyInput = document.getElementById('setting-apininjas-key');
  if (apiNinjasKeyInput) apiNinjasKeyInput.value = settings.apininjas_key || '';

  const promptTokenLimitInput = document.getElementById('setting-prompt-token-limit');
  if (promptTokenLimitInput) promptTokenLimitInput.value = settings.prompt_token_limit;
  applyAutoContextUI(!!settings.auto_prompt_token_limit);
  if (settings.auto_prompt_token_limit) {
    refreshAutoMaxContext(settings.api_url, true);
  }
  
  setRangeValue('setting-font-size', 'font-size-value', settings.font_size);

  const checkField = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.checked = !!val;
  };
  const setField = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val || '';
  };

  setRangeValue('adv-setting-max-tokens', 'adv-max-tokens-value', settings.max_tokens);
  setRangeValue('adv-setting-temperature', 'adv-temperature-value', settings.temperature?.toFixed(2));
  setRangeValue('adv-setting-top-p', 'adv-top-p-value', settings.top_p?.toFixed(2));
  setRangeValue('adv-setting-top-k', 'adv-top-k-value', settings.top_k);
  setRangeValue('adv-setting-rep-penalty', 'adv-rep-penalty-value', settings.rep_penalty?.toFixed(2));
  checkField('setting-memory', settings.memory_enabled);
  checkField('setting-auto-naming', settings.auto_naming_enabled);
  checkField('setting-continuous-auto-naming', settings.continuous_auto_naming_enabled);
  checkField('setting-gemma4-support', settings.gemma4_support);
  checkField('setting-change-gemma4-thinking-style', settings.change_gemma4_thinking_style);
  checkField('setting-gemma4-google-thinking-preset', settings.gemma4_google_thinking_preset !== false);
  applyModelSelection(settings.selected_model_type || 'glm53');
  checkField('setting-glm53-thinking-support', (settings.selected_model_type || 'glm53') === 'glm53');
  checkField('setting-qwen4-thinking-support', (settings.selected_model_type || 'glm53') === 'qwen4');
  checkField('setting-glm53-clear-thinking', settings.glm53_clear_thinking !== false);
  const allowedEfforts = ['low', 'high', 'max', 'xhigh'];
  const glmEffortLevel = allowedEfforts.includes(settings.global_tools_reasoning_effort)
    ? settings.global_tools_reasoning_effort
    : ((settings.selected_model_type === 'qwen4') ? 'xhigh' : 'max');
  document.querySelectorAll('#glm-effort-pills .glm-effort-pill').forEach(pill => {
    pill.classList.toggle('active', pill.dataset.level === glmEffortLevel);
  });
  document.querySelectorAll('#qwen4-effort-pills .glm-effort-pill').forEach(pill => {
    pill.classList.toggle('active', pill.dataset.level === glmEffortLevel);
  });
  checkField('setting-legacy-jinja-support', settings.legacy_jinja_support);
  checkField('setting-jinja-adaptive-thinking', settings.jinja_adaptive_thinking !== false);
  const isGlm53 = (settings.selected_model_type || 'glm53') === 'glm53';
  checkField('setting-preserve-thinking', settings.preserve_thinking);
  const preserveInput = document.getElementById('setting-preserve-thinking');
  if (preserveInput) {
    preserveInput.disabled = false;
  }
  checkField('setting-fix-genai-cache-hit', settings.fix_genai_cache_hit !== false);
  checkField('setting-auto-translate', settings.auto_translate);
  checkField('setting-translate-user', settings.translate_user_messages);
  checkField('setting-italic-asterisks', settings.italic_asterisks);
  checkField('setting-new-streaming-animation', settings.new_streaming_animation);
  checkField('setting-advanced-animations-blur', settings.advanced_animations_blur);
  setRangeValue('setting-streaming-speed', 'streaming-speed-value', settings.streaming_speed || 45);
  checkField('setting-ai-comments', settings.ai_comments_enabled);
  checkField('setting-suggestions-enabled', settings.suggestions_enabled);
  setField('setting-example-messages-mode', settings.example_messages_mode || 'chat');
  
  setField('setting-target-lang', settings.target_language || 'Russian');
  setField('setting-outgoing-lang', settings.outgoing_target_language || 'English');
  setField('setting-suggestions-lang', settings.suggestions_language || 'Russian');
  setField('setting-ai-comments-lang', settings.ai_comments_language || 'Auto');
  setField('setting-summary-chunk-size', settings.summary_chunk_size || 10);
  
  setField('setting-genai-response-length', settings.genai_response_length || 'default');
  setField('setting-genai-speech-style', settings.genai_speech_style || 'default');
  setField('setting-genai-emoji-preferences', settings.genai_emoji_preferences || 'default');
  setField('setting-genai-assent', settings.genai_assent || 'default');
  const speechStyleDropdown = document.getElementById('setting-genai-speech-style');
  checkField('setting-genai-duo-suggestions', settings.genai_duo_suggestions !== false);
  checkField('setting-genai-safe-mode', settings.genai_safe_mode);
  checkField('setting-genai-viewimage-enabled', settings.genai_viewimage_enabled === true);
  checkField('setting-genai-imagered-enabled', settings.genai_imagered_enabled !== false);
  checkField('setting-genai-faster-actions', settings.genai_faster_actions === true);

  // Image Gen settings
  checkField('setting-comfyui-enabled', settings.comfyui_enabled);
  checkField('setting-comfyui-auto-chat', settings.comfyui_auto_chat);
  checkField('setting-comfyui-auto-scale', settings.comfyui_auto_scale);
  checkField('setting-comfyui-better-prompts', settings.comfyui_better_prompts);
  setField('setting-comfyui-reasoning-effort', settings.comfyui_reasoning_effort || 'none');
  setField('setting-comfyui-url', settings.comfyui_url || 'http://localhost:8188');
  setField('setting-comfyui-neg-prompt', settings.comfyui_negative_prompt || '');
  setField('setting-comfyui-sampler', settings.comfyui_sampler || 'euler');
  setField('setting-comfyui-scheduler', settings.comfyui_scheduler || 'normal');
  setField('setting-comfyui-unet', settings.comfyui_unet_name || 'anima_baseV10.safetensors');
  setField('setting-comfyui-clip', settings.comfyui_clip_name || 'qwen_3_06b_base.safetensors');
  setField('setting-comfyui-vae', settings.comfyui_vae_name || 'qwen_image_vae.safetensors');
  setRangeValue('setting-comfyui-steps', 'comfyui-steps-val', settings.comfyui_steps ?? 30);
  setRangeValue('setting-comfyui-cfg', 'comfyui-cfg-val', parseFloat(settings.comfyui_cfg ?? 4.5).toFixed(1));
  const wEl = document.getElementById('setting-comfyui-width');
  const hEl = document.getElementById('setting-comfyui-height');
  if (wEl) wEl.value = settings.comfyui_width ?? 832;
  if (hEl) hEl.value = settings.comfyui_height ?? 1216;
  _updateResolutionButtons(settings.comfyui_width ?? 832, settings.comfyui_height ?? 1216);

  editingLoras = JSON.parse(JSON.stringify(settings.comfyui_loras || []));
  if (typeof renderLorasList === 'function') renderLorasList();

  currentSettings = settings;
  editingGamePresetId = settings.active_game_prompt_preset_id || 'default-game-1';
  
  // Make sure game_prompt_presets exists in memory to prevent crashes
  if (!currentSettings.game_prompt_presets) {
    currentSettings.game_prompt_presets = [
      {
        id: 'default-game-1',
        name: 'Standard GM',
        content: 'You are a Game Master in an interactive text RPG.'
      },
      {
        id: 'default-game-2',
        name: 'Dark Fantasy',
        content: 'You are a dark fantasy Game Master. The world is gritty, dangerous, and unforgiving. Choices have severe consequences, and victory is hard-earned.'
      },
      {
        id: 'default-game-3',
        name: 'Space Opera',
        content: 'You are a sci-fi Space Opera Game Master. The setting is filled with advanced technologies, space exploration, galactic empires, and high-tech combat.'
      }
    ];
  }

  selectGamePreset(editingGamePresetId);
  setField('setting-game-response-length', settings.game_response_length || 'default');

  // Update custom dropdown triggers
  updateVibeDropdownTriggers();
  updateGemmaSubsettingsState();
}

function setRangeValue(inputId, valueId, value) {
  const input = document.getElementById(inputId);
  const valueEl = document.getElementById(valueId);
  if (input) {
    input.value = value;
    if (valueEl) valueEl.textContent = value;
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const pct = ((value - min) / (max - min)) * 100;
    input.style.setProperty('--range-fill', `${pct}%`);
  }
}

async function saveSettings() {
  const current = settingsStore.get();
  
  const getChecked = (id) => {
    const el = document.getElementById(id);
    return el ? el.checked : current[id.replace('setting-', '').replace(/-/g, '_')];
  };
  const getVal = (id) => {
    const el = document.getElementById(id);
    return el ? el.value.trim() : current[id.replace('setting-', '').replace(/-/g, '_')];
  };

  const newSettings = {
    ...current,
    api_url: getVal('setting-api-url') || current.api_url,
    apininjas_key: getVal('setting-apininjas-key'),
    prompt_token_limit: parseInt(getVal('setting-prompt-token-limit')) || current.prompt_token_limit,
    auto_prompt_token_limit: document.getElementById('btn-auto-context')?.classList.contains('active') ?? !!current.auto_prompt_token_limit,
    memory_enabled: getChecked('setting-memory'),
    auto_naming_enabled: getChecked('setting-auto-naming'),
    continuous_auto_naming_enabled: getChecked('setting-continuous-auto-naming'),
    example_messages_mode: getVal('setting-example-messages-mode') || 'chat',
    gemma4_support: getChecked('setting-gemma4-support'),
    change_gemma4_thinking_style: getChecked('setting-change-gemma4-thinking-style'),
    gemma4_google_thinking_preset: getChecked('setting-gemma4-google-thinking-preset'),
    selected_model_type: currentSelectedModelType,
    glm53_thinking_support: currentSelectedModelType === 'glm53',
    qwen4_thinking_support: currentSelectedModelType === 'qwen4',
    glm53_clear_thinking: getChecked('setting-glm53-clear-thinking'),
    global_tools_reasoning_effort: (() => {
      const containerId = currentSelectedModelType === 'qwen4' ? 'qwen4-effort-pills' : 'glm-effort-pills';
      const active = document.querySelector(`#${containerId} .glm-effort-pill.active`)?.dataset.level;
      return active || current.global_tools_reasoning_effort || (currentSelectedModelType === 'qwen4' ? 'xhigh' : 'max');
    })(),
    legacy_jinja_support: getChecked('setting-legacy-jinja-support'),
    jinja_adaptive_thinking: getChecked('setting-jinja-adaptive-thinking'),
    preserve_thinking: getChecked('setting-preserve-thinking'),
    genai_preserve_thinking: getChecked('setting-preserve-thinking'),
    fix_genai_cache_hit: getChecked('setting-fix-genai-cache-hit'),
    auto_translate: getChecked('setting-auto-translate'),
    translate_user_messages: getChecked('setting-translate-user'),
    italic_asterisks: getChecked('setting-italic-asterisks'),
    new_streaming_animation: getChecked('setting-new-streaming-animation'),
    advanced_animations_blur: getChecked('setting-advanced-animations-blur'),
    streaming_speed: parseFloat(document.getElementById('setting-streaming-speed')?.value || 45),
    ai_comments_enabled: getChecked('setting-ai-comments'),
    suggestions_enabled: getChecked('setting-suggestions-enabled'),
    target_language: getVal('setting-target-lang'),
    outgoing_target_language: getVal('setting-outgoing-lang'),
    suggestions_language: getVal('setting-suggestions-lang'),
    ai_comments_language: getVal('setting-ai-comments-lang'),
    summary_chunk_size: parseInt(getVal('setting-summary-chunk-size')) || 10,
    genai_response_length: getVal('setting-genai-response-length'),
    genai_speech_style: getVal('setting-genai-speech-style'),
    genai_emoji_preferences: getVal('setting-genai-emoji-preferences'),
    genai_assent: getVal('setting-genai-assent'),
    genai_duo_suggestions: getChecked('setting-genai-duo-suggestions'),
    genai_safe_mode: getChecked('setting-genai-safe-mode'),
    genai_viewimage_enabled: getChecked('setting-genai-viewimage-enabled'),
    genai_imagered_enabled: getChecked('setting-genai-imagered-enabled'),
    genai_faster_actions: getChecked('setting-genai-faster-actions'),
    game_prompt_presets: currentSettings.game_prompt_presets,
    active_game_prompt_preset_id: currentSettings.active_game_prompt_preset_id,
    game_system_prompt: getVal('setting-game-system-prompt') || 'You are a Game Master in an interactive text RPG.',
    game_response_length: getVal('setting-game-response-length') || 'default',
    font_size: parseInt(document.getElementById('setting-font-size')?.value || current.font_size),
    comfyui_enabled: getChecked('setting-comfyui-enabled'),
    comfyui_auto_chat: getChecked('setting-comfyui-auto-chat'),
    comfyui_auto_scale: getChecked('setting-comfyui-auto-scale'),
    comfyui_better_prompts: getChecked('setting-comfyui-better-prompts'),
    comfyui_reasoning_effort: getVal('setting-comfyui-reasoning-effort') || 'none',
    comfyui_url: getVal('setting-comfyui-url') || current.comfyui_url,
    comfyui_steps: parseInt(document.getElementById('setting-comfyui-steps')?.value || current.comfyui_steps),
    comfyui_cfg: parseFloat(document.getElementById('setting-comfyui-cfg')?.value || current.comfyui_cfg),
    comfyui_width: parseInt(document.getElementById('setting-comfyui-width')?.value || current.comfyui_width),
    comfyui_height: parseInt(document.getElementById('setting-comfyui-height')?.value || current.comfyui_height),
    comfyui_negative_prompt: getVal('setting-comfyui-neg-prompt') || current.comfyui_negative_prompt,
    comfyui_sampler: getVal('setting-comfyui-sampler') || current.comfyui_sampler,
    comfyui_scheduler: getVal('setting-comfyui-scheduler') || current.comfyui_scheduler,
    comfyui_unet_name: getVal('setting-comfyui-unet') || current.comfyui_unet_name,
    comfyui_clip_name: getVal('setting-comfyui-clip') || current.comfyui_clip_name,
    comfyui_vae_name: getVal('setting-comfyui-vae') || current.comfyui_vae_name,
    comfyui_loras: editingLoras
  };

  await settingsStore.save(newSettings);

  if (window.refreshThinkingEffortUI) window.refreshThinkingEffortUI();
  if (window.refreshGenAIThinkingEffortUI) window.refreshGenAIThinkingEffortUI();
  if (window.updateReasoningUI) window.updateReasoningUI();

  if (window.updateContextIndicator) {
    window.updateContextIndicator();
  }

  // Apply font size
  document.documentElement.style.setProperty('--text-base', `${newSettings.font_size / 16}rem`);

  applyGlobalSettingsStyles();

  showToast('Settings saved');
  checkConnection();
  // Sync image gen indicators after save
  if (window.syncImageGenIndicators) window.syncImageGenIndicators();
}

async function testConnection() {
  const urlEl = document.getElementById('setting-api-url');
  if (!urlEl) return;
  
  const url = urlEl.value.trim();
  const btn = document.getElementById('btn-test-connection');
  const groupEl = document.getElementById('group-api-url') || btn?.closest('.form-group') || btn?.parentElement;
  const existingResult = groupEl?.querySelector('.connection-result');
  if (existingResult) existingResult.remove();

  btn.textContent = 'Testing...';
  btn.disabled = true;

  const origSettings = settingsStore.get();
  settingsStore.update('api_url', url || origSettings.api_url);

  const resultEl = document.createElement('div');

  try {
    const connected = await api.checkConnection();
    if (connected) {
      const model = await api.getModel();
      resultEl.className = 'connection-result success';
      resultEl.textContent = `✓ Connected${model ? ` — Model: ${model}` : ''}`;
      if (document.getElementById('btn-auto-context')?.classList.contains('active')) {
        refreshAutoMaxContext(url || origSettings.api_url, true);
      }
    } else {
      resultEl.className = 'connection-result error';
      resultEl.textContent = '✗ Could not connect to server';
    }
  } catch (err) {
    resultEl.className = 'connection-result error';
    resultEl.textContent = `✗ Error: ${err.message}`;
  }

  settingsStore.update('api_url', origSettings.api_url);

  btn.textContent = 'Test Connection';
  btn.disabled = false;
  if (groupEl) groupEl.appendChild(resultEl);
}

function applyAutoContextUI(isAuto) {
  const input = document.getElementById('setting-prompt-token-limit');
  const btn = document.getElementById('btn-auto-context');
  if (input) {
    input.disabled = !!isAuto;
  }
  if (btn) {
    btn.classList.toggle('active', !!isAuto);
    btn.setAttribute('aria-pressed', isAuto ? 'true' : 'false');
  }
}

async function refreshAutoMaxContext(customUrl = null, silent = false) {
  const input = document.getElementById('setting-prompt-token-limit');
  const btn = document.getElementById('btn-auto-context');
  const urlInput = document.getElementById('setting-api-url');
  const targetUrl = (customUrl ?? urlInput?.value ?? settingsStore.get().api_url).trim();

  if (btn) {
    btn.disabled = true;
    btn.textContent = '...';
  }

  try {
    const detected = await api.detectMaxContextLength(targetUrl);
    if (typeof detected === 'number' && detected > 0) {
      // Only apply if auto mode is still active
      if (!btn || btn.classList.contains('active')) {
        if (input) input.value = detected;
        if (!silent) {
          showToast(`Max context detected: ${detected}`, 'success');
        }
      }
      return detected;
    }

    if (!silent) {
      applyAutoContextUI(false);
      showToast('Could not detect max context from server', 'error');
    }
    return null;
  } catch (err) {
    if (!silent) {
      applyAutoContextUI(false);
      showToast(`Error detecting context: ${err.message}`, 'error');
    }
    return null;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Auto';
    }
  }
}

async function toggleAutoMaxContext() {
  const btn = document.getElementById('btn-auto-context');
  const input = document.getElementById('setting-prompt-token-limit');
  if (!btn) return;

  const isCurrentlyAuto = btn.classList.contains('active');
  if (isCurrentlyAuto) {
    applyAutoContextUI(false);
    if (input) input.focus();
    return;
  }

  applyAutoContextUI(true);
  await refreshAutoMaxContext(null, false);
}

/* â”€â”€â”€ Custom Vibe Dropdown Logic â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

function initVibeDropdowns() {
  const dropdowns = document.querySelectorAll('.vibe-dropdown');
  
  dropdowns.forEach(dropdown => {
    const trigger = dropdown.querySelector('.vibe-dropdown-trigger');
    const menu = dropdown.querySelector('.vibe-dropdown-menu');
    const hiddenSelect = dropdown.querySelector('select');
    
    if (!trigger || !menu || !hiddenSelect) return;

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      // Close others
      document.querySelectorAll('.vibe-dropdown.open').forEach(d => {
        if (d !== dropdown) d.classList.remove('open');
      });
      dropdown.classList.toggle('open');
    });

    const items = menu.querySelectorAll('.vibe-dropdown-item');
    items.forEach(item => {
      item.addEventListener('click', () => {
        const val = item.dataset.value;
        const label = item.textContent;
        
        // Update trigger & select
        trigger.textContent = label;
        trigger.dataset.value = val;
        hiddenSelect.value = val;
        
        // Update selected class
        items.forEach(i => i.classList.remove('selected'));
        item.classList.add('selected');
        
        dropdown.classList.remove('open');
        
        // Dispatch change event to hidden select so other listeners work
        hiddenSelect.dispatchEvent(new Event('change'));
      });
    });
  });

  // Close when clicking outside
  document.addEventListener('click', () => {
    document.querySelectorAll('.vibe-dropdown.open').forEach(d => d.classList.remove('open'));
  });
}

function updateVibeDropdownTriggers() {
  const dropdowns = document.querySelectorAll('.vibe-dropdown');
  dropdowns.forEach(dropdown => {
    const trigger = dropdown.querySelector('.vibe-dropdown-trigger');
    const hiddenSelect = dropdown.querySelector('select');
    const menu = dropdown.querySelector('.vibe-dropdown-menu');
    
    if (trigger && hiddenSelect) {
      const currentVal = hiddenSelect.value;
      const matchingItem = Array.from(dropdown.querySelectorAll('.vibe-dropdown-item'))
        .find(i => i.dataset.value === currentVal);
      
      if (matchingItem) {
        trigger.textContent = matchingItem.textContent;
        trigger.dataset.value = currentVal;
        
        // Sync selected class in menu
        dropdown.querySelectorAll('.vibe-dropdown-item').forEach(i => {
          i.classList.toggle('selected', i === matchingItem);
        });
      }
    }
  });
}

function renderGamePresets() {
  const presetsList = document.getElementById('game-presets-list');
  if (!presetsList) return;
  presetsList.innerHTML = '';
  
  if (!currentSettings || !currentSettings.game_prompt_presets) return;

  currentSettings.game_prompt_presets.forEach(preset => {
    const item = document.createElement('div');
    item.className = `preset-item ${preset.id === editingGamePresetId ? 'active' : ''}`;
    item.dataset.id = preset.id;

    const isDefault = preset.id.startsWith('default-game-');

    item.innerHTML = `
      <span class="preset-item-name">${preset.name}</span>
      ${!isDefault ? `
        <button class="btn-delete-preset btn-icon" title="Delete preset" style="background: none; border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 4px;">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
          </svg>
        </button>
      ` : ''}
    `;

    item.addEventListener('click', (e) => {
      if (e.target.closest('.btn-delete-preset')) {
        deleteGamePreset(preset.id);
        return;
      }
      selectGamePreset(preset.id);
    });

    presetsList.appendChild(item);
  });
}

function selectGamePreset(id) {
  editingGamePresetId = id;
  if (currentSettings) {
    currentSettings.active_game_prompt_preset_id = id;
    const preset = currentSettings.game_prompt_presets.find(p => p.id === id);
    if (preset) {
      const nameInput = document.getElementById('setting-game-preset-name');
      const promptInput = document.getElementById('setting-game-system-prompt');
      if (nameInput) {
        nameInput.value = preset.name;
        nameInput.disabled = id.startsWith('default-game-');
      }
      if (promptInput) {
        promptInput.value = preset.content;
        promptInput.disabled = id.startsWith('default-game-');
      }
    }
  }
  renderGamePresets();
}

function createNewGamePreset() {
  if (!currentSettings) return;
  const id = 'custom-game-' + Date.now();
  const newPreset = {
    id,
    name: 'New GM Preset',
    content: "You are a Game Master in an interactive text RPG."
  };
  currentSettings.game_prompt_presets.push(newPreset);
  selectGamePreset(id);
}

function deleteGamePreset(id) {
  if (id.startsWith('default-game-') || !currentSettings) return;
  const confirmDel = confirm('Are you sure you want to delete this preset?');
  if (confirmDel) {
    currentSettings.game_prompt_presets = currentSettings.game_prompt_presets.filter(p => p.id !== id);
    if (editingGamePresetId === id) {
      selectGamePreset(currentSettings.game_prompt_presets[0].id);
    } else {
      renderGamePresets();
    }
  }
}

function updateEditingGamePreset() {
  if (!currentSettings) return;
  const nameInput = document.getElementById('setting-game-preset-name');
  const promptInput = document.getElementById('setting-game-system-prompt');
  const preset = currentSettings.game_prompt_presets.find(p => p.id === editingGamePresetId);
  if (preset && !editingGamePresetId.startsWith('default-game-')) {
    if (nameInput) preset.name = nameInput.value;
    if (promptInput) preset.content = promptInput.value;
    renderGamePresets(); // update names dynamically
  } else if (preset && editingGamePresetId.startsWith('default-game-')) {
    // Revert edits for default ones to avoid visual desync
    if (nameInput) nameInput.value = preset.name;
    if (promptInput) promptInput.value = preset.content;
  }
}

function initImageGenSettings() {
  // Slider listeners
  const stepsEl = document.getElementById('setting-comfyui-steps');
  const stepsVal = document.getElementById('comfyui-steps-val');
  if (stepsEl) {
    stepsEl.addEventListener('input', () => {
      if (stepsVal) stepsVal.textContent = stepsEl.value;
      const min = parseFloat(stepsEl.min);
      const max = parseFloat(stepsEl.max);
      const val = parseFloat(stepsEl.value);
      const pct = ((val - min) / (max - min)) * 100;
      stepsEl.style.setProperty('--range-fill', `${pct}%`);
    });
  }

  const cfgEl = document.getElementById('setting-comfyui-cfg');
  const cfgVal = document.getElementById('comfyui-cfg-val');
  if (cfgEl) {
    cfgEl.addEventListener('input', () => {
      if (cfgVal) cfgVal.textContent = parseFloat(cfgEl.value).toFixed(1);
      const min = parseFloat(cfgEl.min);
      const max = parseFloat(cfgEl.max);
      const val = parseFloat(cfgEl.value);
      const pct = ((val - min) / (max - min)) * 100;
      cfgEl.style.setProperty('--range-fill', `${pct}%`);
    });
  }

  // Resolution buttons listener
  const resButtons = document.querySelectorAll('.imagegen-res-btn');
  const wInput = document.getElementById('setting-comfyui-width');
  const hInput = document.getElementById('setting-comfyui-height');

  resButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const w = btn.dataset.w;
      const h = btn.dataset.h;
      if (wInput) wInput.value = w;
      if (hInput) hInput.value = h;
      _updateResolutionButtons(parseInt(w), parseInt(h));
    });
  });

  // Manual resolution inputs listener to sync buttons
  if (wInput) {
    wInput.addEventListener('input', () => {
      const w = parseInt(wInput.value) || 0;
      const h = parseInt(hInput?.value) || 0;
      _updateResolutionButtons(w, h);
    });
  }
  if (hInput) {
    hInput.addEventListener('input', () => {
      const w = parseInt(wInput?.value) || 0;
      const h = parseInt(hInput.value) || 0;
      _updateResolutionButtons(w, h);
    });
  }

  // ComfyUI Test connection button
  const btnTestComfy = document.getElementById('btn-test-comfyui');
  const comfyuiUrlInput = document.getElementById('setting-comfyui-url');
  const connectionResult = document.getElementById('comfyui-connection-result');

  if (btnTestComfy) {
    btnTestComfy.addEventListener('click', async () => {
      const url = comfyuiUrlInput ? comfyuiUrlInput.value.trim() : 'http://localhost:8188';
      btnTestComfy.textContent = 'Testing...';
      btnTestComfy.disabled = true;
      if (connectionResult) {
        connectionResult.className = '';
        connectionResult.textContent = '';
      }

      try {
        const isOk = await checkComfyUIConnection(url);
        if (isOk) {
          if (connectionResult) {
            connectionResult.className = 'connection-result success';
            connectionResult.style.color = 'var(--success)';
            connectionResult.textContent = 'âœ“ Connected successfully to ComfyUI!';
          }
          showToast('ComfyUI connected!');
        } else {
          if (connectionResult) {
            connectionResult.className = 'connection-result error';
            connectionResult.style.color = 'var(--error)';
            connectionResult.innerHTML = 'âœ— Connection failed. Is ComfyUI running?<br><span style="font-size:11px;opacity:0.8;display:block;margin-top:4px;">Note: You must start ComfyUI with CORS allowed. Add <strong>--enable-cors-header "*"</strong> to your startup command/bat file.</span>';
          }
          showToast('ComfyUI connection failed', 'error');
        }
      } catch (err) {
        if (connectionResult) {
          connectionResult.className = 'connection-result error';
          connectionResult.style.color = 'var(--error)';
          connectionResult.textContent = `âœ— Error: ${err.message}`;
        }
        showToast('Error testing connection', 'error');
      } finally {
        btnTestComfy.textContent = 'Test';
        btnTestComfy.disabled = false;
      }
    });
  }

  // ComfyUI Nodes Install handler â€” WAS Node Suite (Revised) by ltdrdata
  const btnInstallNodes = document.getElementById('btn-install-comfyui-nodes');
  const installResult = document.getElementById('comfyui-install-result');

  if (btnInstallNodes) {
    btnInstallNodes.addEventListener('click', async () => {
      const urlEl = document.getElementById('setting-comfyui-url');
      const url = urlEl ? urlEl.value.trim() : 'http://localhost:8188';
      const baseUrl = url.replace(/\/$/, '');

      btnInstallNodes.disabled = true;
      btnInstallNodes.textContent = 'Installing...';
      if (installResult) {
        installResult.className = '';
        installResult.style.color = 'var(--text-secondary)';
        installResult.textContent = 'Sending install request to ComfyUI Manager...';
      }

      // WAS Node Suite (Revised) â€” maintained fork by ltdrdata
      const WAS_REVISED_URL = 'https://github.com/ltdrdata/was-node-suite-comfyui';

      try {
        let response = await fetch(`${baseUrl}/customnode/install`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: WAS_REVISED_URL })
        }).catch(() => null);

        if (!response || !response.ok) {
          response = await fetch(`${baseUrl}/customnode/install`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ customnode_url: WAS_REVISED_URL })
          }).catch(() => null);
        }

        if (response && response.ok) {
          if (installResult) {
            installResult.style.color = 'var(--success)';
            installResult.innerHTML = 'âœ“ Install command sent! Check your ComfyUI console. <b>Restart ComfyUI</b> when finished.';
          }
          showToast('WAS Node Suite (Revised) install sent!');
        } else {
          throw new Error('ComfyUI Manager API not found or failed');
        }
      } catch (err) {
        console.error(err);
        if (installResult) {
          installResult.style.color = 'var(--error)';
          installResult.innerHTML = `âœ— Automatic install failed. Install <b>WAS Node Suite (Revised)</b> manually via ComfyUI Manager (<a href="https://github.com/ltdrdata/was-node-suite-comfyui" target="_blank" style="color:var(--accent-primary)">ltdrdata/was-node-suite-comfyui</a>).`;
        }
      } finally {
        btnInstallNodes.textContent = 'Install Nodes';
        btnInstallNodes.disabled = false;
      }
    });
  }

  // ComfyUI Save button handler
  const btnSaveComfy = document.getElementById('btn-save-imagegen-settings');
  if (btnSaveComfy) {
    btnSaveComfy.addEventListener('click', async () => {
      await saveSettings();
      closeWindow('modal-settings-imagegen');
    });
  }

  // --- Lora Logic ---
  const loraHeader = document.getElementById('setting-comfyui-lora-header');
  const loraContainer = document.getElementById('setting-comfyui-lora-container');
  const loraChevron = document.getElementById('setting-comfyui-lora-chevron');
  if (loraHeader && loraContainer && loraChevron) {
    loraHeader.addEventListener('click', () => {
      loraContainer.classList.toggle('hidden');
      if (loraContainer.classList.contains('hidden')) {
        loraChevron.style.transform = 'rotate(0deg)';
      } else {
        loraChevron.style.transform = 'rotate(180deg)';
      }
    });
  }

  const btnAddLora = document.getElementById('btn-add-comfyui-lora');
  const inputLora = document.getElementById('setting-comfyui-lora-input');
  if (btnAddLora && inputLora) {
    btnAddLora.addEventListener('click', () => {
      const name = inputLora.value.trim();
      if (!name) return;
      if (editingLoras.some(l => l.name === name)) {
        showToast('Lora already exists', 'warning');
        return;
      }
      editingLoras.push({
        name: name,
        enabled: true,
        strength: 1.0,
        force: false,
        comment: ''
      });
      inputLora.value = '';
      _persistLoras();
      renderLorasList();
      setTimeout(() => {
        const container = document.getElementById('comfyui-loras-list');
        if (container) {
          container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
        }
      }, 50);
    });
    inputLora.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') btnAddLora.click();
    });
  }
}

/** Persist current editingLoras to settingsStore immediately */
function _persistLoras() {
  const current = settingsStore.get();
  settingsStore.save({ ...current, comfyui_loras: editingLoras });
}

export function renderLorasList() {
  const container = document.getElementById('comfyui-loras-list');
  if (!container) return;
  container.innerHTML = '';
  
  if (editingLoras.length === 0) {
    const emptyMsg = document.createElement('div');
    emptyMsg.style.cssText = 'text-align:center;padding:16px 8px;color:var(--text-tertiary);font-size:12px;';
    emptyMsg.textContent = 'No Loras added yet. Type a name above and click Add.';
    container.appendChild(emptyMsg);
    return;
  }
  
  editingLoras.forEach((lora, index) => {
    const item = document.createElement('div');
    item.className = `lora-item ${lora.enabled ? 'enabled' : ''}`;
    
    // â”€â”€ Header â”€â”€
    const header = document.createElement('div');
    header.className = 'lora-item-header';
    
    // Left side: toggle + name
    const leftHeader = document.createElement('div');
    leftHeader.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;flex:1;';
    
    // Small toggle switch for enabled
    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'toggle-switch tiny';
    toggleLabel.style.cssText = 'flex-shrink:0;cursor:pointer;';
    const toggleInput = document.createElement('input');
    toggleInput.type = 'checkbox';
    toggleInput.checked = lora.enabled;
    toggleInput.addEventListener('click', (e) => {
      e.stopPropagation();
      editingLoras[index].enabled = toggleInput.checked;
      _persistLoras();
      renderLorasList();
    });
    const toggleSlider = document.createElement('span');
    toggleSlider.className = 'toggle-slider';
    toggleLabel.appendChild(toggleInput);
    toggleLabel.appendChild(toggleSlider);
    
    const title = document.createElement('span');
    title.textContent = lora.name;
    title.style.cssText = `font-weight:500;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${lora.enabled ? 'var(--text-primary)' : 'var(--text-tertiary)'};`;
    
    leftHeader.appendChild(toggleLabel);
    leftHeader.appendChild(title);
    
    // Right side: strength badge + force indicator + delete
    const rightHeader = document.createElement('div');
    rightHeader.style.cssText = 'display:flex;align-items:center;gap:6px;flex-shrink:0;';
    
    if (lora.force) {
      const forceBadge = document.createElement('span');
      forceBadge.textContent = 'FORCE';
      forceBadge.style.cssText = 'font-size:9px;font-weight:700;letter-spacing:0.05em;color:var(--warning);background:rgba(234,179,8,0.12);padding:2px 5px;border-radius:3px;';
      rightHeader.appendChild(forceBadge);
    }
    
    const strengthBadge = document.createElement('span');
    strengthBadge.textContent = lora.strength.toFixed(1);
    strengthBadge.style.cssText = 'font-size:11px;font-weight:600;color:var(--accent-primary);background:rgba(14,165,233,0.1);padding:2px 6px;border-radius:4px;font-variant-numeric:tabular-nums;min-width:28px;text-align:center;';
    
    const btnDel = document.createElement('button');
    btnDel.className = 'lora-btn-delete';
    btnDel.title = 'Delete Lora';
    btnDel.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
    btnDel.addEventListener('click', (e) => {
      e.stopPropagation();
      editingLoras.splice(index, 1);
      _persistLoras();
      renderLorasList();
    });
    
    rightHeader.appendChild(strengthBadge);
    rightHeader.appendChild(btnDel);
    
    header.appendChild(leftHeader);
    header.appendChild(rightHeader);
    item.appendChild(header);
    
    // â”€â”€ Collapsible Details â”€â”€
    const details = document.createElement('div');
    details.className = 'lora-item-details hidden';
    
    header.addEventListener('click', () => {
      details.classList.toggle('hidden');
      if (!details.classList.contains('hidden')) {
        setTimeout(() => {
          item.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 50);
      }
    });
    
    // Strength slider row
    const sliderRow = document.createElement('div');
    sliderRow.className = 'lora-slider-row';
    
    const sliderLabel = document.createElement('label');
    sliderLabel.textContent = 'Strength';
    
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '-4';
    slider.max = '4';
    slider.step = '0.1';
    slider.value = lora.strength;
    slider.className = 'lora-slider';
    
    const sliderValue = document.createElement('span');
    sliderValue.className = 'lora-slider-value';
    sliderValue.textContent = lora.strength.toFixed(1);
    
    slider.addEventListener('input', () => {
      const val = parseFloat(slider.value);
      editingLoras[index].strength = val;
      sliderValue.textContent = val.toFixed(1);
      strengthBadge.textContent = val.toFixed(1);
    });
    slider.addEventListener('change', () => {
      _persistLoras();
    });
    
    sliderRow.appendChild(sliderLabel);
    sliderRow.appendChild(slider);
    sliderRow.appendChild(sliderValue);
    details.appendChild(sliderRow);
    
    // Force Lora checkbox
    const forceRow = document.createElement('div');
    forceRow.className = 'lora-force-row';
    const forceCheck = document.createElement('input');
    forceCheck.type = 'checkbox';
    forceCheck.checked = !!lora.force;
    forceCheck.id = `lora-force-${index}`;
    forceCheck.addEventListener('change', () => {
      editingLoras[index].force = forceCheck.checked;
      _persistLoras();
      renderLorasList();
    });
    const forceLabel = document.createElement('label');
    forceLabel.htmlFor = `lora-force-${index}`;
    forceLabel.textContent = 'Force Lora (always applied, AI cannot control)';
    forceRow.appendChild(forceCheck);
    forceRow.appendChild(forceLabel);
    details.appendChild(forceRow);
    
    // Comment textarea
    const commentArea = document.createElement('textarea');
    commentArea.placeholder = 'Comment for AI â€” describe what this Lora does (e.g. "makes images look like watercolor paintings")';
    commentArea.value = lora.comment || '';
    commentArea.rows = 2;
    commentArea.style.cssText = 'width:100%;padding:8px 10px;background:var(--bg-secondary);border:1px solid var(--border-light);border-radius:6px;color:var(--text-primary);font-size:13px;resize:vertical;font-family:inherit;';
    commentArea.addEventListener('change', () => {
      editingLoras[index].comment = commentArea.value;
      _persistLoras();
    });
    details.appendChild(commentArea);
    
    item.appendChild(details);
    container.appendChild(item);
  });
}

function _updateResolutionButtons(w, h) {
  const resButtons = document.querySelectorAll('.imagegen-res-btn');
  resButtons.forEach(btn => {
    const btnW = parseInt(btn.dataset.w);
    const btnH = parseInt(btn.dataset.h);
    if (btnW === w && btnH === h) {
      btn.classList.remove('btn-secondary');
      btn.classList.add('btn-primary');
    } else {
      btn.classList.remove('btn-primary');
      btn.classList.add('btn-secondary');
    }
  });
}

/* â”€â”€ Local Network Sync UI â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

function initLocalNetworkSection() {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) return; // Only in Tauri

  // â”€â”€ Elements â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const hostIpEl        = document.getElementById('local-net-host-ip');
  const keySection      = document.getElementById('local-net-key-section');
  const keyDisplay      = document.getElementById('local-net-key-display');
  const btnCopyKey      = document.getElementById('btn-copy-host-key');
  const hostStatusText  = document.getElementById('local-net-host-status-text');
  const btnStartHosting = document.getElementById('btn-start-hosting');
  const btnStopHosting  = document.getElementById('btn-stop-hosting');
  const hostCard        = document.getElementById('local-net-host-card');
  const devicesSection  = document.getElementById('local-net-devices-section');
  const devicesList     = document.getElementById('local-net-devices-list');

  const discoveryArea   = document.getElementById('local-net-discovery-area');
  const discoveryChips  = document.getElementById('local-net-discovery-chips');
  const hostAddrInput   = document.getElementById('local-net-host-addr');
  const clientKeyInput  = document.getElementById('local-net-client-key');
  const connectActions  = document.getElementById('local-net-connect-actions');
  const connectedActions= document.getElementById('local-net-connected-actions');
  const clientStatusText= document.getElementById('local-net-client-status-text');
  const btnDiscover     = document.getElementById('btn-discover-hosts');
  const btnConnect      = document.getElementById('btn-connect-to-host');
  const btnSyncNow      = document.getElementById('btn-sync-now');
  const btnDisconnect   = document.getElementById('btn-disconnect-host');
  const syncStatus      = document.getElementById('local-net-sync-status');
  const clientCard      = document.getElementById('local-net-client-card');

  if (!btnStartHosting) return; // HTML not present

  // â”€â”€ Helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  function setSyncStatus(msg, cls = '') {
    if (!syncStatus) return;
    syncStatus.textContent = msg;
    syncStatus.className = 'sync-status-line' + (cls ? ' ' + cls : '');
  }

  let _devicesInterval = null;

  async function refreshDevicesList() {
    if (!devicesList) return;
    try {
      const devices = await invoke('get_allowed_devices');
      if (devices && devices.length > 0) {
        devicesList.innerHTML = '';
        devices.forEach(d => {
          const item = document.createElement('div');
          item.className = 'local-net-device-item';
          
          const lastSeenDate = new Date(d.last_seen);
          const lastSeenStr = isNaN(lastSeenDate.getTime()) ? 'never' : lastSeenDate.toLocaleTimeString();

          item.innerHTML = `
            <div class="device-info">
              <span class="device-name" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</span>
              <span class="device-meta">IP: ${d.ip || 'â€”'} Â· Last seen: ${lastSeenStr}</span>
            </div>
            <div class="device-actions">
              <label class="device-toggle-label">
                <input type="checkbox" class="device-allow-checkbox" ${d.allowed_without_key ? 'checked' : ''} />
                <span>Allow without key</span>
              </label>
              <button class="btn-device-remove" title="Remove device">ðŸ—‘ï¸</button>
            </div>
          `;
          
          // Toggle auth status
          const checkbox = item.querySelector('.device-allow-checkbox');
          checkbox.addEventListener('change', async (e) => {
            try {
              await invoke('set_device_auth_status', { id: d.id, allowed_without_key: e.target.checked });
              showToast(`Device authorization updated.`);
            } catch (err) {
              showToast(`Failed to update device authorization: ${err}`, 'error');
              e.target.checked = !e.target.checked; // Revert
            }
          });

          // Remove device
          const removeBtn = item.querySelector('.btn-device-remove');
          removeBtn.addEventListener('click', async () => {
            if (confirm(`Are you sure you want to remove device "${d.name}"?`)) {
              try {
                await invoke('remove_allowed_device', { id: d.id });
                showToast(`Device removed.`);
                refreshDevicesList();
              } catch (err) {
                showToast(`Failed to remove device: ${err}`, 'error');
              }
            }
          });

          devicesList.appendChild(item);
        });
      } else {
        devicesList.innerHTML = '<div class="local-net-no-devices">No devices connected yet.</div>';
      }
    } catch (e) {
      console.warn('Failed to load allowed devices:', e);
    }
  }

  function updateHostUI(status) {
    if (!status) return;
    if (status.local_ip && hostIpEl) hostIpEl.textContent = status.local_ip;
    if (status.running) {
      // Hosting active
      if (keySection) keySection.style.display = '';
      if (devicesSection) devicesSection.style.display = 'block';
      // Show key without the copy button text
      const key = status.key || '????????';
      if (keyDisplay) {
        keyDisplay.childNodes[0].textContent = key + ' ';
      }
      if (hostStatusText) {
        const n = status.client_count || 0;
        hostStatusText.textContent = `Hosting Â· ${n} client${n !== 1 ? 's' : ''} connected`;
      }
      if (btnStartHosting) btnStartHosting.style.display = 'none';
      if (btnStopHosting)  btnStopHosting.style.display = '';
      if (hostCard) hostCard.classList.add('active');

      if (!_devicesInterval) {
        refreshDevicesList();
        _devicesInterval = setInterval(refreshDevicesList, 3000);
      }
    } else {
      if (keySection) keySection.style.display = 'none';
      if (devicesSection) devicesSection.style.display = 'none';
      if (btnStartHosting) btnStartHosting.style.display = '';
      if (btnStopHosting)  btnStopHosting.style.display = 'none';
      if (hostCard) hostCard.classList.remove('active');

      if (_devicesInterval) {
        clearInterval(_devicesInterval);
        _devicesInterval = null;
      }
    }
  }

  function updateClientUI() {
    if (localSyncService.isClientMode) {
      if (connectActions)   connectActions.style.display = 'none';
      if (connectedActions) connectedActions.style.display = '';
      if (clientCard) clientCard.classList.add('active');
      if (clientStatusText) {
        clientStatusText.textContent = `Connected to ${localSyncService.hostBaseUrl}`;
      }
    } else {
      if (connectActions)   connectActions.style.display = '';
      if (connectedActions) connectedActions.style.display = 'none';
      if (clientCard) clientCard.classList.remove('active');
    }
  }

  // â”€â”€ Restore persisted connection state â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const persisted = localSyncService.loadPersisted();
  if (persisted.ip && persisted.key) {
    if (hostAddrInput) hostAddrInput.value = `${persisted.ip}:${persisted.port}`;
    if (clientKeyInput) clientKeyInput.value = persisted.key;
  }
  if (localSyncService.isClientMode) updateClientUI();

  // â”€â”€ Start status polling â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  localSyncService.startStatusPolling((status) => {
    updateHostUI(status);
  });

  // Also get initial host IP even if not hosting
  invoke('get_host_server_status').then(s => {
    if (s && s.local_ip && hostIpEl) hostIpEl.textContent = s.local_ip;
    updateHostUI(s);
  }).catch(() => {});

  // â”€â”€ HOST: Start Hosting â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (btnStartHosting) {
    btnStartHosting.addEventListener('click', async () => {
      btnStartHosting.disabled = true;
      btnStartHosting.textContent = 'â³ Startingâ€¦';
      try {
        const result = await invoke('start_host_server');
        updateHostUI({ running: true, ...result, client_count: 0 });
        showToast('ðŸŒ Hosting started! Share the key with other devices.');
      } catch (err) {
        showToast(`âŒ Failed to start server: ${err}`, 'error');
      } finally {
        btnStartHosting.disabled = false;
        btnStartHosting.textContent = 'â–¶ Start Hosting';
      }
    });
  }

  // â”€â”€ HOST: Stop Hosting â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (btnStopHosting) {
    btnStopHosting.addEventListener('click', async () => {
      try {
        await invoke('stop_host_server');
        updateHostUI({ running: false });
        showToast('Hosting stopped.');
      } catch { /* ignore */ }
    });
  }

  // â”€â”€ HOST: Copy Key â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (btnCopyKey) {
    btnCopyKey.addEventListener('click', async () => {
      const status = await invoke('get_host_server_status').catch(() => null);
      if (status?.key) {
        try {
          await navigator.clipboard.writeText(status.key);
          showToast('Key copied to clipboard!');
        } catch {
          showToast('Copy failed â€” select and copy manually.');
        }
      }
    });
  }

  // â”€â”€ CLIENT: Auto-Discover â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (btnDiscover) {
    btnDiscover.addEventListener('click', async () => {
      btnDiscover.disabled = true;
      btnDiscover.textContent = 'â³ Scanningâ€¦';
      setSyncStatus('Scanning local network (4s)â€¦', 'loading');
      discoveryArea.style.display = 'none';
      discoveryChips.innerHTML = '';

      try {
        const hosts = await invoke('discover_hosts');
        if (hosts && hosts.length > 0) {
          discoveryArea.style.display = '';
          hosts.forEach(h => {
            const chip = document.createElement('button');
            chip.className = 'discovery-chip';
            chip.textContent = `${h.host_name} (${h.ip})`;
            chip.addEventListener('click', () => {
              if (hostAddrInput) hostAddrInput.value = `${h.ip}:${h.port}`;
            });
            discoveryChips.appendChild(chip);
          });
          setSyncStatus(`Found ${hosts.length} host${hosts.length > 1 ? 's' : ''} â€” click to auto-fill`, 'success');
        } else {
          setSyncStatus('No hosts found. Make sure the host PC is running the app with Hosting active.', 'error');
        }
      } catch (err) {
        setSyncStatus(`Discovery error: ${err}`, 'error');
      } finally {
        btnDiscover.disabled = false;
        btnDiscover.textContent = 'ðŸ” Discover';
      }
    });
  }

  // â”€â”€ CLIENT: Connect â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (btnConnect) {
    btnConnect.addEventListener('click', async () => {
      const addrRaw = (hostAddrInput?.value || '').trim();
      const key = (clientKeyInput?.value || '').trim().toUpperCase();
      if (!addrRaw) {
        setSyncStatus('Please enter host address.', 'error');
        return;
      }

      // Parse IP:port
      const parts = addrRaw.split(':');
      const ip   = parts[0].trim();
      const port = parseInt(parts[1] || '8765', 10);

      btnConnect.disabled = true;
      btnConnect.textContent = 'â³ Connectingâ€¦';
      setSyncStatus('Connectingâ€¦', 'loading');

      const result = await localSyncService.connectToHost(ip, port, key);
      if (result.ok) {
        setSyncStatus('âœ“ Connected! Click "Sync Now" to import host data.', 'success');
        updateClientUI();
        showToast('ðŸ”— Connected to host via local network!');
      } else if (result.status === 'pending') {
        setSyncStatus('â³ Approval required. Please authorize this device under "Paired / Pending Devices" on the Host PC settings.', 'loading');
      } else {
        setSyncStatus(`âœ— ${result.error}`, 'error');
      }

      btnConnect.disabled = false;
      btnConnect.textContent = 'ðŸ”— Connect';
    });
  }

  // â”€â”€ CLIENT: Sync Now â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (btnSyncNow) {
    btnSyncNow.addEventListener('click', async () => {
      btnSyncNow.disabled = true;
      btnSyncNow.textContent = 'â³ Syncingâ€¦';
      setSyncStatus('Fetching data from hostâ€¦', 'loading');

      const result = await localSyncService.syncFromHost();
      if (result.ok) {
        setSyncStatus('âœ“ Sync complete! Refresh app to see all data.', 'success');
        showToast('â†» Sync complete!');
        // Trigger app refresh
        window.dispatchEvent(new CustomEvent('local-sync-applied'));
      } else {
        setSyncStatus(`âœ— Sync failed: ${result.error}`, 'error');
      }

      btnSyncNow.disabled = false;
      btnSyncNow.textContent = 'â†» Sync Now';
    });
  }

  // â”€â”€ CLIENT: Disconnect â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (btnDisconnect) {
    btnDisconnect.addEventListener('click', () => {
      localSyncService.disconnectFromHost();
      localSyncService.clearPersisted();
      updateClientUI();
      setSyncStatus('Disconnected. Using direct LLM connection.', '');
      showToast('ðŸ”Œ Disconnected from host.');
      if (hostAddrInput) hostAddrInput.value = '';
      if (clientKeyInput) clientKeyInput.value = '';
    });
  }
}

