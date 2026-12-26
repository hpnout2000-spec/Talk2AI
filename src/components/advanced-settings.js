/* ════════════════════════════════════════════════════════════════════
   Advanced Settings Component — System Prompt & Generation
   ════════════════════════════════════════════════════════════════════ */

import { settingsStore, DEFAULT_GENERATION_PRESETS, DEFAULT_INSTRUCT_TEMPLATES, DEFAULT_CONTEXT_TEMPLATES } from '../services/settings-store.js';
import { DEFAULT_DICE_SYSTEM_PROMPT, clampDiceMaxSides } from '../utils/dice.js';
import { showToast, showConfirm, closeModal, openWindow, closeWindow } from '../main.js';

let modal;
let btnClose;
let btnSave;
let navItems;
let tabContents;
let presetsList;
let presetNameInput;
let presetContentInput;
let btnAddPreset;
let aiCommentsPromptInput;
let dicePromptInput;
let dicePromptEnabledToggle;
let diceMaxSidesRange;
let diceMaxSidesValueLabel;

let currentSettings;
let editingPresetId = null;
let currentGenAIPresetMode = 'none';
let isGenAIPresetSync = true;
let currentGenerationPresetMode = 'none';
let isGenerationPresetSync = true;
function clonePresetSettings(preset) {
  if (!preset) return {};
  const clone = JSON.parse(JSON.stringify(preset));
  delete clone.thinking_settings;
  delete clone.is_sync;
  delete clone.preset_mode;
  delete clone.id;
  delete clone.name;
  return clone;
}

function updateGenerationPresetModeUI() {
  const btnNone = document.getElementById('btn-generation-preset-mode-none');
  const btnThinking = document.getElementById('btn-generation-preset-mode-thinking');
  const btnSync = document.getElementById('btn-generation-preset-mode-sync');
  const togglesContainer = document.getElementById('generation-preset-mode-toggles');
  
  if (!btnNone || !btnThinking || !btnSync) return;
  
  if (isGenerationPresetSync) {
    btnSync.classList.add('active');
    if (togglesContainer) togglesContainer.classList.add('disabled');
  } else {
    btnSync.classList.remove('active');
    if (togglesContainer) togglesContainer.classList.remove('disabled');
  }
  
  if (currentGenerationPresetMode === 'none') {
    btnNone.classList.add('active');
    btnThinking.classList.remove('active');
  } else {
    btnThinking.classList.add('active');
    btnNone.classList.remove('active');
  }
}

function updateGenAIPresetModeUI() {
  const btnNone = document.getElementById('btn-preset-mode-none') || document.getElementById('btn-genai-preset-mode-none');
  const btnThinking = document.getElementById('btn-preset-mode-thinking') || document.getElementById('btn-genai-preset-mode-thinking');
  const btnSync = document.getElementById('btn-preset-mode-sync') || document.getElementById('btn-genai-preset-mode-sync');
  const togglesContainer = document.getElementById('preset-mode-toggles') || document.getElementById('genai-preset-mode-toggles');
  
  if (!btnNone || !btnThinking || !btnSync) return;
  
  if (isGenAIPresetSync) {
    btnSync.classList.add('active');
    if (togglesContainer) togglesContainer.classList.add('disabled');
  } else {
    btnSync.classList.remove('active');
    if (togglesContainer) togglesContainer.classList.remove('disabled');
  }
  
  if (currentGenAIPresetMode === 'none') {
    btnNone.classList.add('active');
    btnThinking.classList.remove('active');
  } else {
    btnThinking.classList.add('active');
    btnNone.classList.remove('active');
  }
}

function updateAllToggleVisualStates() {
  document.querySelectorAll('.sampler-control-row .toggle-switch input[type="checkbox"]').forEach(cb => {
    const row = cb.closest('.sampler-control-row');
    if (row) {
      if (cb.checked) {
        row.classList.remove('is-disabled');
      } else {
        row.classList.add('is-disabled');
      }
    }
  });
  updateJailbreakModeHints();
}

function updateJailbreakModeHints() {
  [false, true].forEach(isGenAI => {
    const prefix = isGenAI ? 'genai-' : '';
    const toggle = document.getElementById(`adv-setting-${prefix}jailbreak-always`);
    const hint = document.getElementById(`adv-${prefix}jailbreak-mode-hint`);
    if (!hint) return;

    const isAlways = !!toggle?.checked;
    hint.textContent = isAlways
      ? 'On — applied to every message. Type /jailbreakoff in chat to skip it once.'
      : 'Off — applied only when you type /jailbreak in chat.';
    hint.classList.toggle('is-jailbreak-active', isAlways);
  });
}

export function initAdvancedSettings() {
  modal = document.getElementById('advanced-settings-modal');
  btnClose = modal.querySelector('.btn-close-advanced');
  btnSave = document.getElementById('btn-save-advanced');
  navItems = modal.querySelectorAll('.nav-item');
  tabContents = modal.querySelectorAll('.tab-content');
  presetsList = document.getElementById('presets-list');
  presetNameInput = document.getElementById('preset-name');
  presetContentInput = document.getElementById('preset-content');
  btnAddPreset = document.getElementById('btn-add-preset');
  aiCommentsPromptInput = document.getElementById('adv-ai-comments-prompt');
  dicePromptInput = document.getElementById('adv-dice-system-prompt');
  dicePromptEnabledToggle = document.getElementById('adv-setting-dice-prompt-enabled');
  diceMaxSidesRange = document.getElementById('adv-setting-dice-max-sides');
  diceMaxSidesValueLabel = document.getElementById('adv-dice-max-sides-value');

  // Listen for open event
  window.addEventListener('open-advanced-settings', openModal);

  btnClose.addEventListener('click', () => closeWindow(modal));
  btnSave.addEventListener('click', saveAll);

  // Preset JSON Importer
  const btnImportJson = document.getElementById('btn-import-advanced-json');
  const inputImportJson = document.getElementById('input-import-advanced-json');
  if (btnImportJson && inputImportJson) {
    btnImportJson.addEventListener('click', () => {
      inputImportJson.value = '';
      inputImportJson.click();
    });
    inputImportJson.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      await handleImportPresetFile(file);
    });
  }

  // Tab switching
  navItems.forEach(item => {
    item.addEventListener('click', () => {
      const tabId = item.dataset.tab;
      
      if (tabId === 'ai-comments' && !settingsStore.get().ai_comments_enabled) {
        import('../main.js').then(({ showCustomConfirm }) => {
          showCustomConfirm('AI Comments Disabled', 'AI Comments are currently disabled. Would you like to enable them?', ['Cancel', 'Go to Settings', 'Enable']).then(async res => {
            if (res === 'Enable') {
              await settingsStore.save({ ...settingsStore.get(), ai_comments_enabled: true });
              item.style.opacity = '1';
              // Update toggle in general settings if open
              const toggle = document.getElementById('setting-ai-comments');
              if (toggle) toggle.checked = true;
              switchToTab(tabId);
            } else if (res === 'Go to Settings') {
              import('../main.js').then(({ closeModal }) => {
                closeModal(modal);
                document.getElementById('btn-settings').click();
              });
            }
          });
        });
        return;
      }
      
      switchToTab(tabId);
    });
  });

  function switchToTab(tabId) {
    navItems.forEach(nav => nav.classList.remove('active'));
    tabContents.forEach(tab => tab.classList.remove('active'));
    const activeNav = document.querySelector(`.nav-item[data-tab="${tabId}"]`);
    if (activeNav) activeNav.classList.add('active');
    const activeTab = document.getElementById(`tab-${tabId}`);
    if (activeTab) activeTab.classList.add('active');
  }

  // System Prompt Preset management
  btnAddPreset.addEventListener('click', createNewPreset);

  // Generation setting sync
  setupRangeInput('adv-setting-max-tokens', 'adv-max-tokens-value', false);
  setupRangeInput('adv-setting-temperature', 'adv-temperature-value', false);
  setupRangeInput('adv-setting-top-p', 'adv-top-p-value', false);
  setupRangeInput('adv-setting-top-k', 'adv-top-k-value', false);
  setupRangeInput('adv-setting-rep-penalty', 'adv-rep-penalty-value', false);
  setupRangeInput('adv-setting-smoothing-factor', 'adv-smoothing-factor-value', false);
  setupRangeInput('adv-setting-min-p', 'adv-min-p-value', false);
  setupRangeInput('adv-setting-adaptive-target', 'adv-adaptive-target-value', false);
  setupRangeInput('adv-setting-adaptive-decay', 'adv-adaptive-decay-value', false);
  setupRangeInput('adv-setting-presence-penalty', 'adv-presence-penalty-value', false);
  setupRangeInput('adv-setting-dry-multiplier', 'adv-dry-multiplier-value', false);
  setupRangeInput('adv-setting-dry-base', 'adv-dry-base-value', false);
  setupRangeInput('adv-setting-dry-allowed-length', 'adv-dry-allowed-length-value', false);

  // GenAI Generation setting sync
  setupRangeInput('adv-setting-genai-max-tokens', 'adv-genai-max-tokens-value', true);
  setupRangeInput('adv-setting-genai-temperature', 'adv-genai-temperature-value', true);
  setupRangeInput('adv-setting-genai-top-p', 'adv-genai-top-p-value', true);
  setupRangeInput('adv-setting-genai-top-k', 'adv-genai-top-k-value', true);
  setupRangeInput('adv-setting-genai-rep-penalty', 'adv-genai-rep-penalty-value', true);
  setupRangeInput('adv-setting-genai-smoothing-factor', 'adv-genai-smoothing-factor-value', true);
  setupRangeInput('adv-setting-genai-min-p', 'adv-genai-min-p-value', true);
  setupRangeInput('adv-setting-genai-adaptive-target', 'adv-genai-adaptive-target-value', true);
  setupRangeInput('adv-setting-genai-adaptive-decay', 'adv-genai-adaptive-decay-value', true);
  setupRangeInput('adv-setting-genai-presence-penalty', 'adv-genai-presence-penalty-value', true);
  setupRangeInput('adv-setting-genai-dry-multiplier', 'adv-genai-dry-multiplier-value', true);
  setupRangeInput('adv-setting-genai-dry-base', 'adv-genai-dry-base-value', true);
  // Extended Sampler range inputs (Generation)
  setupRangeInput('adv-setting-typical-p', 'adv-typical-p-value', false);
  setupRangeInput('adv-setting-frequency-penalty', 'adv-frequency-penalty-value', false);
  setupRangeInput('adv-setting-top-a', 'adv-top-a-value', false);
  setupRangeInput('adv-setting-tfs', 'adv-tfs-value', false);
  setupRangeInput('adv-setting-mirostat-tau', 'adv-mirostat-tau-value', false);
  setupRangeInput('adv-setting-mirostat-eta', 'adv-mirostat-eta-value', false);
  setupRangeInput('adv-setting-xtc-threshold', 'adv-xtc-threshold-value', false);
  setupRangeInput('adv-setting-xtc-probability', 'adv-xtc-probability-value', false);
  setupRangeInput('adv-setting-dynatemp-min', 'adv-dynatemp-min-value', false);
  setupRangeInput('adv-setting-dynatemp-max', 'adv-dynatemp-max-value', false);
  setupRangeInput('adv-setting-dynatemp-range', 'adv-dynatemp-range-value', false);
  setupRangeInput('adv-setting-dynatemp-exponent', 'adv-dynatemp-exponent-value', false);
  setupRangeInput('adv-setting-thinking-temperature', 'adv-thinking-temperature-value', false);
  setupRangeInput('adv-setting-answer-temperature', 'adv-answer-temperature-value', false);
  setupRangeInput('adv-setting-top-n-sigma', 'adv-top-n-sigma-value', false);
  setupRangeInput('adv-setting-rep-pen-range', 'adv-rep-pen-range-value', false);
  setupRangeInput('adv-setting-rep-pen-slope', 'adv-rep-pen-slope-value', false);
  setupRangeInput('adv-setting-min-tokens', 'adv-min-tokens-value', false);
  setupRangeInput('adv-setting-guidance-scale', 'adv-guidance-scale-value', false);

  // Extended Sampler range inputs (GenAI)
  setupRangeInput('adv-setting-genai-typical-p', 'adv-genai-typical-p-value', true);
  setupRangeInput('adv-setting-genai-frequency-penalty', 'adv-genai-frequency-penalty-value', true);
  setupRangeInput('adv-setting-genai-top-a', 'adv-genai-top-a-value', true);
  setupRangeInput('adv-setting-genai-tfs', 'adv-genai-tfs-value', true);
  setupRangeInput('adv-setting-genai-mirostat-tau', 'adv-genai-mirostat-tau-value', true);
  setupRangeInput('adv-setting-genai-mirostat-eta', 'adv-genai-mirostat-eta-value', true);
  setupRangeInput('adv-setting-genai-xtc-threshold', 'adv-genai-xtc-threshold-value', true);
  setupRangeInput('adv-setting-genai-xtc-probability', 'adv-genai-xtc-probability-value', true);
  setupRangeInput('adv-setting-genai-dynatemp-min', 'adv-genai-dynatemp-min-value', true);
  setupRangeInput('adv-setting-genai-dynatemp-max', 'adv-genai-dynatemp-max-value', true);
  setupRangeInput('adv-setting-genai-dynatemp-range', 'adv-genai-dynatemp-range-value', true);
  setupRangeInput('adv-setting-genai-dynatemp-exponent', 'adv-genai-dynatemp-exponent-value', true);
  setupRangeInput('adv-setting-genai-thinking-temperature', 'adv-genai-thinking-temperature-value', true);
  setupRangeInput('adv-setting-genai-answer-temperature', 'adv-genai-answer-temperature-value', true);
  setupRangeInput('adv-setting-genai-top-n-sigma', 'adv-genai-top-n-sigma-value', true);
  setupRangeInput('adv-setting-genai-rep-pen-range', 'adv-genai-rep-pen-range-value', true);
  setupRangeInput('adv-setting-genai-rep-pen-slope', 'adv-genai-rep-pen-slope-value', true);
  setupRangeInput('adv-setting-genai-min-tokens', 'adv-genai-min-tokens-value', true);
  setupRangeInput('adv-setting-genai-guidance-scale', 'adv-genai-guidance-scale-value', true);

  // Collapsible Sampler Group Toggles (Generation)
  const setupGroupToggle = (toggleId, controlsId) => {
    document.getElementById(toggleId)?.addEventListener('change', (e) => {
      const ctrls = document.getElementById(controlsId);
      if (ctrls) ctrls.style.display = e.target.checked ? 'flex' : 'none';
    });
  };
  setupGroupToggle('adv-setting-mirostat-enabled', 'mirostat-controls');
  setupGroupToggle('adv-setting-xtc-enabled', 'xtc-controls');
  setupGroupToggle('adv-setting-dynatemp-enabled', 'dynatemp-controls');
  setupGroupToggle('adv-setting-split-temp-enabled', 'split-temp-controls');
  setupGroupToggle('adv-setting-rep-pen-range-enabled', 'rep-pen-range-controls');
  setupGroupToggle('adv-setting-guidance-scale-enabled', 'guidance-scale-controls');
  setupGroupToggle('adv-setting-genai-mirostat-enabled', 'genai-mirostat-controls');
  setupGroupToggle('adv-setting-genai-xtc-enabled', 'genai-xtc-controls');
  setupGroupToggle('adv-setting-genai-dynatemp-enabled', 'genai-dynatemp-controls');
  setupGroupToggle('adv-setting-genai-split-temp-enabled', 'genai-split-temp-controls');
  setupGroupToggle('adv-setting-genai-rep-pen-range-enabled', 'genai-rep-pen-range-controls');
  setupGroupToggle('adv-setting-genai-guidance-scale-enabled', 'genai-guidance-scale-controls');

  // Completion Mode Select Listeners
  document.getElementById('adv-setting-completion-mode')?.addEventListener('change', (e) => {
    const val = e.target.value;
    const isText = val === 'text_completion';
    const grp = document.getElementById('text-completion-templates-group');
    if (grp) grp.style.display = isText ? 'flex' : 'none';
    if (currentSettings?.active_generation_preset_id === currentSettings?.active_genai_generation_preset_id) {
      const genaiEl = document.getElementById('adv-setting-genai-completion-mode');
      if (genaiEl) {
        genaiEl.value = val;
        const genaiGrp = document.getElementById('genai-text-completion-templates-group');
        if (genaiGrp) genaiGrp.style.display = isText ? 'flex' : 'none';
      }
    }
    updateActiveGenerationPreset(false);
  });
  document.getElementById('adv-setting-genai-completion-mode')?.addEventListener('change', (e) => {
    const val = e.target.value;
    const isText = val === 'text_completion';
    const grp = document.getElementById('genai-text-completion-templates-group');
    if (grp) grp.style.display = isText ? 'flex' : 'none';
    if (currentSettings?.active_generation_preset_id === currentSettings?.active_genai_generation_preset_id) {
      const stdEl = document.getElementById('adv-setting-completion-mode');
      if (stdEl) {
        stdEl.value = val;
        const stdGrp = document.getElementById('text-completion-templates-group');
        if (stdGrp) stdGrp.style.display = isText ? 'flex' : 'none';
      }
    }
    updateActiveGenerationPreset(true);
  });

  const addToggleListener = (id, isGenAI) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', () => {
      if (currentSettings?.active_generation_preset_id === currentSettings?.active_genai_generation_preset_id) {
        const otherId = isGenAI ? id.replace('adv-setting-genai-', 'adv-setting-') : id.replace('adv-setting-', 'adv-setting-genai-');
        const otherEl = document.getElementById(otherId);
        if (otherEl) {
          otherEl.checked = el.checked;
          const otherControlsId = isGenAI
            ? id.replace('adv-setting-genai-', '').replace('-enabled', '-controls')
            : 'genai-' + id.replace('adv-setting-', '').replace('-enabled', '-controls');
          const otherCtrls = document.getElementById(otherControlsId);
          if (otherCtrls) otherCtrls.style.display = el.checked ? 'flex' : 'none';
        }
      }
      updateAllToggleVisualStates();
      updateActiveGenerationPreset(isGenAI);
    });
  };
  addToggleListener('adv-setting-min-p-enabled', false);
  addToggleListener('adv-setting-adaptive-target-enabled', false);
  addToggleListener('adv-setting-adaptive-decay-enabled', false);
  addToggleListener('adv-setting-dry-enabled', false);
  addToggleListener('adv-setting-force-reasoning', false);
  addToggleListener('adv-setting-typical-p-enabled', false);
  addToggleListener('adv-setting-frequency-penalty-enabled', false);
  addToggleListener('adv-setting-top-a-enabled', false);
  addToggleListener('adv-setting-tfs-enabled', false);
  addToggleListener('adv-setting-mirostat-enabled', false);
  addToggleListener('adv-setting-xtc-enabled', false);
  addToggleListener('adv-setting-dynatemp-enabled', false);
  addToggleListener('adv-setting-split-temp-enabled', false);
  addToggleListener('adv-setting-top-n-sigma-enabled', false);
  addToggleListener('adv-setting-rep-pen-range-enabled', false);
  addToggleListener('adv-setting-min-tokens-enabled', false);
  addToggleListener('adv-setting-guidance-scale-enabled', false);
  addToggleListener('adv-setting-ignore-eos', false);
  addToggleListener('adv-setting-logit-bias-enabled', false);
  addToggleListener('adv-setting-jailbreak-always', false);

  addToggleListener('adv-setting-genai-min-p-enabled', true);
  addToggleListener('adv-setting-genai-adaptive-target-enabled', true);
  addToggleListener('adv-setting-genai-adaptive-decay-enabled', true);
  addToggleListener('adv-setting-genai-dry-enabled', true);
  addToggleListener('adv-setting-genai-force-reasoning', true);
  addToggleListener('adv-setting-genai-typical-p-enabled', true);
  addToggleListener('adv-setting-genai-frequency-penalty-enabled', true);
  addToggleListener('adv-setting-genai-top-a-enabled', true);
  addToggleListener('adv-setting-genai-tfs-enabled', true);
  addToggleListener('adv-setting-genai-mirostat-enabled', true);
  addToggleListener('adv-setting-genai-xtc-enabled', true);
  addToggleListener('adv-setting-genai-dynatemp-enabled', true);
  addToggleListener('adv-setting-genai-split-temp-enabled', true);
  addToggleListener('adv-setting-genai-top-n-sigma-enabled', true);
  addToggleListener('adv-setting-genai-rep-pen-range-enabled', true);
  addToggleListener('adv-setting-genai-min-tokens-enabled', true);
  addToggleListener('adv-setting-genai-guidance-scale-enabled', true);
  addToggleListener('adv-setting-genai-ignore-eos', true);
  addToggleListener('adv-setting-genai-logit-bias-enabled', true);
  addToggleListener('adv-setting-genai-jailbreak-always', true);

  const addInputListener = (id, isGenAI) => {
    const el = document.getElementById(id);
    if (!el) return;
    const syncAndUpdate = () => {
      if (currentSettings?.active_generation_preset_id === currentSettings?.active_genai_generation_preset_id) {
        const otherId = isGenAI ? id.replace('adv-setting-genai-', 'adv-setting-') : id.replace('adv-setting-', 'adv-setting-genai-');
        const otherEl = document.getElementById(otherId);
        if (otherEl) otherEl.value = el.value;
      }
      updateActiveGenerationPreset(isGenAI);
    };
    el.addEventListener('input', syncAndUpdate);
    el.addEventListener('change', syncAndUpdate);
  };
  addInputListener('adv-setting-reasoning-open', false);
  addInputListener('adv-setting-reasoning-close', false);
  addInputListener('adv-setting-dry-sequence-breakers', false);
  addInputListener('adv-setting-mirostat-mode', false);
  addInputListener('adv-setting-negative-prompt', false);
  addInputListener('adv-setting-banned-strings', false);
  addInputListener('adv-setting-logit-bias', false);
  addInputListener('adv-setting-jailbreak-prefill', false);
  addInputListener('adv-setting-instruct-template-select', false);
  addInputListener('adv-setting-context-template-select', false);

  addInputListener('adv-setting-genai-reasoning-open', true);
  addInputListener('adv-setting-genai-reasoning-close', true);
  addInputListener('adv-setting-genai-dry-sequence-breakers', true);
  addInputListener('adv-setting-genai-mirostat-mode', true);
  addInputListener('adv-setting-genai-negative-prompt', true);
  addInputListener('adv-setting-genai-banned-strings', true);
  addInputListener('adv-setting-genai-logit-bias', true);
  addInputListener('adv-setting-genai-jailbreak-prefill', true);
  addInputListener('adv-setting-genai-instruct-template-select', true);
  addInputListener('adv-setting-genai-context-template-select', true);
  const genaiSysPromptEl = document.getElementById('adv-setting-genai-system-prompt');
  if (genaiSysPromptEl) {
    const handleSysPromptUpdate = () => {
      const val = genaiSysPromptEl.value.trim();
      currentSettings.genai_system_prompt_addition = val;
      updateActiveGenerationPreset(true);
      settingsStore.save({ ...settingsStore.get(), genai_system_prompt_addition: val });
    };
    genaiSysPromptEl.addEventListener('input', handleSysPromptUpdate);
    genaiSysPromptEl.addEventListener('change', handleSysPromptUpdate);
  }

  const setupDynaTempSync = (isGenAI) => {
    const prefix = isGenAI ? 'adv-setting-genai-' : 'adv-setting-';
    const valPrefix = isGenAI ? 'adv-genai-' : 'adv-';
    
    const tempEl = document.getElementById(`${prefix}temperature`);
    const minEl = document.getElementById(`${prefix}dynatemp-min`);
    const maxEl = document.getElementById(`${prefix}dynatemp-max`);
    const rangeEl = document.getElementById(`${prefix}dynatemp-range`);
    const tempValEl = document.getElementById(`${valPrefix}temperature-value`);
    const minValEl = document.getElementById(`${valPrefix}dynatemp-min-value`);
    const maxValEl = document.getElementById(`${valPrefix}dynatemp-max-value`);
    const rangeValEl = document.getElementById(`${valPrefix}dynatemp-range-value`);

    if (!tempEl || !minEl || !maxEl || !rangeEl) return;

    const setRangeFill = (el) => {
      if (!el) return;
      const min = parseFloat(el.min) || 0;
      const max = parseFloat(el.max) || 1;
      const val = parseFloat(el.value) || 0;
      const pct = ((val - min) / (max - min)) * 100;
      el.style.setProperty('--range-fill', `${pct}%`);
    };

    const updateUI = () => {
      if (tempValEl) tempValEl.textContent = formatRangeBadgeValue(tempEl);
      if (minValEl) minValEl.textContent = formatRangeBadgeValue(minEl);
      if (maxValEl) maxValEl.textContent = formatRangeBadgeValue(maxEl);
      if (rangeValEl) rangeValEl.textContent = formatRangeBadgeValue(rangeEl);
      
      setRangeFill(tempEl);
      setRangeFill(minEl);
      setRangeFill(maxEl);
      setRangeFill(rangeEl);
      
      updateActiveGenerationPreset(isGenAI);
    };

    tempEl.addEventListener('input', () => {
      const temp = parseFloat(tempEl.value);
      const range = parseFloat(rangeEl.value);
      minEl.value = Math.max(0, temp - range);
      maxEl.value = Math.min(parseFloat(maxEl.max) || 5, temp + range);
      updateUI();
    });

    rangeEl.addEventListener('input', () => {
      const temp = parseFloat(tempEl.value);
      const range = parseFloat(rangeEl.value);
      minEl.value = Math.max(0, temp - range);
      maxEl.value = Math.min(parseFloat(maxEl.max) || 5, temp + range);
      updateUI();
    });

    minEl.addEventListener('input', () => {
      let min = parseFloat(minEl.value);
      let max = parseFloat(maxEl.value);
      if (min > max) { max = min; maxEl.value = min; }
      tempEl.value = (min + max) / 2;
      rangeEl.value = (max - min) / 2;
      updateUI();
    });

    maxEl.addEventListener('input', () => {
      let min = parseFloat(minEl.value);
      let max = parseFloat(maxEl.value);
      if (max < min) { min = max; minEl.value = max; }
      tempEl.value = (min + max) / 2;
      rangeEl.value = (max - min) / 2;
      updateUI();
    });
  };

  setupDynaTempSync(false);
  setupDynaTempSync(true);

  document.getElementById('adv-setting-dry-enabled')?.addEventListener('change', (e) => {
    const ctrls = document.getElementById('dry-sampler-controls');
    if (ctrls) ctrls.style.display = e.target.checked ? 'flex' : 'none';
  });
  document.getElementById('adv-setting-genai-dry-enabled')?.addEventListener('change', (e) => {
    const ctrls = document.getElementById('genai-dry-sampler-controls');
    if (ctrls) ctrls.style.display = e.target.checked ? 'flex' : 'none';
  });

  // Custom Generation & GenAI Presets Dropdowns
  initCustomPresetDropdowns();
  
  document.getElementById('btn-add-generation-preset')?.addEventListener('click', () => saveAsNewGenerationPreset(false));
  document.getElementById('btn-add-genai-preset')?.addEventListener('click', () => saveAsNewGenerationPreset(true));
  
  document.getElementById('btn-reset-generation-preset')?.addEventListener('click', () => resetGenerationPreset(false));
  document.getElementById('btn-reset-genai-preset')?.addEventListener('click', () => resetGenerationPreset(true));

  document.getElementById('btn-delete-generation-preset')?.addEventListener('click', () => deleteGenerationPreset(false));
  document.getElementById('btn-delete-genai-preset')?.addEventListener('click', () => deleteGenerationPreset(true));

  document.getElementById('btn-preset-mode-sync')?.addEventListener('click', async () => {
    updateActiveGenerationPreset(true);
    isGenAIPresetSync = !isGenAIPresetSync;
    const activeId = currentSettings.active_genai_generation_preset_id;
    const preset = currentSettings.generation_presets.find(p => p.id === activeId);
    if (preset) {
      preset.is_sync = isGenAIPresetSync;
      if (isGenAIPresetSync) {
        currentGenAIPresetMode = 'none';
        preset.preset_mode = 'none';
        preset.thinking_settings = clonePresetSettings(preset);
        showToast('Standard & Thinking synchronized');
      } else {
        if (!preset.thinking_settings) {
          preset.thinking_settings = clonePresetSettings(preset);
        } else {
          preset.thinking_settings.completion_mode = preset.completion_mode;
          preset.thinking_settings.active_instruct_template_id = preset.active_instruct_template_id;
          preset.thinking_settings.active_context_template_id = preset.active_context_template_id;
        }
        showToast('Standard & Thinking unlinked for custom editing');
      }
      applyGenerationPreset(activeId, true);
      await settingsStore.save({ generation_presets: currentSettings.generation_presets });
    }
    updateGenAIPresetModeUI();
  });
  
  document.getElementById('btn-preset-mode-none')?.addEventListener('click', async () => {
    const activeId = currentSettings.active_genai_generation_preset_id;
    const preset = currentSettings.generation_presets.find(p => p.id === activeId);
    if (!preset) return;

    updateActiveGenerationPreset(true);
    currentGenAIPresetMode = 'none';
    preset.preset_mode = 'none';
    updateGenAIPresetModeUI();
    applyGenerationPreset(activeId, true);
    await settingsStore.save({ generation_presets: currentSettings.generation_presets });
  });
  
  document.getElementById('btn-preset-mode-thinking')?.addEventListener('click', async () => {
    const activeId = currentSettings.active_genai_generation_preset_id;
    const preset = currentSettings.generation_presets.find(p => p.id === activeId);
    if (!preset) return;

    updateActiveGenerationPreset(true);
    if (isGenAIPresetSync) {
      isGenAIPresetSync = false;
      preset.is_sync = false;
    }
    if (!preset.thinking_settings) {
      preset.thinking_settings = clonePresetSettings(preset);
    } else {
      preset.thinking_settings.completion_mode = preset.completion_mode;
      preset.thinking_settings.active_instruct_template_id = preset.active_instruct_template_id;
      preset.thinking_settings.active_context_template_id = preset.active_context_template_id;
    }
    currentGenAIPresetMode = 'thinking';
    preset.preset_mode = 'thinking';
    updateGenAIPresetModeUI();
    applyGenerationPreset(activeId, true);
    await settingsStore.save({ generation_presets: currentSettings.generation_presets });
  });

  document.getElementById('btn-generation-preset-mode-sync')?.addEventListener('click', async () => {
    updateActiveGenerationPreset(false);
    isGenerationPresetSync = !isGenerationPresetSync;
    const activeId = currentSettings.active_generation_preset_id;
    const preset = currentSettings.generation_presets.find(p => p.id === activeId);
    if (preset) {
      preset.is_sync = isGenerationPresetSync;
      if (isGenerationPresetSync) {
        currentGenerationPresetMode = 'none';
        preset.preset_mode = 'none';
        preset.thinking_settings = clonePresetSettings(preset);
        showToast('Standard & Thinking synchronized');
      } else {
        if (!preset.thinking_settings) {
          preset.thinking_settings = clonePresetSettings(preset);
        } else {
          preset.thinking_settings.completion_mode = preset.completion_mode;
          preset.thinking_settings.active_instruct_template_id = preset.active_instruct_template_id;
          preset.thinking_settings.active_context_template_id = preset.active_context_template_id;
        }
        showToast('Standard & Thinking unlinked for custom editing');
      }
      applyGenerationPreset(activeId, false);
      await settingsStore.save({ generation_presets: currentSettings.generation_presets });
    }
    updateGenerationPresetModeUI();
  });
  
  document.getElementById('btn-generation-preset-mode-none')?.addEventListener('click', async () => {
    const activeId = currentSettings.active_generation_preset_id;
    const preset = currentSettings.generation_presets.find(p => p.id === activeId);
    if (!preset) return;

    updateActiveGenerationPreset(false);
    currentGenerationPresetMode = 'none';
    preset.preset_mode = 'none';
    updateGenerationPresetModeUI();
    applyGenerationPreset(activeId, false);
    await settingsStore.save({ generation_presets: currentSettings.generation_presets });
  });
  
  document.getElementById('btn-generation-preset-mode-thinking')?.addEventListener('click', async () => {
    const activeId = currentSettings.active_generation_preset_id;
    const preset = currentSettings.generation_presets.find(p => p.id === activeId);
    if (!preset) return;

    updateActiveGenerationPreset(false);
    if (isGenerationPresetSync) {
      isGenerationPresetSync = false;
      preset.is_sync = false;
    }
    if (!preset.thinking_settings) {
      preset.thinking_settings = clonePresetSettings(preset);
    } else {
      preset.thinking_settings.completion_mode = preset.completion_mode;
      preset.thinking_settings.active_instruct_template_id = preset.active_instruct_template_id;
      preset.thinking_settings.active_context_template_id = preset.active_context_template_id;
    }
    currentGenerationPresetMode = 'thinking';
    preset.preset_mode = 'thinking';
    updateGenerationPresetModeUI();
    applyGenerationPreset(activeId, false);
    await settingsStore.save({ generation_presets: currentSettings.generation_presets });
  });

  // Advanced Formatting Templates listeners
  setupFormattingTemplateListeners();

  // Live save for preset editor
  presetNameInput.addEventListener('input', updateEditingPreset);
  presetContentInput.addEventListener('input', updateEditingPreset);

  // Reset AI comments prompt
  const btnResetAiComments = document.getElementById('btn-reset-ai-comments-prompt');
  if (btnResetAiComments) {
    btnResetAiComments.addEventListener('click', () => {
      const defaultPrompt = "Comment on the last action, dialogue, or behavior of the character or user. Be concise, witty, and insightful. Return only the comment itself. use many emojis.";
      if (aiCommentsPromptInput) {
        aiCommentsPromptInput.value = defaultPrompt;
        showToast('Default prompt restored');
      }
    });
  }

  const updateDiceRangeUI = (sides) => {
    const clamped = clampDiceMaxSides(sides);
    if (diceMaxSidesRange) {
      diceMaxSidesRange.value = String(clamped);
      const min = parseFloat(diceMaxSidesRange.min) || 2;
      const max = parseFloat(diceMaxSidesRange.max) || 20;
      const pct = ((clamped - min) / (max - min)) * 100;
      diceMaxSidesRange.style.setProperty('--range-fill', `${pct}%`);
    }
    if (diceMaxSidesValueLabel) {
      diceMaxSidesValueLabel.textContent = `1 – ${clamped}`;
    }
  };

  // Tool prompts (/dice) controls
  if (diceMaxSidesRange) {
    diceMaxSidesRange.addEventListener('input', () => {
      updateDiceRangeUI(diceMaxSidesRange.value);
    });
  }

  const btnResetDicePrompt = document.getElementById('btn-reset-dice-prompt');
  if (btnResetDicePrompt) {
    btnResetDicePrompt.addEventListener('click', () => {
      if (dicePromptInput) {
        dicePromptInput.value = DEFAULT_DICE_SYSTEM_PROMPT;
      }
      if (dicePromptEnabledToggle) {
        dicePromptEnabledToggle.checked = true;
      }
      updateDiceRangeUI(20);
      showToast('Default dice prompt restored');
    });
  }
}

function openModal() {
  currentSettings = settingsStore.get();
  loadSettingsToUI();
  
  const aiCommentsTabBtn = document.getElementById('nav-tab-ai-comments');
  if (aiCommentsTabBtn) {
    aiCommentsTabBtn.style.opacity = currentSettings.ai_comments_enabled ? '1' : '0.5';
  }
  
  openWindow(modal);
}

function loadSettingsToUI() {
  // Load generation settings
  setRangeValue('adv-setting-max-tokens', 'adv-max-tokens-value', currentSettings.max_tokens);
  setRangeValue('adv-setting-temperature', 'adv-temperature-value', currentSettings.temperature);
  setRangeValue('adv-setting-top-p', 'adv-top-p-value', currentSettings.top_p);
  setRangeValue('adv-setting-top-k', 'adv-top-k-value', currentSettings.top_k);
  setRangeValue('adv-setting-rep-penalty', 'adv-rep-penalty-value', currentSettings.rep_penalty);
  setRangeValue('adv-setting-smoothing-factor', 'adv-smoothing-factor-value', currentSettings.smoothing_factor || 0);
  setRangeValue('adv-setting-min-p', 'adv-min-p-value', currentSettings.min_p ?? 0.05);
  if (document.getElementById('adv-setting-min-p-enabled')) document.getElementById('adv-setting-min-p-enabled').checked = currentSettings.min_p_enabled ?? true;
  setRangeValue('adv-setting-adaptive-target', 'adv-adaptive-target-value', currentSettings.adaptive_target || 0.8);
  if (document.getElementById('adv-setting-adaptive-target-enabled')) document.getElementById('adv-setting-adaptive-target-enabled').checked = currentSettings.adaptive_target_enabled ?? true;
  setRangeValue('adv-setting-adaptive-decay', 'adv-adaptive-decay-value', currentSettings.adaptive_decay || 0.9);
  if (document.getElementById('adv-setting-adaptive-decay-enabled')) document.getElementById('adv-setting-adaptive-decay-enabled').checked = currentSettings.adaptive_decay_enabled ?? true;
  setRangeValue('adv-setting-presence-penalty', 'adv-presence-penalty-value', currentSettings.presence_penalty ?? 0);
  
  const dryEnabled = currentSettings.dry_multiplier_enabled ?? false;
  if (document.getElementById('adv-setting-dry-enabled')) {
    document.getElementById('adv-setting-dry-enabled').checked = dryEnabled;
    const ctrls = document.getElementById('dry-sampler-controls');
    if (ctrls) ctrls.style.display = dryEnabled ? 'flex' : 'none';
  }
  setRangeValue('adv-setting-dry-multiplier', 'adv-dry-multiplier-value', currentSettings.dry_multiplier ?? 0.8);
  setRangeValue('adv-setting-dry-base', 'adv-dry-base-value', currentSettings.dry_base ?? 1.75);
  setRangeValue('adv-setting-dry-allowed-length', 'adv-dry-allowed-length-value', currentSettings.dry_allowed_length ?? 2);
  const breakersInput = document.getElementById('adv-setting-dry-sequence-breakers');
  if (breakersInput) {
    const breakersVal = currentSettings.dry_sequence_breakers || ["\n", ":", "\"", "*"];
    breakersInput.value = typeof breakersVal === 'string' ? breakersVal : JSON.stringify(breakersVal);
  }
  applyExtendedSamplersToUI(currentSettings, false);

  // Load GenAI generation settings
  setRangeValue('adv-setting-genai-max-tokens', 'adv-genai-max-tokens-value', currentSettings.genai_max_tokens);
  setRangeValue('adv-setting-genai-temperature', 'adv-genai-temperature-value', currentSettings.genai_temperature);
  setRangeValue('adv-setting-genai-top-p', 'adv-genai-top-p-value', currentSettings.genai_top_p);
  setRangeValue('adv-setting-genai-top-k', 'adv-genai-top-k-value', currentSettings.genai_top_k);
  setRangeValue('adv-setting-genai-rep-penalty', 'adv-genai-rep-penalty-value', currentSettings.genai_rep_penalty);
  setRangeValue('adv-setting-genai-smoothing-factor', 'adv-genai-smoothing-factor-value', currentSettings.genai_smoothing_factor || 0);
  setRangeValue('adv-setting-genai-min-p', 'adv-genai-min-p-value', currentSettings.genai_min_p || 0.05);
  if (document.getElementById('adv-setting-genai-min-p-enabled')) document.getElementById('adv-setting-genai-min-p-enabled').checked = currentSettings.genai_min_p_enabled ?? true;
  setRangeValue('adv-setting-genai-adaptive-target', 'adv-genai-adaptive-target-value', currentSettings.genai_adaptive_target || 0.8);
  if (document.getElementById('adv-setting-genai-adaptive-target-enabled')) document.getElementById('adv-setting-genai-adaptive-target-enabled').checked = currentSettings.genai_adaptive_target_enabled ?? true;
  setRangeValue('adv-setting-genai-adaptive-decay', 'adv-genai-adaptive-decay-value', currentSettings.genai_adaptive_decay || 0.9);
  if (document.getElementById('adv-setting-genai-adaptive-decay-enabled')) document.getElementById('adv-setting-genai-adaptive-decay-enabled').checked = currentSettings.genai_adaptive_decay_enabled ?? true;
  setRangeValue('adv-setting-genai-presence-penalty', 'adv-genai-presence-penalty-value', currentSettings.genai_presence_penalty ?? 0);

  const genaiDryEnabled = currentSettings.genai_dry_multiplier_enabled ?? false;
  if (document.getElementById('adv-setting-genai-dry-enabled')) {
    document.getElementById('adv-setting-genai-dry-enabled').checked = genaiDryEnabled;
    const ctrls = document.getElementById('genai-dry-sampler-controls');
    if (ctrls) ctrls.style.display = genaiDryEnabled ? 'flex' : 'none';
  }
  setRangeValue('adv-setting-genai-dry-multiplier', 'adv-genai-dry-multiplier-value', currentSettings.genai_dry_multiplier ?? 0.8);
  setRangeValue('adv-setting-genai-dry-base', 'adv-genai-dry-base-value', currentSettings.genai_dry_base ?? 1.75);
  setRangeValue('adv-setting-genai-dry-allowed-length', 'adv-genai-dry-allowed-length-value', currentSettings.genai_dry_allowed_length ?? 2);
  const genaiBreakersInput = document.getElementById('adv-setting-genai-dry-sequence-breakers');
  if (genaiBreakersInput) {
    const genaiBreakersVal = currentSettings.genai_dry_sequence_breakers || ["\n", ":", "\"", "*"];
    genaiBreakersInput.value = typeof genaiBreakersVal === 'string' ? genaiBreakersVal : JSON.stringify(genaiBreakersVal);
  }
  applyExtendedSamplersToUI({
    typical_p: currentSettings.genai_typical_p,
    typical_p_enabled: currentSettings.genai_typical_p_enabled,
    frequency_penalty: currentSettings.genai_frequency_penalty,
    frequency_penalty_enabled: currentSettings.genai_frequency_penalty_enabled,
    top_a: currentSettings.genai_top_a,
    top_a_enabled: currentSettings.genai_top_a_enabled,
    tfs: currentSettings.genai_tfs,
    tfs_enabled: currentSettings.genai_tfs_enabled,
    mirostat_enabled: currentSettings.genai_mirostat_enabled,
    mirostat_mode: currentSettings.genai_mirostat_mode,
    mirostat_tau: currentSettings.genai_mirostat_tau,
    mirostat_eta: currentSettings.genai_mirostat_eta,
    xtc_enabled: currentSettings.genai_xtc_enabled,
    xtc_threshold: currentSettings.genai_xtc_threshold,
    xtc_probability: currentSettings.genai_xtc_probability,
    top_n_sigma_enabled: currentSettings.genai_top_n_sigma_enabled,
    top_n_sigma: currentSettings.genai_top_n_sigma,
    rep_pen_range_enabled: currentSettings.genai_rep_pen_range_enabled,
    rep_pen_range: currentSettings.genai_rep_pen_range,
    rep_pen_slope: currentSettings.genai_rep_pen_slope,
    min_tokens_enabled: currentSettings.genai_min_tokens_enabled,
    min_tokens: currentSettings.genai_min_tokens,
    guidance_scale_enabled: currentSettings.genai_guidance_scale_enabled,
    guidance_scale: currentSettings.genai_guidance_scale,
    negative_prompt: currentSettings.genai_negative_prompt,
    ignore_eos: currentSettings.genai_ignore_eos,
    banned_strings: currentSettings.genai_banned_strings,
    logit_bias_enabled: currentSettings.genai_logit_bias_enabled,
    logit_bias: currentSettings.genai_logit_bias
  }, true);

  const genaiSystemPromptInput = document.getElementById('adv-setting-genai-system-prompt');
  if (genaiSystemPromptInput) {
    genaiSystemPromptInput.value = currentSettings.genai_system_prompt_addition || "";
  }

  const forceReasoning = document.getElementById('adv-setting-force-reasoning');
  if (forceReasoning) forceReasoning.checked = !!currentSettings.force_reasoning;
  const reasoningOpen = document.getElementById('adv-setting-reasoning-open');
  if (reasoningOpen) reasoningOpen.value = currentSettings.reasoning_tag_open || '<think>';
  const reasoningClose = document.getElementById('adv-setting-reasoning-close');
  if (reasoningClose) reasoningClose.value = currentSettings.reasoning_tag_close || '</think>';

  const jailbreakAlways = document.getElementById('adv-setting-jailbreak-always');
  if (jailbreakAlways) jailbreakAlways.checked = !!currentSettings.jailbreak_always;
  const jailbreakPrefill = document.getElementById('adv-setting-jailbreak-prefill');
  if (jailbreakPrefill) jailbreakPrefill.value = currentSettings.jailbreak_prefill || '';

  const genaiForceReasoning = document.getElementById('adv-setting-genai-force-reasoning');
  if (genaiForceReasoning) genaiForceReasoning.checked = !!currentSettings.genai_force_reasoning;
  const genaiReasoningOpen = document.getElementById('adv-setting-genai-reasoning-open');
  if (genaiReasoningOpen) genaiReasoningOpen.value = currentSettings.genai_reasoning_tag_open || '<think>';
  const genaiReasoningClose = document.getElementById('adv-setting-genai-reasoning-close');
  if (genaiReasoningClose) genaiReasoningClose.value = currentSettings.genai_reasoning_tag_close || '</think>';

  const genaiJailbreakAlways = document.getElementById('adv-setting-genai-jailbreak-always');
  if (genaiJailbreakAlways) genaiJailbreakAlways.checked = !!currentSettings.genai_jailbreak_always;
  const genaiJailbreakPrefill = document.getElementById('adv-setting-genai-jailbreak-prefill');
  if (genaiJailbreakPrefill) genaiJailbreakPrefill.value = currentSettings.genai_jailbreak_prefill || '';

  if (aiCommentsPromptInput) {
    aiCommentsPromptInput.value = currentSettings.ai_comments_prompt || "";
  }

  if (dicePromptInput) {
    dicePromptInput.value = currentSettings.dice_system_prompt !== undefined
      ? currentSettings.dice_system_prompt
      : DEFAULT_DICE_SYSTEM_PROMPT;
  }
  if (dicePromptEnabledToggle) {
    dicePromptEnabledToggle.checked = currentSettings.dice_prompt_enabled !== false;
  }
  const diceMaxSides = clampDiceMaxSides(currentSettings.dice_max_sides);
  if (diceMaxSidesRange) {
    diceMaxSidesRange.value = String(diceMaxSides);
    const min = parseFloat(diceMaxSidesRange.min) || 2;
    const max = parseFloat(diceMaxSidesRange.max) || 20;
    const pct = ((diceMaxSides - min) / (max - min)) * 100;
    diceMaxSidesRange.style.setProperty('--range-fill', `${pct}%`);
  }
  if (diceMaxSidesValueLabel) {
    diceMaxSidesValueLabel.textContent = `1 – ${diceMaxSides}`;
  }
  
  const historyToggle = document.getElementById('setting-ai-comments-history');
  if (historyToggle) {
    historyToggle.checked = !!currentSettings.ai_comments_history_enabled;
  }

  const compMode = document.getElementById('adv-setting-completion-mode');
  if (compMode) {
    compMode.value = currentSettings.completion_mode || 'chat_completion';
    const grp = document.getElementById('text-completion-templates-group');
    if (grp) grp.style.display = compMode.value === 'text_completion' ? 'flex' : 'none';
  }

  const genaiCompMode = document.getElementById('adv-setting-genai-completion-mode');
  if (genaiCompMode) {
    genaiCompMode.value = currentSettings.genai_completion_mode || 'chat_completion';
    const grp = document.getElementById('genai-text-completion-templates-group');
    if (grp) grp.style.display = genaiCompMode.value === 'text_completion' ? 'flex' : 'none';
  }

  // Load presets & formatting templates
  renderPresets();
  renderGenerationPresetsUI();
  renderFormattingTemplatesUI();

  // Select active preset
  editingPresetId = currentSettings.active_system_prompt_preset_id;
  const preset = currentSettings.system_prompt_presets.find(p => p.id === editingPresetId);
  if (preset) {
    presetNameInput.value = preset.name;
    presetContentInput.value = preset.content;
    
    // Disable editing for default presets
    const isDefault = editingPresetId.startsWith('default-');
    presetNameInput.disabled = isDefault;
    presetContentInput.disabled = isDefault;
  }
  
  if (currentSettings.active_generation_preset_id) {
    applyGenerationPreset(currentSettings.active_generation_preset_id, false);
  }
  if (currentSettings.active_genai_generation_preset_id) {
    applyGenerationPreset(currentSettings.active_genai_generation_preset_id, true);
  }
  updateAllToggleVisualStates();
}

let generationPresetSearchQuery = '';
let generationPresetSortMode = 'default';
let generationPresetSelectionMode = false;
let generationPresetSelectedIds = new Set();
let generationPresetDeleteConfirming = false;

let genaiPresetSearchQuery = '';
let genaiPresetSortMode = 'default';
let genaiPresetSelectionMode = false;
let genaiPresetSelectedIds = new Set();
let genaiPresetDeleteConfirming = false;

let currentContextMenuPreset = null; // { id, isGenAI }

function showPresetContextMenu(e, presetId, isGenAI) {
  const menu = document.getElementById('preset-context-menu');
  if (!menu) return;

  currentContextMenuPreset = { id: presetId, isGenAI };
  const isDefault = DEFAULT_GENERATION_PRESETS.some(dp => dp.id === presetId);
  const deleteBtn = document.getElementById('btn-ctx-delete-preset');

  if (deleteBtn) {
    if (isDefault) {
      deleteBtn.classList.add('disabled');
      deleteBtn.title = 'Default presets cannot be deleted';
    } else {
      deleteBtn.classList.remove('disabled');
      deleteBtn.title = '';
    }
  }

  menu.classList.remove('hidden');

  // Position near mouse
  const menuWidth = 140;
  const menuHeight = 80;
  let posX = e.clientX;
  let posY = e.clientY;

  if (posX + menuWidth > window.innerWidth - 10) {
    posX = window.innerWidth - menuWidth - 10;
  }
  if (posY + menuHeight > window.innerHeight - 10) {
    posY = window.innerHeight - menuHeight - 10;
  }

  menu.style.left = `${posX}px`;
  menu.style.top = `${posY}px`;
}

function hidePresetContextMenu() {
  const menu = document.getElementById('preset-context-menu');
  if (menu) menu.classList.add('hidden');
  currentContextMenuPreset = null;
}

function updatePresetSelectionBarUI(isGenAI) {
  const prefix = isGenAI ? 'genai-' : 'generation-';
  const bar = document.getElementById(`${prefix}preset-selection-bar`);
  const isSelectionMode = isGenAI ? genaiPresetSelectionMode : generationPresetSelectionMode;
  const selectedIds = isGenAI ? genaiPresetSelectedIds : generationPresetSelectedIds;
  const isConfirming = isGenAI ? genaiPresetDeleteConfirming : generationPresetDeleteConfirming;

  if (!bar) return;

  if (!isSelectionMode) {
    bar.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  const countEl = document.getElementById(`${prefix}preset-selection-count`);
  const confirmMsg = document.getElementById(`${prefix}preset-confirm-msg`);
  const deleteBtn = document.getElementById(`btn-${prefix}preset-bulk-delete`);
  const deleteText = document.getElementById(`${prefix}preset-bulk-delete-text`);
  const count = selectedIds.size;

  if (isConfirming) {
    countEl?.classList.add('hidden');
    confirmMsg?.classList.remove('hidden');
    deleteBtn?.classList.add('confirming');
    if (deleteText) deleteText.textContent = 'Delete';
    if (deleteBtn) deleteBtn.disabled = false;
  } else {
    countEl?.classList.remove('hidden');
    confirmMsg?.classList.add('hidden');
    deleteBtn?.classList.remove('confirming');
    if (countEl) countEl.textContent = `${count} selected`;
    if (deleteText) deleteText.textContent = count > 0 ? `Delete (${count})` : 'Delete';
    if (deleteBtn) deleteBtn.disabled = (count === 0);
  }
}

function initCustomPresetDropdowns() {
  const setupDropdown = (isGenAI) => {
    const prefix = isGenAI ? 'genai-' : 'generation-';
    const trigger = document.getElementById(`btn-${prefix}preset-trigger`);
    const menu = document.getElementById(`${prefix}preset-menu`);
    const searchWrap = document.getElementById(`${prefix}preset-search-wrap`);
    const searchToggleBtn = document.getElementById(`btn-${prefix}preset-search-toggle`);
    const searchInput = document.getElementById(`${prefix}preset-search-input`);
    const searchClearBtn = document.getElementById(`btn-${prefix}preset-search-clear`);
    const sortToggleBtn = document.getElementById(`btn-${prefix}preset-sort-toggle`);
    const sortLabel = document.getElementById(`${prefix}preset-sort-label`);
    const cancelSelectBtn = document.getElementById(`btn-${prefix}preset-cancel-select`);
    const bulkDeleteBtn = document.getElementById(`btn-${prefix}preset-bulk-delete`);

    if (!trigger || !menu) return;

    // Toggle dropdown open/close
    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      hidePresetContextMenu();
      const otherPrefix = isGenAI ? 'generation-' : 'genai-';
      document.getElementById(`${otherPrefix}preset-menu`)?.classList.add('hidden');
      document.getElementById(`btn-${otherPrefix}preset-trigger`)?.classList.remove('open');

      const isHidden = menu.classList.contains('hidden');
      if (isHidden) {
        menu.classList.remove('hidden');
        trigger.classList.add('open');
        renderGenerationPresetsUI(isGenAI);
      } else {
        menu.classList.add('hidden');
        trigger.classList.remove('open');
        if (isGenAI) {
          genaiPresetSelectionMode = false;
          genaiPresetSelectedIds.clear();
          genaiPresetDeleteConfirming = false;
        } else {
          generationPresetSelectionMode = false;
          generationPresetSelectedIds.clear();
          generationPresetDeleteConfirming = false;
        }
      }
    });

    // Search Toggle Button (expands search input)
    searchToggleBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!searchWrap) return;
      const isActive = searchWrap.classList.toggle('search-active');
      if (isActive) {
        searchInput?.focus();
      } else {
        if (searchInput) searchInput.value = '';
        if (isGenAI) genaiPresetSearchQuery = '';
        else generationPresetSearchQuery = '';
        searchClearBtn?.classList.add('hidden');
        renderGenerationPresetsUI(isGenAI);
      }
    });

    // Search Input Typing
    searchInput?.addEventListener('input', (e) => {
      const q = e.target.value;
      if (isGenAI) genaiPresetSearchQuery = q;
      else generationPresetSearchQuery = q;

      if (q.trim().length > 0) {
        searchClearBtn?.classList.remove('hidden');
      } else {
        searchClearBtn?.classList.add('hidden');
      }
      renderGenerationPresetsUI(isGenAI);
    });

    // Search Clear Button
    searchClearBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      if (isGenAI) genaiPresetSearchQuery = '';
      else generationPresetSearchQuery = '';
      searchClearBtn.classList.add('hidden');
      renderGenerationPresetsUI(isGenAI);
    });

    // Sort Toggle Button (Date / A-Z)
    sortToggleBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      let currentSort = isGenAI ? genaiPresetSortMode : generationPresetSortMode;
      const nextSort = currentSort === 'default' ? 'name' : 'default';
      if (isGenAI) genaiPresetSortMode = nextSort;
      else generationPresetSortMode = nextSort;

      if (sortLabel) sortLabel.textContent = nextSort === 'name' ? 'A-Z' : 'Date';
      if (sortToggleBtn) {
        sortToggleBtn.dataset.sort = nextSort;
        sortToggleBtn.title = `Sort: ${nextSort === 'name' ? 'A-Z (Alphabetical)' : 'Date (Creation order)'}`;
      }
      renderGenerationPresetsUI(isGenAI);
    });

    // Multi-select cancel button
    cancelSelectBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isGenAI) {
        genaiPresetSelectionMode = false;
        genaiPresetSelectedIds.clear();
        genaiPresetDeleteConfirming = false;
      } else {
        generationPresetSelectionMode = false;
        generationPresetSelectedIds.clear();
        generationPresetDeleteConfirming = false;
      }
      renderGenerationPresetsUI(isGenAI);
    });

    // Multi-select bulk delete button (with smooth expanding confirmation)
    bulkDeleteBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const selectedIds = isGenAI ? genaiPresetSelectedIds : generationPresetSelectedIds;
      const isConfirming = isGenAI ? genaiPresetDeleteConfirming : generationPresetDeleteConfirming;

      if (selectedIds.size === 0) return;

      if (!isConfirming) {
        if (isGenAI) genaiPresetDeleteConfirming = true;
        else generationPresetDeleteConfirming = true;
        updatePresetSelectionBarUI(isGenAI);
      } else {
        // Execute deletion of selected presets
        const count = selectedIds.size;

        currentSettings.generation_presets = currentSettings.generation_presets.filter(p => !selectedIds.has(p.id));

        if (isGenAI && selectedIds.has(currentSettings.active_genai_generation_preset_id)) {
          currentSettings.active_genai_generation_preset_id = 'default';
          applyGenerationPreset('default', true);
        } else if (!isGenAI && selectedIds.has(currentSettings.active_generation_preset_id)) {
          currentSettings.active_generation_preset_id = 'default';
          applyGenerationPreset('default', false);
        }

        if (isGenAI) {
          genaiPresetSelectionMode = false;
          genaiPresetSelectedIds.clear();
          genaiPresetDeleteConfirming = false;
        } else {
          generationPresetSelectionMode = false;
          generationPresetSelectedIds.clear();
          generationPresetDeleteConfirming = false;
        }

        await settingsStore.save({ generation_presets: currentSettings.generation_presets });

        showToast(`Deleted ${count} preset${count > 1 ? 's' : ''}`);
        renderGenerationPresetsUI();
      }
    });
  };

  setupDropdown(false);
  setupDropdown(true);

  // Setup context menu actions
  document.getElementById('btn-ctx-select-preset')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!currentContextMenuPreset) return;
    const { id, isGenAI } = currentContextMenuPreset;
    hidePresetContextMenu();

    if (isGenAI) {
      genaiPresetSelectionMode = true;
      genaiPresetSelectedIds.clear();
      if (!DEFAULT_GENERATION_PRESETS.some(dp => dp.id === id)) {
        genaiPresetSelectedIds.add(id);
      }
      genaiPresetDeleteConfirming = false;
    } else {
      generationPresetSelectionMode = true;
      generationPresetSelectedIds.clear();
      if (!DEFAULT_GENERATION_PRESETS.some(dp => dp.id === id)) {
        generationPresetSelectedIds.add(id);
      }
      generationPresetDeleteConfirming = false;
    }

    renderGenerationPresetsUI(isGenAI);
  });

  document.getElementById('btn-ctx-delete-preset')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!currentContextMenuPreset) return;
    const { id, isGenAI } = currentContextMenuPreset;
    hidePresetContextMenu();

    if (DEFAULT_GENERATION_PRESETS.some(dp => dp.id === id)) {
      showToast('Cannot delete default presets');
      return;
    }

    const preset = currentSettings.generation_presets.find(p => p.id === id);
    const confirm = await showConfirm('Delete Preset', `Delete preset "${preset ? preset.name : ''}"?`);
    if (confirm) {
      currentSettings.generation_presets = currentSettings.generation_presets.filter(p => p.id !== id);
      if (isGenAI && currentSettings.active_genai_generation_preset_id === id) {
        currentSettings.active_genai_generation_preset_id = 'default';
        applyGenerationPreset('default', true);
      } else if (!isGenAI && currentSettings.active_generation_preset_id === id) {
        currentSettings.active_generation_preset_id = 'default';
        applyGenerationPreset('default', false);
      }
      
      await settingsStore.save({ generation_presets: currentSettings.generation_presets });
      
      showToast('Preset deleted');
      renderGenerationPresetsUI();
    }
  });

  // Close menus when clicking outside
  document.addEventListener('click', (e) => {
    hidePresetContextMenu();

    const genWrap = document.getElementById('generation-preset-dropdown-wrap');
    const genaiWrap = document.getElementById('genai-preset-dropdown-wrap');
    if (genWrap && !genWrap.contains(e.target)) {
      document.getElementById('generation-preset-menu')?.classList.add('hidden');
      document.getElementById('btn-generation-preset-trigger')?.classList.remove('open');
      generationPresetSelectionMode = false;
      generationPresetSelectedIds.clear();
      generationPresetDeleteConfirming = false;
    }
    if (genaiWrap && !genaiWrap.contains(e.target)) {
      document.getElementById('genai-preset-menu')?.classList.add('hidden');
      document.getElementById('btn-genai-preset-trigger')?.classList.remove('open');
      genaiPresetSelectionMode = false;
      genaiPresetSelectedIds.clear();
      genaiPresetDeleteConfirming = false;
    }

    const ctxWrap = document.getElementById('context-preset-dropdown-wrap');
    if (ctxWrap && !ctxWrap.contains(e.target)) {
      document.getElementById('context-preset-menu')?.classList.add('hidden');
      document.getElementById('btn-context-preset-trigger')?.classList.remove('open');
    }

    const instWrap = document.getElementById('instruct-preset-dropdown-wrap');
    if (instWrap && !instWrap.contains(e.target)) {
      document.getElementById('instruct-preset-menu')?.classList.add('hidden');
      document.getElementById('btn-instruct-preset-trigger')?.classList.remove('open');
    }
  });
}

function renderGenerationPresetsUI(targetIsGenAI = null) {
  const renderSingle = (isGenAI) => {
    const prefix = isGenAI ? 'genai-' : 'generation-';
    const listEl = document.getElementById(`${prefix}preset-list`);
    const nameEl = document.getElementById(`${prefix}preset-selected-name`);
    if (!listEl) return;

    const activeId = isGenAI ? currentSettings.active_genai_generation_preset_id : currentSettings.active_generation_preset_id;
    const activePreset = currentSettings.generation_presets.find(p => p.id === activeId);
    if (nameEl) {
      nameEl.textContent = activePreset ? activePreset.name : 'Default';
    }

    const isSelectionMode = isGenAI ? genaiPresetSelectionMode : generationPresetSelectionMode;
    const selectedIds = isGenAI ? genaiPresetSelectedIds : generationPresetSelectedIds;

    const searchQuery = (isGenAI ? genaiPresetSearchQuery : generationPresetSearchQuery).trim().toLowerCase();
    const sortMode = isGenAI ? genaiPresetSortMode : generationPresetSortMode;

    let items = [...(currentSettings.generation_presets || [])];

    if (searchQuery) {
      items = items.filter(p => p.name.toLowerCase().includes(searchQuery));
    }

    if (sortMode === 'name') {
      items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }

    listEl.innerHTML = '';

    if (items.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'preset-no-results';
      emptyEl.textContent = searchQuery ? 'No presets match search' : 'No presets available';
      listEl.appendChild(emptyEl);
      updatePresetSelectionBarUI(isGenAI);
      return;
    }

    items.forEach(p => {
      const isSelected = p.id === activeId;
      const isDefault = DEFAULT_GENERATION_PRESETS.some(dp => dp.id === p.id);
      const isChecked = selectedIds.has(p.id);

      const itemBtn = document.createElement('button');
      itemBtn.type = 'button';
      itemBtn.className = `custom-preset-option ${!isSelectionMode && isSelected ? 'active' : ''} ${isSelectionMode ? 'selectable' : ''} ${isChecked ? 'is-selected' : ''}`;
      itemBtn.dataset.id = p.id;

      if (isSelectionMode) {
        itemBtn.innerHTML = `
          <div class="custom-preset-option-left">
            <div class="preset-option-checkbox ${isChecked ? 'checked' : ''} ${isDefault ? 'disabled' : ''}" title="${isDefault ? 'Default presets cannot be deleted' : ''}">
              ${isChecked ? `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" style="width: 9px; height: 9px;">
                  <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
              ` : ''}
            </div>
            <span class="custom-preset-option-title">${p.name}</span>
            ${isDefault ? '<span class="custom-preset-option-badge">Default</span>' : ''}
          </div>
        `;
      } else {
        itemBtn.innerHTML = `
          <div class="custom-preset-option-left">
            <span class="custom-preset-option-title">${p.name}</span>
            ${isDefault ? '<span class="custom-preset-option-badge">Default</span>' : ''}
          </div>
          ${isSelected ? `
            <svg class="custom-preset-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          ` : ''}
        `;
      }

      // Left click handler
      itemBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        hidePresetContextMenu();

        if (isSelectionMode) {
          if (isDefault) {
            showToast('Default presets cannot be deleted');
            return;
          }
          if (selectedIds.has(p.id)) {
            selectedIds.delete(p.id);
          } else {
            selectedIds.add(p.id);
          }
          if (isGenAI) genaiPresetDeleteConfirming = false;
          else generationPresetDeleteConfirming = false;
          renderGenerationPresetsUI(isGenAI);
        } else {
          const menu = document.getElementById(`${prefix}preset-menu`);
          const trigger = document.getElementById(`btn-${prefix}preset-trigger`);
          if (menu) menu.classList.add('hidden');
          if (trigger) trigger.classList.remove('open');

          if (isGenAI) {
            currentSettings.active_genai_generation_preset_id = p.id;
          } else {
            currentSettings.active_generation_preset_id = p.id;
          }

          applyGenerationPreset(p.id, isGenAI);
          renderGenerationPresetsUI(isGenAI);
        }
      });

      // Right click context menu handler
      itemBtn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showPresetContextMenu(e, p.id, isGenAI);
      });

      listEl.appendChild(itemBtn);
    });

    updatePresetSelectionBarUI(isGenAI);
  };

  if (targetIsGenAI === null) {
    renderSingle(false);
    renderSingle(true);
  } else {
    renderSingle(targetIsGenAI);
  }
}

function extractExtendedSamplersFromUI(isGenAI) {
  const prefix = isGenAI ? 'adv-setting-genai-' : 'adv-setting-';
  return {
    typical_p: parseFloat(document.getElementById(`${prefix}typical-p`)?.value ?? 1.0),
    typical_p_enabled: document.getElementById(`${prefix}typical-p-enabled`)?.checked ?? false,
    frequency_penalty: parseFloat(document.getElementById(`${prefix}frequency-penalty`)?.value ?? 0.0),
    frequency_penalty_enabled: document.getElementById(`${prefix}frequency-penalty-enabled`)?.checked ?? false,
    top_a: parseFloat(document.getElementById(`${prefix}top-a`)?.value ?? 0.0),
    top_a_enabled: document.getElementById(`${prefix}top-a-enabled`)?.checked ?? false,
    tfs: parseFloat(document.getElementById(`${prefix}tfs`)?.value ?? 1.0),
    tfs_enabled: document.getElementById(`${prefix}tfs-enabled`)?.checked ?? false,
    mirostat_enabled: document.getElementById(`${prefix}mirostat-enabled`)?.checked ?? false,
    mirostat_mode: parseInt(document.getElementById(`${prefix}mirostat-mode`)?.value ?? 0),
    mirostat_tau: parseFloat(document.getElementById(`${prefix}mirostat-tau`)?.value ?? 5.0),
    mirostat_eta: parseFloat(document.getElementById(`${prefix}mirostat-eta`)?.value ?? 0.1),
    xtc_enabled: document.getElementById(`${prefix}xtc-enabled`)?.checked ?? false,
    xtc_threshold: parseFloat(document.getElementById(`${prefix}xtc-threshold`)?.value ?? 0.1),
    xtc_probability: parseFloat(document.getElementById(`${prefix}xtc-probability`)?.value ?? 0.0),
    dynatemp_enabled: document.getElementById(`${prefix}dynatemp-enabled`)?.checked ?? false,
    dynatemp_min: parseFloat(document.getElementById(`${prefix}dynatemp-min`)?.value ?? 0.65),
    dynatemp_max: parseFloat(document.getElementById(`${prefix}dynatemp-max`)?.value ?? 1.35),
    dynatemp_range: parseFloat(document.getElementById(`${prefix}dynatemp-range`)?.value ?? 0.0),
    dynatemp_exponent: parseFloat(document.getElementById(`${prefix}dynatemp-exponent`)?.value ?? 1.0),
    split_temp_enabled: document.getElementById(`${prefix}split-temp-enabled`)?.checked ?? false,
    thinking_temperature: parseFloat(document.getElementById(`${prefix}thinking-temperature`)?.value ?? 0.9),
    answer_temperature: parseFloat(document.getElementById(`${prefix}answer-temperature`)?.value ?? 0.6),
    top_n_sigma_enabled: document.getElementById(`${prefix}top-n-sigma-enabled`)?.checked ?? false,
    top_n_sigma: parseFloat(document.getElementById(`${prefix}top-n-sigma`)?.value ?? 0.0),
    rep_pen_range_enabled: document.getElementById(`${prefix}rep-pen-range-enabled`)?.checked ?? false,
    rep_pen_range: parseInt(document.getElementById(`${prefix}rep-pen-range`)?.value ?? 0),
    rep_pen_slope: parseFloat(document.getElementById(`${prefix}rep-pen-slope`)?.value ?? 1.0),
    min_tokens_enabled: document.getElementById(`${prefix}min-tokens-enabled`)?.checked ?? false,
    min_tokens: parseInt(document.getElementById(`${prefix}min-tokens`)?.value ?? 0),
    guidance_scale_enabled: document.getElementById(`${prefix}guidance-scale-enabled`)?.checked ?? false,
    guidance_scale: parseFloat(document.getElementById(`${prefix}guidance-scale`)?.value ?? 1.0),
    negative_prompt: document.getElementById(`${prefix}negative-prompt`)?.value || '',
    ignore_eos: document.getElementById(`${prefix}ignore-eos`)?.checked ?? false,
    banned_strings: document.getElementById(`${prefix}banned-strings`)?.value || '',
    logit_bias_enabled: document.getElementById(`${prefix}logit-bias-enabled`)?.checked ?? false,
    logit_bias: document.getElementById(`${prefix}logit-bias`)?.value || ''
  };
}

function applyExtendedSamplersToUI(preset, isGenAI) {
  const prefix = isGenAI ? 'adv-setting-genai-' : 'adv-setting-';
  const valPrefix = isGenAI ? 'adv-genai-' : 'adv-';
  const controlsPrefix = isGenAI ? 'genai-' : '';

  setRangeValue(`${prefix}typical-p`, `${valPrefix}typical-p-value`, preset.typical_p ?? 1.0);
  if (document.getElementById(`${prefix}typical-p-enabled`)) document.getElementById(`${prefix}typical-p-enabled`).checked = preset.typical_p_enabled ?? false;

  setRangeValue(`${prefix}frequency-penalty`, `${valPrefix}frequency-penalty-value`, preset.frequency_penalty ?? 0.0);
  if (document.getElementById(`${prefix}frequency-penalty-enabled`)) document.getElementById(`${prefix}frequency-penalty-enabled`).checked = preset.frequency_penalty_enabled ?? false;

  setRangeValue(`${prefix}top-a`, `${valPrefix}top-a-value`, preset.top_a ?? 0.0);
  if (document.getElementById(`${prefix}top-a-enabled`)) document.getElementById(`${prefix}top-a-enabled`).checked = preset.top_a_enabled ?? false;

  setRangeValue(`${prefix}tfs`, `${valPrefix}tfs-value`, preset.tfs ?? 1.0);
  if (document.getElementById(`${prefix}tfs-enabled`)) document.getElementById(`${prefix}tfs-enabled`).checked = preset.tfs_enabled ?? false;

  const mirostatEnabled = preset.mirostat_enabled ?? false;
  if (document.getElementById(`${prefix}mirostat-enabled`)) {
    document.getElementById(`${prefix}mirostat-enabled`).checked = mirostatEnabled;
    const ctrls = document.getElementById(`${controlsPrefix}mirostat-controls`);
    if (ctrls) ctrls.style.display = mirostatEnabled ? 'flex' : 'none';
  }
  if (document.getElementById(`${prefix}mirostat-mode`)) document.getElementById(`${prefix}mirostat-mode`).value = preset.mirostat_mode ?? 0;
  setRangeValue(`${prefix}mirostat-tau`, `${valPrefix}mirostat-tau-value`, preset.mirostat_tau ?? 5.0);
  setRangeValue(`${prefix}mirostat-eta`, `${valPrefix}mirostat-eta-value`, preset.mirostat_eta ?? 0.1);

  const xtcEnabled = preset.xtc_enabled ?? false;
  if (document.getElementById(`${prefix}xtc-enabled`)) {
    document.getElementById(`${prefix}xtc-enabled`).checked = xtcEnabled;
    const ctrls = document.getElementById(`${controlsPrefix}xtc-controls`);
    if (ctrls) ctrls.style.display = xtcEnabled ? 'flex' : 'none';
  }
  setRangeValue(`${prefix}xtc-threshold`, `${valPrefix}xtc-threshold-value`, preset.xtc_threshold ?? 0.1);
  setRangeValue(`${prefix}xtc-probability`, `${valPrefix}xtc-probability-value`, preset.xtc_probability ?? 0.0);

  const dynatempEnabled = preset.dynatemp_enabled ?? false;
  if (document.getElementById(`${prefix}dynatemp-enabled`)) {
    document.getElementById(`${prefix}dynatemp-enabled`).checked = dynatempEnabled;
    const ctrls = document.getElementById(`${controlsPrefix}dynatemp-controls`);
    if (ctrls) ctrls.style.display = dynatempEnabled ? 'flex' : 'none';
  }
  setRangeValue(`${prefix}dynatemp-min`, `${valPrefix}dynatemp-min-value`, preset.dynatemp_min ?? 0.65);
  setRangeValue(`${prefix}dynatemp-max`, `${valPrefix}dynatemp-max-value`, preset.dynatemp_max ?? 1.35);
  setRangeValue(`${prefix}dynatemp-range`, `${valPrefix}dynatemp-range-value`, preset.dynatemp_range ?? 0.0);
  setRangeValue(`${prefix}dynatemp-exponent`, `${valPrefix}dynatemp-exponent-value`, preset.dynatemp_exponent ?? 1.0);

  const splitTempEnabled = preset.split_temp_enabled ?? false;
  if (document.getElementById(`${prefix}split-temp-enabled`)) {
    document.getElementById(`${prefix}split-temp-enabled`).checked = splitTempEnabled;
    const ctrls = document.getElementById(`${controlsPrefix}split-temp-controls`);
    if (ctrls) ctrls.style.display = splitTempEnabled ? 'flex' : 'none';
  }
  setRangeValue(`${prefix}thinking-temperature`, `${valPrefix}thinking-temperature-value`, preset.thinking_temperature ?? 0.9);
  setRangeValue(`${prefix}answer-temperature`, `${valPrefix}answer-temperature-value`, preset.answer_temperature ?? 0.6);

  if (document.getElementById(`${prefix}top-n-sigma-enabled`)) document.getElementById(`${prefix}top-n-sigma-enabled`).checked = preset.top_n_sigma_enabled ?? false;
  setRangeValue(`${prefix}top-n-sigma`, `${valPrefix}top-n-sigma-value`, preset.top_n_sigma ?? 0.0);

  const repPenRangeEnabled = preset.rep_pen_range_enabled ?? false;
  if (document.getElementById(`${prefix}rep-pen-range-enabled`)) {
    document.getElementById(`${prefix}rep-pen-range-enabled`).checked = repPenRangeEnabled;
    const ctrls = document.getElementById(`${controlsPrefix}rep-pen-range-controls`);
    if (ctrls) ctrls.style.display = repPenRangeEnabled ? 'flex' : 'none';
  }
  setRangeValue(`${prefix}rep-pen-range`, `${valPrefix}rep-pen-range-value`, preset.rep_pen_range ?? 0);
  setRangeValue(`${prefix}rep-pen-slope`, `${valPrefix}rep-pen-slope-value`, preset.rep_pen_slope ?? 1.0);

  if (document.getElementById(`${prefix}min-tokens-enabled`)) document.getElementById(`${prefix}min-tokens-enabled`).checked = preset.min_tokens_enabled ?? false;
  setRangeValue(`${prefix}min-tokens`, `${valPrefix}min-tokens-value`, preset.min_tokens ?? 0);

  const guidanceScaleEnabled = preset.guidance_scale_enabled ?? false;
  if (document.getElementById(`${prefix}guidance-scale-enabled`)) {
    document.getElementById(`${prefix}guidance-scale-enabled`).checked = guidanceScaleEnabled;
    const ctrls = document.getElementById(`${controlsPrefix}guidance-scale-controls`);
    if (ctrls) ctrls.style.display = guidanceScaleEnabled ? 'flex' : 'none';
  }
  setRangeValue(`${prefix}guidance-scale`, `${valPrefix}guidance-scale-value`, preset.guidance_scale ?? 1.0);

  if (document.getElementById(`${prefix}negative-prompt`)) document.getElementById(`${prefix}negative-prompt`).value = preset.negative_prompt ?? '';
  if (document.getElementById(`${prefix}ignore-eos`)) document.getElementById(`${prefix}ignore-eos`).checked = preset.ignore_eos ?? false;
  if (document.getElementById(`${prefix}banned-strings`)) document.getElementById(`${prefix}banned-strings`).value = preset.banned_strings ?? '';
  if (document.getElementById(`${prefix}logit-bias-enabled`)) document.getElementById(`${prefix}logit-bias-enabled`).checked = preset.logit_bias_enabled ?? false;
  if (document.getElementById(`${prefix}logit-bias`)) {
    const biasVal = preset.logit_bias ?? '';
    document.getElementById(`${prefix}logit-bias`).value = typeof biasVal === 'object' ? JSON.stringify(biasVal) : String(biasVal);
  }
}

function applyGenerationPreset(presetId, isGenAI) {
  const preset = currentSettings.generation_presets.find(p => p.id === presetId);
  if (!preset) return;
  
  if (isGenAI) {
    currentSettings.active_genai_generation_preset_id = presetId;
    isGenAIPresetSync = preset.is_sync ?? true;
    currentGenAIPresetMode = isGenAIPresetSync ? 'none' : (preset.preset_mode || 'none');
    if (typeof updateGenAIPresetModeUI === 'function') updateGenAIPresetModeUI();

    const source = (!isGenAIPresetSync && currentGenAIPresetMode === 'thinking') 
      ? { ...preset, ...(preset.thinking_settings || {}) } 
      : preset;

    const compEl = document.getElementById('adv-setting-genai-completion-mode');
    if (compEl) {
      const compVal = preset.completion_mode || source.completion_mode || 'chat_completion';
      compEl.value = compVal;
      const grp = document.getElementById('genai-text-completion-templates-group');
      if (grp) grp.style.display = compVal === 'text_completion' ? 'flex' : 'none';
    }
    const instEl = document.getElementById('adv-setting-genai-instruct-template-select');
    if (instEl) instEl.value = preset.active_instruct_template_id || source.active_instruct_template_id || 'gemma2';
    const ctxEl = document.getElementById('adv-setting-genai-context-template-select');
    if (ctxEl) ctxEl.value = preset.active_context_template_id || source.active_context_template_id || 'gemma2';
    setRangeValue('adv-setting-genai-max-tokens', 'adv-genai-max-tokens-value', source.max_tokens);
    setRangeValue('adv-setting-genai-temperature', 'adv-genai-temperature-value', source.temperature);
    setRangeValue('adv-setting-genai-top-p', 'adv-genai-top-p-value', source.top_p);
    setRangeValue('adv-setting-genai-top-k', 'adv-genai-top-k-value', source.top_k);
    setRangeValue('adv-setting-genai-rep-penalty', 'adv-genai-rep-penalty-value', source.rep_penalty);
    setRangeValue('adv-setting-genai-smoothing-factor', 'adv-genai-smoothing-factor-value', source.smoothing_factor || 0);
    setRangeValue('adv-setting-genai-min-p', 'adv-genai-min-p-value', source.min_p ?? 0.05);
    if (document.getElementById('adv-setting-genai-min-p-enabled')) document.getElementById('adv-setting-genai-min-p-enabled').checked = source.min_p_enabled ?? true;
    setRangeValue('adv-setting-genai-adaptive-target', 'adv-genai-adaptive-target-value', source.adaptive_target || 0.8);
    if (document.getElementById('adv-setting-genai-adaptive-target-enabled')) document.getElementById('adv-setting-genai-adaptive-target-enabled').checked = source.adaptive_target_enabled ?? true;
    setRangeValue('adv-setting-genai-adaptive-decay', 'adv-genai-adaptive-decay-value', source.adaptive_decay || 0.9);
    if (document.getElementById('adv-setting-genai-adaptive-decay-enabled')) document.getElementById('adv-setting-genai-adaptive-decay-enabled').checked = source.adaptive_decay_enabled ?? true;
    setRangeValue('adv-setting-genai-presence-penalty', 'adv-genai-presence-penalty-value', source.presence_penalty ?? 0);
    if (document.getElementById('adv-setting-genai-force-reasoning')) document.getElementById('adv-setting-genai-force-reasoning').checked = source.force_reasoning ?? false;
    if (document.getElementById('adv-setting-genai-reasoning-open')) document.getElementById('adv-setting-genai-reasoning-open').value = source.reasoning_tag_open || '<think>';
    if (document.getElementById('adv-setting-genai-reasoning-close')) document.getElementById('adv-setting-genai-reasoning-close').value = source.reasoning_tag_close || '</think>';
    if (document.getElementById('adv-setting-genai-jailbreak-always')) document.getElementById('adv-setting-genai-jailbreak-always').checked = source.jailbreak_always ?? false;
    if (document.getElementById('adv-setting-genai-jailbreak-prefill')) document.getElementById('adv-setting-genai-jailbreak-prefill').value = source.jailbreak_prefill || '';
    
    const genaiDryEnabled = source.dry_multiplier_enabled ?? false;
    if (document.getElementById('adv-setting-genai-dry-enabled')) {
      document.getElementById('adv-setting-genai-dry-enabled').checked = genaiDryEnabled;
      const ctrls = document.getElementById('genai-dry-sampler-controls');
      if (ctrls) ctrls.style.display = genaiDryEnabled ? 'flex' : 'none';
    }
    setRangeValue('adv-setting-genai-dry-multiplier', 'adv-genai-dry-multiplier-value', source.dry_multiplier ?? 0.8);
    setRangeValue('adv-setting-genai-dry-base', 'adv-genai-dry-base-value', source.dry_base ?? 1.75);
    setRangeValue('adv-setting-genai-dry-allowed-length', 'adv-genai-dry-allowed-length-value', source.dry_allowed_length ?? 2);
    const genaiBreakersInput = document.getElementById('adv-setting-genai-dry-sequence-breakers');
    if (genaiBreakersInput) {
      const genaiBreakersVal = source.dry_sequence_breakers || ["\n", ":", "\"", "*"];
      genaiBreakersInput.value = typeof genaiBreakersVal === 'string' ? genaiBreakersVal : JSON.stringify(genaiBreakersVal);
    }

    const genaiSystemPromptEl = document.getElementById('adv-setting-genai-system-prompt');
    if (genaiSystemPromptEl) {
      genaiSystemPromptEl.value = (source && source.genai_system_prompt_addition) ? source.genai_system_prompt_addition : (currentSettings.genai_system_prompt_addition || '');
    }

    applyExtendedSamplersToUI(source, true);
  } else {
    currentSettings.active_generation_preset_id = presetId;
    isGenerationPresetSync = preset.is_sync ?? true;
    currentGenerationPresetMode = isGenerationPresetSync ? 'none' : (preset.preset_mode || 'none');
    if (typeof updateGenerationPresetModeUI === 'function') updateGenerationPresetModeUI();

    const source = (!isGenerationPresetSync && currentGenerationPresetMode === 'thinking') 
      ? { ...preset, ...(preset.thinking_settings || {}) } 
      : preset;

    const compEl = document.getElementById('adv-setting-completion-mode');
    if (compEl) {
      const compVal = preset.completion_mode || source.completion_mode || 'chat_completion';
      compEl.value = compVal;
      const grp = document.getElementById('text-completion-templates-group');
      if (grp) grp.style.display = compVal === 'text_completion' ? 'flex' : 'none';
    }
    const instEl = document.getElementById('adv-setting-instruct-template-select');
    if (instEl) instEl.value = preset.active_instruct_template_id || source.active_instruct_template_id || 'gemma2';
    const ctxEl = document.getElementById('adv-setting-context-template-select');
    if (ctxEl) ctxEl.value = preset.active_context_template_id || source.active_context_template_id || 'gemma2';
    setRangeValue('adv-setting-max-tokens', 'adv-max-tokens-value', source.max_tokens);
    setRangeValue('adv-setting-temperature', 'adv-temperature-value', source.temperature);
    setRangeValue('adv-setting-top-p', 'adv-top-p-value', source.top_p);
    setRangeValue('adv-setting-top-k', 'adv-top-k-value', source.top_k);
    setRangeValue('adv-setting-rep-penalty', 'adv-rep-penalty-value', source.rep_penalty);
    setRangeValue('adv-setting-smoothing-factor', 'adv-smoothing-factor-value', source.smoothing_factor || 0);
    setRangeValue('adv-setting-min-p', 'adv-min-p-value', source.min_p ?? 0.05);
    if (document.getElementById('adv-setting-min-p-enabled')) document.getElementById('adv-setting-min-p-enabled').checked = source.min_p_enabled ?? true;
    setRangeValue('adv-setting-adaptive-target', 'adv-adaptive-target-value', source.adaptive_target || 0.8);
    if (document.getElementById('adv-setting-adaptive-target-enabled')) document.getElementById('adv-setting-adaptive-target-enabled').checked = source.adaptive_target_enabled ?? true;
    setRangeValue('adv-setting-adaptive-decay', 'adv-adaptive-decay-value', source.adaptive_decay || 0.9);
    if (document.getElementById('adv-setting-adaptive-decay-enabled')) document.getElementById('adv-setting-adaptive-decay-enabled').checked = source.adaptive_decay_enabled ?? true;
    setRangeValue('adv-setting-presence-penalty', 'adv-presence-penalty-value', source.presence_penalty ?? 0);
    if (document.getElementById('adv-setting-force-reasoning')) document.getElementById('adv-setting-force-reasoning').checked = source.force_reasoning ?? false;
    if (document.getElementById('adv-setting-reasoning-open')) document.getElementById('adv-setting-reasoning-open').value = source.reasoning_tag_open || '<think>';
    if (document.getElementById('adv-setting-reasoning-close')) document.getElementById('adv-setting-reasoning-close').value = source.reasoning_tag_close || '</think>';
    if (document.getElementById('adv-setting-jailbreak-always')) document.getElementById('adv-setting-jailbreak-always').checked = source.jailbreak_always ?? false;
    if (document.getElementById('adv-setting-jailbreak-prefill')) document.getElementById('adv-setting-jailbreak-prefill').value = source.jailbreak_prefill || '';
    
    const dryEnabled = source.dry_multiplier_enabled ?? false;
    if (document.getElementById('adv-setting-dry-enabled')) {
      document.getElementById('adv-setting-dry-enabled').checked = dryEnabled;
      const ctrls = document.getElementById('dry-sampler-controls');
      if (ctrls) ctrls.style.display = dryEnabled ? 'flex' : 'none';
    }
    setRangeValue('adv-setting-dry-multiplier', 'adv-dry-multiplier-value', source.dry_multiplier ?? 0.8);
    setRangeValue('adv-setting-dry-base', 'adv-dry-base-value', source.dry_base ?? 1.75);
    setRangeValue('adv-setting-dry-allowed-length', 'adv-dry-allowed-length-value', source.dry_allowed_length ?? 2);
    const breakersInput = document.getElementById('adv-setting-dry-sequence-breakers');
    if (breakersInput) {
      const breakersVal = source.dry_sequence_breakers || ["\n", ":", "\"", "*"];
      breakersInput.value = typeof breakersVal === 'string' ? breakersVal : JSON.stringify(breakersVal);
    }

    applyExtendedSamplersToUI(source, false);
  }
  updateAllToggleVisualStates();
}

function saveAsNewGenerationPreset(isGenAI) {
  const name = window.prompt("Enter name for new preset:", "Custom Preset");
  if (!name) return;
  
  const id = 'custom_gen_' + Date.now();
  const preset = { id, name };
  
  if (isGenAI) {
    preset.is_sync = true;
    isGenAIPresetSync = true;
    currentGenAIPresetMode = 'none';
    if (typeof updateGenAIPresetModeUI === 'function') updateGenAIPresetModeUI();
    preset.completion_mode = document.getElementById('adv-setting-genai-completion-mode')?.value || 'chat_completion';
    preset.active_instruct_template_id = document.getElementById('adv-setting-genai-instruct-template-select')?.value || 'gemma2';
    preset.active_context_template_id = document.getElementById('adv-setting-genai-context-template-select')?.value || 'gemma2';
    preset.max_tokens = parseInt(document.getElementById('adv-setting-genai-max-tokens').value);
    preset.temperature = parseFloat(document.getElementById('adv-setting-genai-temperature').value);
    preset.top_p = parseFloat(document.getElementById('adv-setting-genai-top-p').value);
    preset.top_k = parseInt(document.getElementById('adv-setting-genai-top-k').value);
    preset.rep_penalty = parseFloat(document.getElementById('adv-setting-genai-rep-penalty').value);
    preset.smoothing_factor = parseFloat(document.getElementById('adv-setting-genai-smoothing-factor').value);
    preset.min_p = parseFloat(document.getElementById('adv-setting-genai-min-p').value);
    preset.min_p_enabled = document.getElementById('adv-setting-genai-min-p-enabled')?.checked ?? true;
    preset.adaptive_target = parseFloat(document.getElementById('adv-setting-genai-adaptive-target').value);
    preset.adaptive_target_enabled = document.getElementById('adv-setting-genai-adaptive-target-enabled')?.checked ?? true;
    preset.adaptive_decay = parseFloat(document.getElementById('adv-setting-genai-adaptive-decay').value);
    preset.adaptive_decay_enabled = document.getElementById('adv-setting-genai-adaptive-decay-enabled')?.checked ?? true;
    preset.presence_penalty = parseFloat(document.getElementById('adv-setting-genai-presence-penalty').value);
    preset.force_reasoning = document.getElementById('adv-setting-genai-force-reasoning')?.checked ?? false;
    preset.reasoning_tag_open = document.getElementById('adv-setting-genai-reasoning-open')?.value || '<think>';
    preset.reasoning_tag_close = document.getElementById('adv-setting-genai-reasoning-close')?.value || '</think>';
    preset.jailbreak_always = document.getElementById('adv-setting-genai-jailbreak-always')?.checked ?? false;
    preset.jailbreak_prefill = document.getElementById('adv-setting-genai-jailbreak-prefill')?.value || '';
    preset.dry_multiplier_enabled = document.getElementById('adv-setting-genai-dry-enabled')?.checked ?? false;
    preset.dry_multiplier = parseFloat(document.getElementById('adv-setting-genai-dry-multiplier').value);
    preset.dry_base = parseFloat(document.getElementById('adv-setting-genai-dry-base').value);
    preset.dry_allowed_length = parseInt(document.getElementById('adv-setting-genai-dry-allowed-length').value);
    let breakers = document.getElementById('adv-setting-genai-dry-sequence-breakers')?.value || '["\\n", ":", "\\"", "*"]';
    try {
      preset.dry_sequence_breakers = JSON.parse(breakers);
    } catch (e) {
      preset.dry_sequence_breakers = ["\n", ":", "\"", "*"];
    }
    preset.genai_system_prompt_addition = document.getElementById('adv-setting-genai-system-prompt')?.value.trim() || '';
    Object.assign(preset, extractExtendedSamplersFromUI(true));
    currentSettings.active_genai_generation_preset_id = id;
  } else {
    preset.is_sync = true;
    isGenerationPresetSync = true;
    currentGenerationPresetMode = 'none';
    if (typeof updateGenerationPresetModeUI === 'function') updateGenerationPresetModeUI();
    preset.completion_mode = document.getElementById('adv-setting-completion-mode')?.value || 'chat_completion';
    preset.active_instruct_template_id = document.getElementById('adv-setting-instruct-template-select')?.value || 'gemma2';
    preset.active_context_template_id = document.getElementById('adv-setting-context-template-select')?.value || 'gemma2';
    preset.max_tokens = parseInt(document.getElementById('adv-setting-max-tokens').value);
    preset.temperature = parseFloat(document.getElementById('adv-setting-temperature').value);
    preset.top_p = parseFloat(document.getElementById('adv-setting-top-p').value);
    preset.top_k = parseInt(document.getElementById('adv-setting-top-k').value);
    preset.rep_penalty = parseFloat(document.getElementById('adv-setting-rep-penalty').value);
    preset.smoothing_factor = parseFloat(document.getElementById('adv-setting-smoothing-factor').value);
    preset.min_p = parseFloat(document.getElementById('adv-setting-min-p').value);
    preset.min_p_enabled = document.getElementById('adv-setting-min-p-enabled')?.checked ?? true;
    preset.adaptive_target = parseFloat(document.getElementById('adv-setting-adaptive-target').value);
    preset.adaptive_target_enabled = document.getElementById('adv-setting-adaptive-target-enabled')?.checked ?? true;
    preset.adaptive_decay = parseFloat(document.getElementById('adv-setting-adaptive-decay').value);
    preset.adaptive_decay_enabled = document.getElementById('adv-setting-adaptive-decay-enabled')?.checked ?? true;
    preset.presence_penalty = parseFloat(document.getElementById('adv-setting-presence-penalty').value);
    preset.force_reasoning = document.getElementById('adv-setting-force-reasoning')?.checked ?? false;
    preset.reasoning_tag_open = document.getElementById('adv-setting-reasoning-open')?.value || '<think>';
    preset.reasoning_tag_close = document.getElementById('adv-setting-reasoning-close')?.value || '</think>';
    preset.jailbreak_always = document.getElementById('adv-setting-jailbreak-always')?.checked ?? false;
    preset.jailbreak_prefill = document.getElementById('adv-setting-jailbreak-prefill')?.value || '';
    preset.dry_multiplier_enabled = document.getElementById('adv-setting-dry-enabled')?.checked ?? false;
    preset.dry_multiplier = parseFloat(document.getElementById('adv-setting-dry-multiplier').value);
    preset.dry_base = parseFloat(document.getElementById('adv-setting-dry-base').value);
    preset.dry_allowed_length = parseInt(document.getElementById('adv-setting-dry-allowed-length').value);
    let breakers = document.getElementById('adv-setting-dry-sequence-breakers')?.value || '["\\n", ":", "\\"", "*"]';
    try {
      preset.dry_sequence_breakers = JSON.parse(breakers);
    } catch (e) {
      preset.dry_sequence_breakers = ["\n", ":", "\"", "*"];
    }
    Object.assign(preset, extractExtendedSamplersFromUI(false));
    currentSettings.active_generation_preset_id = id;
  }
  
  currentSettings.generation_presets.push(preset);
  renderGenerationPresetsUI();
}

async function deleteGenerationPreset(isGenAI) {
  const activeId = isGenAI ? currentSettings.active_genai_generation_preset_id : currentSettings.active_generation_preset_id;
  if (!activeId || activeId.startsWith('default') || activeId.startsWith('glm') || activeId.startsWith('qwen') || activeId.startsWith('gemma')) {
    showToast("Cannot delete default presets");
    return;
  }
  
  const confirm = await showConfirm('Delete Preset', 'Delete this generation preset?');
  if (confirm) {
    currentSettings.generation_presets = currentSettings.generation_presets.filter(p => p.id !== activeId);
    if (isGenAI) {
      currentSettings.active_genai_generation_preset_id = 'default';
      applyGenerationPreset('default', true);
    } else {
      currentSettings.active_generation_preset_id = 'default';
      applyGenerationPreset('default', false);
    }
    await settingsStore.save({ generation_presets: currentSettings.generation_presets });
    renderGenerationPresetsUI();
  }
}

async function resetGenerationPreset(isGenAI) {
  const activeId = isGenAI ? currentSettings.active_genai_generation_preset_id : currentSettings.active_generation_preset_id;
  const originalPreset = DEFAULT_GENERATION_PRESETS.find(p => p.id === activeId);
  if (!originalPreset) {
    showToast("Only standard presets can be reset to default");
    return;
  }

  const confirm = await showConfirm('Reset Preset', `Reset "${originalPreset.name}" to its standard factory values?`);
  if (confirm) {
    const presetIndex = currentSettings.generation_presets.findIndex(p => p.id === activeId);
    if (presetIndex !== -1) {
      currentSettings.generation_presets[presetIndex] = JSON.parse(JSON.stringify(originalPreset));
      applyGenerationPreset(activeId, isGenAI);
      showToast('Preset reset to defaults');
    }
  }
}

function renderPresets() {
  presetsList.innerHTML = '';
  currentSettings.system_prompt_presets.forEach(preset => {
    const item = document.createElement('div');
    item.className = `preset-item ${preset.id === editingPresetId ? 'active' : ''}`;
    item.dataset.id = preset.id;

    const isDefault = preset.id.startsWith('default-');

    item.innerHTML = `
      <span class="preset-item-name">${preset.name}</span>
      ${!isDefault ? `
        <button class="btn-delete-preset btn-icon" title="Delete preset">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
          </svg>
        </button>
      ` : ''}
    `;

    item.addEventListener('click', (e) => {
      if (e.target.closest('.btn-delete-preset')) {
        deletePreset(preset.id);
        return;
      }
      selectPreset(preset.id);
    });

    presetsList.appendChild(item);
  });
}

function selectPreset(id) {
  editingPresetId = id;
  currentSettings.active_system_prompt_preset_id = id;
  const preset = currentSettings.system_prompt_presets.find(p => p.id === id);
  if (preset) {
    presetNameInput.value = preset.name;
    presetContentInput.value = preset.content;

    const isDefault = id.startsWith('default-');
    presetNameInput.disabled = isDefault;
    presetContentInput.disabled = isDefault;
  }
  renderPresets();
}

function createNewPreset() {
  const id = 'custom-' + Date.now();
  const newPreset = {
    id,
    name: 'New Preset',
    content: "Write {{char}}'s next reply..."
  };
  currentSettings.system_prompt_presets.push(newPreset);
  selectPreset(id);
}

async function deletePreset(id) {
  if (id.startsWith('default-')) return;

  const confirm = await showConfirm('Delete Preset', 'Are you sure you want to delete this preset?');
  if (confirm) {
    currentSettings.system_prompt_presets = currentSettings.system_prompt_presets.filter(p => p.id !== id);
    if (editingPresetId === id) {
      selectPreset(currentSettings.system_prompt_presets[0].id);
    } else {
      renderPresets();
    }
  }
}

function updateEditingPreset() {
  const preset = currentSettings.system_prompt_presets.find(p => p.id === editingPresetId);
  if (preset && !editingPresetId.startsWith('default-')) {
    preset.name = presetNameInput.value;
    preset.content = presetContentInput.value;
    renderPresets(); // Update name in list
  }
}

function ensureStepSupportsValue(input, numVal) {
  if (!input || !Number.isFinite(numVal)) return;
  if (!input.dataset.baseStep) {
    input.dataset.baseStep = input.step || '1';
  }
  const baseStep = parseFloat(input.dataset.baseStep);
  const min = parseFloat(input.min);
  if (!Number.isFinite(baseStep) || baseStep <= 0) return;

  const offset = Number.isFinite(min) ? (numVal - min) : numVal;
  const remainder = Math.abs(offset / baseStep - Math.round(offset / baseStep));
  if (remainder < 1e-6) {
    input.step = input.dataset.baseStep;
  } else if (Number.isInteger(numVal) && Number.isInteger(baseStep)) {
    input.step = '1';
  } else {
    input.step = 'any';
  }
}

function formatRangeBadgeValue(input) {
  if (!input) return '';
  const baseStepStr = input.dataset.baseStep || input.step || '1';
  const baseStep = parseFloat(baseStepStr) || 1;
  const val = parseFloat(input.value);
  if (!Number.isFinite(val)) return '0';
  if (baseStep >= 1 && Number.isInteger(parseFloat(input.min))) {
    return Math.round(val).toString();
  }
  if (baseStep < 1) {
    const rounded = Number(val.toFixed(2));
    if (Math.abs(val - rounded) > 1e-9) {
      return val.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    }
    return val.toFixed(2);
  }
  return val.toString();
}

function setupRangeInput(inputId, valueId, isGenAI = null) {
  const input = document.getElementById(inputId);
  const valueEl = document.getElementById(valueId);
  if (!input || !valueEl) return;

  if (!input.dataset.baseStep) {
    input.dataset.baseStep = input.step || '1';
  }

  input.addEventListener('pointerdown', () => {
    if (input.dataset.baseStep && input.step !== input.dataset.baseStep) {
      input.step = input.dataset.baseStep;
    }
  });

  input.addEventListener('input', () => {
    valueEl.textContent = formatRangeBadgeValue(input);
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const val = parseFloat(input.value);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--range-fill', `${pct}%`);
    
    if (isGenAI !== null && currentSettings?.active_generation_preset_id === currentSettings?.active_genai_generation_preset_id) {
      const otherInputId = isGenAI ? inputId.replace('adv-setting-genai-', 'adv-setting-') : inputId.replace('adv-setting-', 'adv-setting-genai-');
      const otherValueId = isGenAI ? valueId.replace('adv-genai-', 'adv-') : valueId.replace('adv-', 'adv-genai-');
      const otherInput = document.getElementById(otherInputId);
      const otherValueEl = document.getElementById(otherValueId);
      if (otherInput) {
        ensureStepSupportsValue(otherInput, val);
        otherInput.value = input.value;
        const oMin = parseFloat(otherInput.min);
        const oMax = parseFloat(otherInput.max);
        const oPct = oMax > oMin ? ((val - oMin) / (oMax - oMin)) * 100 : 0;
        otherInput.style.setProperty('--range-fill', `${oPct}%`);
      }
      if (otherValueEl) {
        otherValueEl.textContent = formatRangeBadgeValue(input);
      }
    }

    if (isGenAI !== null) {
      updateActiveGenerationPreset(isGenAI);
    }
  });

  // Click badge to type an exact value from the keyboard
  valueEl.classList.add('sampler-badge-editable');
  valueEl.title = 'Click to enter value';

  valueEl.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (valueEl.classList.contains('is-editing')) return;

    const currentText = formatRangeBadgeValue(input);
    const sizer = document.createElement('span');
    sizer.className = 'sampler-badge-sizer';
    sizer.dataset.value = currentText;

    const editor = document.createElement('input');
    editor.type = 'text';
    editor.size = 1;
    editor.inputMode = 'decimal';
    editor.className = 'sampler-badge-input';
    editor.value = currentText;

    sizer.appendChild(editor);
    valueEl.classList.add('is-editing');
    valueEl.textContent = '';
    valueEl.appendChild(sizer);
    editor.focus();
    editor.select();

    editor.addEventListener('input', () => {
      sizer.dataset.value = editor.value;
    });

    let finished = false;
    const finish = (commit) => {
      if (finished) return;
      finished = true;

      const raw = editor.value.trim().replace(',', '.');
      sizer.remove();
      valueEl.classList.remove('is-editing');

      if (!commit || raw === '') {
        valueEl.textContent = formatRangeBadgeValue(input);
        return;
      }

      let parsed = Number(raw);
      if (!Number.isFinite(parsed)) {
        valueEl.textContent = formatRangeBadgeValue(input);
        return;
      }

      const min = parseFloat(input.min);
      const max = parseFloat(input.max);
      if (Number.isFinite(min) && parsed < min) parsed = min;
      if (Number.isFinite(max) && parsed > max) parsed = max;

      const baseStep = parseFloat(input.dataset.baseStep || input.step) || 1;
      if (baseStep >= 1 && Number.isInteger(min)) {
        parsed = Math.round(parsed);
      }

      ensureStepSupportsValue(input, parsed);
      input.value = String(parsed);
      valueEl.textContent = formatRangeBadgeValue(input);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };

    editor.addEventListener('click', (ev) => ev.stopPropagation());
    editor.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        finish(true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        finish(false);
      }
    });
    editor.addEventListener('blur', () => finish(true));
  });
}

function updateActiveGenerationPreset(isGenAI) {
  const activeId = isGenAI ? currentSettings.active_genai_generation_preset_id : currentSettings.active_generation_preset_id;
  if (!activeId) return;

  const preset = currentSettings.generation_presets.find(p => p.id === activeId);
  if (!preset) return;

  if (isGenAI) {
    preset.preset_mode = currentGenAIPresetMode;
    let target = preset;
    if (!preset.is_sync && currentGenAIPresetMode === 'thinking') {
      if (!preset.thinking_settings) preset.thinking_settings = clonePresetSettings(preset);
      target = preset.thinking_settings;
    }

    const compModeVal = document.getElementById('adv-setting-genai-completion-mode')?.value;
    if (compModeVal) {
      preset.completion_mode = compModeVal;
      if (preset.thinking_settings) preset.thinking_settings.completion_mode = compModeVal;
    }
    const instructVal = document.getElementById('adv-setting-genai-instruct-template-select')?.value;
    if (instructVal) {
      preset.active_instruct_template_id = instructVal;
      if (preset.thinking_settings) preset.thinking_settings.active_instruct_template_id = instructVal;
    }
    const contextVal = document.getElementById('adv-setting-genai-context-template-select')?.value;
    if (contextVal) {
      preset.active_context_template_id = contextVal;
      if (preset.thinking_settings) preset.thinking_settings.active_context_template_id = contextVal;
    }

    target.max_tokens = parseInt(document.getElementById('adv-setting-genai-max-tokens').value);
    target.temperature = parseFloat(document.getElementById('adv-setting-genai-temperature').value);
    target.top_p = parseFloat(document.getElementById('adv-setting-genai-top-p').value);
    target.top_k = parseInt(document.getElementById('adv-setting-genai-top-k').value);
    target.rep_penalty = parseFloat(document.getElementById('adv-setting-genai-rep-penalty').value);
    target.smoothing_factor = parseFloat(document.getElementById('adv-setting-genai-smoothing-factor').value);
    target.min_p = parseFloat(document.getElementById('adv-setting-genai-min-p').value);
    target.min_p_enabled = document.getElementById('adv-setting-genai-min-p-enabled')?.checked ?? true;
    target.adaptive_target = parseFloat(document.getElementById('adv-setting-genai-adaptive-target').value);
    target.adaptive_target_enabled = document.getElementById('adv-setting-genai-adaptive-target-enabled')?.checked ?? true;
    target.adaptive_decay = parseFloat(document.getElementById('adv-setting-genai-adaptive-decay').value);
    target.adaptive_decay_enabled = document.getElementById('adv-setting-genai-adaptive-decay-enabled')?.checked ?? true;
    target.presence_penalty = parseFloat(document.getElementById('adv-setting-genai-presence-penalty').value);
    target.force_reasoning = document.getElementById('adv-setting-genai-force-reasoning')?.checked ?? false;
    target.reasoning_tag_open = document.getElementById('adv-setting-genai-reasoning-open')?.value || '<think>';
    target.reasoning_tag_close = document.getElementById('adv-setting-genai-reasoning-close')?.value || '</think>';
    target.jailbreak_always = document.getElementById('adv-setting-genai-jailbreak-always')?.checked ?? false;
    target.jailbreak_prefill = document.getElementById('adv-setting-genai-jailbreak-prefill')?.value || '';
    target.dry_multiplier_enabled = document.getElementById('adv-setting-genai-dry-enabled')?.checked ?? false;
    target.dry_multiplier = parseFloat(document.getElementById('adv-setting-genai-dry-multiplier').value);
    target.dry_base = parseFloat(document.getElementById('adv-setting-genai-dry-base').value);
    target.dry_allowed_length = parseInt(document.getElementById('adv-setting-genai-dry-allowed-length').value);
    let breakers = document.getElementById('adv-setting-genai-dry-sequence-breakers')?.value || '["\\n", ":", "\\"", "*"]';
    try {
      target.dry_sequence_breakers = JSON.parse(breakers);
    } catch (e) {
      target.dry_sequence_breakers = ["\n", ":", "\"", "*"];
    }
    target.genai_system_prompt_addition = document.getElementById('adv-setting-genai-system-prompt')?.value.trim() || '';
    Object.assign(target, extractExtendedSamplersFromUI(true));

    if (preset.is_sync) {
      preset.thinking_settings = clonePresetSettings(preset);
    }
  } else {
    preset.preset_mode = currentGenerationPresetMode;
    let target = preset;
    if (!preset.is_sync && currentGenerationPresetMode === 'thinking') {
      if (!preset.thinking_settings) preset.thinking_settings = clonePresetSettings(preset);
      target = preset.thinking_settings;
    }

    const compModeVal = document.getElementById('adv-setting-completion-mode')?.value;
    if (compModeVal) {
      preset.completion_mode = compModeVal;
      if (preset.thinking_settings) preset.thinking_settings.completion_mode = compModeVal;
    }
    const instructVal = document.getElementById('adv-setting-instruct-template-select')?.value;
    if (instructVal) {
      preset.active_instruct_template_id = instructVal;
      if (preset.thinking_settings) preset.thinking_settings.active_instruct_template_id = instructVal;
    }
    const contextVal = document.getElementById('adv-setting-context-template-select')?.value;
    if (contextVal) {
      preset.active_context_template_id = contextVal;
      if (preset.thinking_settings) preset.thinking_settings.active_context_template_id = contextVal;
    }

    target.max_tokens = parseInt(document.getElementById('adv-setting-max-tokens').value);
    target.temperature = parseFloat(document.getElementById('adv-setting-temperature').value);
    target.top_p = parseFloat(document.getElementById('adv-setting-top-p').value);
    target.top_k = parseInt(document.getElementById('adv-setting-top-k').value);
    target.rep_penalty = parseFloat(document.getElementById('adv-setting-rep-penalty').value);
    target.smoothing_factor = parseFloat(document.getElementById('adv-setting-smoothing-factor').value);
    target.min_p = parseFloat(document.getElementById('adv-setting-min-p').value);
    target.min_p_enabled = document.getElementById('adv-setting-min-p-enabled')?.checked ?? true;
    target.adaptive_target = parseFloat(document.getElementById('adv-setting-adaptive-target').value);
    target.adaptive_target_enabled = document.getElementById('adv-setting-adaptive-target-enabled')?.checked ?? true;
    target.adaptive_decay = parseFloat(document.getElementById('adv-setting-adaptive-decay').value);
    target.adaptive_decay_enabled = document.getElementById('adv-setting-adaptive-decay-enabled')?.checked ?? true;
    target.presence_penalty = parseFloat(document.getElementById('adv-setting-presence-penalty').value);
    target.force_reasoning = document.getElementById('adv-setting-force-reasoning')?.checked ?? false;
    target.reasoning_tag_open = document.getElementById('adv-setting-reasoning-open')?.value || '<think>';
    target.reasoning_tag_close = document.getElementById('adv-setting-reasoning-close')?.value || '</think>';
    target.jailbreak_always = document.getElementById('adv-setting-jailbreak-always')?.checked ?? false;
    target.jailbreak_prefill = document.getElementById('adv-setting-jailbreak-prefill')?.value || '';
    target.dry_multiplier_enabled = document.getElementById('adv-setting-dry-enabled')?.checked ?? false;
    target.dry_multiplier = parseFloat(document.getElementById('adv-setting-dry-multiplier').value);
    target.dry_base = parseFloat(document.getElementById('adv-setting-dry-base').value);
    target.dry_allowed_length = parseInt(document.getElementById('adv-setting-dry-allowed-length').value);
    let breakers = document.getElementById('adv-setting-dry-sequence-breakers')?.value || '["\\n", ":", "\\"", "*"]';
    try {
      target.dry_sequence_breakers = JSON.parse(breakers);
    } catch (e) {
      target.dry_sequence_breakers = ["\n", ":", "\"", "*"];
    }
    Object.assign(target, extractExtendedSamplersFromUI(false));

    if (preset.is_sync) {
      preset.thinking_settings = clonePresetSettings(preset);
    }
  }
}

function setRangeValue(inputId, valueId, value) {
  const input = document.getElementById(inputId);
  const valueEl = document.getElementById(valueId);
  if (input && value !== undefined && value !== null) {
    const numVal = parseFloat(value);
    if (Number.isFinite(numVal)) {
      ensureStepSupportsValue(input, numVal);
      input.value = String(numVal);
    } else {
      input.value = value;
    }
    if (valueEl) valueEl.textContent = formatRangeBadgeValue(input);
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const pct = max > min ? ((parseFloat(input.value) - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--range-fill', `${pct}%`);
  }
}

async function saveAll() {
  const isGenAITabActive = document.querySelector('#advanced-settings-modal .nav-item.active')?.dataset.tab === 'genai-generation';

  if (currentSettings.active_generation_preset_id === currentSettings.active_genai_generation_preset_id) {
    if (isGenAITabActive) {
      updateActiveGenerationPreset(true);
      applyGenerationPreset(currentSettings.active_generation_preset_id, false);
    } else {
      updateActiveGenerationPreset(false);
      applyGenerationPreset(currentSettings.active_genai_generation_preset_id, true);
    }
  } else {
    updateActiveGenerationPreset(false);
    updateActiveGenerationPreset(true);
  }

  const historyToggle = document.getElementById('setting-ai-comments-history');
  const activeStdPreset = currentSettings.generation_presets?.find(p => p.id === currentSettings.active_generation_preset_id);
  const activeGenAIPreset = currentSettings.generation_presets?.find(p => p.id === currentSettings.active_genai_generation_preset_id);
  
  const updatedSettings = {
    ...currentSettings,
    max_tokens: activeStdPreset?.max_tokens ?? parseInt(document.getElementById('adv-setting-max-tokens').value),
    temperature: activeStdPreset?.temperature ?? parseFloat(document.getElementById('adv-setting-temperature').value),
    top_p: activeStdPreset?.top_p ?? parseFloat(document.getElementById('adv-setting-top-p').value),
    top_k: activeStdPreset?.top_k ?? parseInt(document.getElementById('adv-setting-top-k').value),
    rep_penalty: activeStdPreset?.rep_penalty ?? parseFloat(document.getElementById('adv-setting-rep-penalty').value),
    smoothing_factor: activeStdPreset?.smoothing_factor ?? parseFloat(document.getElementById('adv-setting-smoothing-factor').value),
    min_p: activeStdPreset?.min_p ?? parseFloat(document.getElementById('adv-setting-min-p').value),
    min_p_enabled: activeStdPreset?.min_p_enabled ?? (document.getElementById('adv-setting-min-p-enabled') ? document.getElementById('adv-setting-min-p-enabled').checked : true),
    adaptive_target: activeStdPreset?.adaptive_target ?? parseFloat(document.getElementById('adv-setting-adaptive-target').value),
    adaptive_target_enabled: activeStdPreset?.adaptive_target_enabled ?? (document.getElementById('adv-setting-adaptive-target-enabled') ? document.getElementById('adv-setting-adaptive-target-enabled').checked : true),
    adaptive_decay: activeStdPreset?.adaptive_decay ?? parseFloat(document.getElementById('adv-setting-adaptive-decay').value),
    adaptive_decay_enabled: activeStdPreset?.adaptive_decay_enabled ?? (document.getElementById('adv-setting-adaptive-decay-enabled') ? document.getElementById('adv-setting-adaptive-decay-enabled').checked : true),
    presence_penalty: activeStdPreset?.presence_penalty ?? parseFloat(document.getElementById('adv-setting-presence-penalty').value),
    dry_multiplier_enabled: activeStdPreset?.dry_multiplier_enabled ?? (document.getElementById('adv-setting-dry-enabled') ? document.getElementById('adv-setting-dry-enabled').checked : false),
    dry_multiplier: activeStdPreset?.dry_multiplier ?? parseFloat(document.getElementById('adv-setting-dry-multiplier').value),
    dry_base: activeStdPreset?.dry_base ?? parseFloat(document.getElementById('adv-setting-dry-base').value),
    dry_allowed_length: activeStdPreset?.dry_allowed_length ?? parseInt(document.getElementById('adv-setting-dry-allowed-length').value),
    dry_sequence_breakers: activeStdPreset?.dry_sequence_breakers ?? (() => {
      let breakers = document.getElementById('adv-setting-dry-sequence-breakers')?.value || '["\\n", ":", "\\"", "*"]';
      try {
        return JSON.parse(breakers);
      } catch (e) {
        return ["\n", ":", "\"", "*"];
      }
    })(),
    dynatemp_enabled: activeStdPreset?.dynatemp_enabled ?? (document.getElementById('adv-setting-dynatemp-enabled') ? document.getElementById('adv-setting-dynatemp-enabled').checked : (currentSettings.dynatemp_enabled ?? false)),
    dynatemp_min: activeStdPreset?.dynatemp_min ?? parseFloat(document.getElementById('adv-setting-dynatemp-min')?.value ?? (currentSettings.dynatemp_min ?? 0.65)),
    dynatemp_max: activeStdPreset?.dynatemp_max ?? parseFloat(document.getElementById('adv-setting-dynatemp-max')?.value ?? (currentSettings.dynatemp_max ?? 1.35)),
    dynatemp_range: activeStdPreset?.dynatemp_range ?? parseFloat(document.getElementById('adv-setting-dynatemp-range')?.value ?? (currentSettings.dynatemp_range ?? 0.0)),
    dynatemp_exponent: activeStdPreset?.dynatemp_exponent ?? parseFloat(document.getElementById('adv-setting-dynatemp-exponent')?.value ?? (currentSettings.dynatemp_exponent ?? 1.0)),
    split_temp_enabled: activeStdPreset?.split_temp_enabled ?? (document.getElementById('adv-setting-split-temp-enabled') ? document.getElementById('adv-setting-split-temp-enabled').checked : (currentSettings.split_temp_enabled ?? false)),
    thinking_temperature: activeStdPreset?.thinking_temperature ?? parseFloat(document.getElementById('adv-setting-thinking-temperature')?.value ?? (currentSettings.thinking_temperature ?? 0.9)),
    answer_temperature: activeStdPreset?.answer_temperature ?? parseFloat(document.getElementById('adv-setting-answer-temperature')?.value ?? (currentSettings.answer_temperature ?? 0.6)),
    active_generation_preset_id: currentSettings.active_generation_preset_id,

    genai_max_tokens: activeGenAIPreset?.max_tokens ?? parseInt(document.getElementById('adv-setting-genai-max-tokens').value),
    genai_temperature: activeGenAIPreset?.temperature ?? parseFloat(document.getElementById('adv-setting-genai-temperature').value),
    genai_top_p: activeGenAIPreset?.top_p ?? parseFloat(document.getElementById('adv-setting-genai-top-p').value),
    genai_top_k: activeGenAIPreset?.top_k ?? parseInt(document.getElementById('adv-setting-genai-top-k').value),
    genai_rep_penalty: activeGenAIPreset?.rep_penalty ?? parseFloat(document.getElementById('adv-setting-genai-rep-penalty').value),
    genai_smoothing_factor: activeGenAIPreset?.smoothing_factor ?? parseFloat(document.getElementById('adv-setting-genai-smoothing-factor').value),
    genai_min_p: activeGenAIPreset?.min_p ?? parseFloat(document.getElementById('adv-setting-genai-min-p').value),
    genai_min_p_enabled: activeGenAIPreset?.min_p_enabled ?? (document.getElementById('adv-setting-genai-min-p-enabled') ? document.getElementById('adv-setting-genai-min-p-enabled').checked : true),
    genai_adaptive_target: activeGenAIPreset?.adaptive_target ?? parseFloat(document.getElementById('adv-setting-genai-adaptive-target').value),
    genai_adaptive_target_enabled: activeGenAIPreset?.adaptive_target_enabled ?? (document.getElementById('adv-setting-genai-adaptive-target-enabled') ? document.getElementById('adv-setting-genai-adaptive-target-enabled').checked : true),
    genai_adaptive_decay: activeGenAIPreset?.adaptive_decay ?? parseFloat(document.getElementById('adv-setting-genai-adaptive-decay').value),
    genai_adaptive_decay_enabled: activeGenAIPreset?.adaptive_decay_enabled ?? (document.getElementById('adv-setting-genai-adaptive-decay-enabled') ? document.getElementById('adv-setting-genai-adaptive-decay-enabled').checked : true),
    genai_presence_penalty: activeGenAIPreset?.presence_penalty ?? parseFloat(document.getElementById('adv-setting-genai-presence-penalty').value),
    genai_dry_multiplier_enabled: activeGenAIPreset?.dry_multiplier_enabled ?? (document.getElementById('adv-setting-genai-dry-enabled') ? document.getElementById('adv-setting-genai-dry-enabled').checked : false),
    genai_dry_multiplier: activeGenAIPreset?.dry_multiplier ?? parseFloat(document.getElementById('adv-setting-genai-dry-multiplier').value),
    genai_dry_base: activeGenAIPreset?.dry_base ?? parseFloat(document.getElementById('adv-setting-genai-dry-base').value),
    genai_dry_allowed_length: activeGenAIPreset?.dry_allowed_length ?? parseInt(document.getElementById('adv-setting-genai-dry-allowed-length').value),
    genai_dry_sequence_breakers: activeGenAIPreset?.dry_sequence_breakers ?? (() => {
      let breakers = document.getElementById('adv-setting-genai-dry-sequence-breakers')?.value || '["\\n", ":", "\\"", "*"]';
      try {
        return JSON.parse(breakers);
      } catch (e) {
        return ["\n", ":", "\"", "*"];
      }
    })(),
    genai_dynatemp_enabled: activeGenAIPreset?.dynatemp_enabled ?? (document.getElementById('adv-setting-genai-dynatemp-enabled') ? document.getElementById('adv-setting-genai-dynatemp-enabled').checked : (currentSettings.genai_dynatemp_enabled ?? false)),
    genai_dynatemp_min: activeGenAIPreset?.dynatemp_min ?? parseFloat(document.getElementById('adv-setting-genai-dynatemp-min')?.value ?? (currentSettings.genai_dynatemp_min ?? 0.65)),
    genai_dynatemp_max: activeGenAIPreset?.dynatemp_max ?? parseFloat(document.getElementById('adv-setting-genai-dynatemp-max')?.value ?? (currentSettings.genai_dynatemp_max ?? 1.35)),
    genai_dynatemp_range: activeGenAIPreset?.dynatemp_range ?? parseFloat(document.getElementById('adv-setting-genai-dynatemp-range')?.value ?? (currentSettings.genai_dynatemp_range ?? 0.0)),
    genai_dynatemp_exponent: activeGenAIPreset?.dynatemp_exponent ?? parseFloat(document.getElementById('adv-setting-genai-dynatemp-exponent')?.value ?? (currentSettings.genai_dynatemp_exponent ?? 1.0)),
    genai_split_temp_enabled: activeGenAIPreset?.split_temp_enabled ?? (document.getElementById('adv-setting-genai-split-temp-enabled') ? document.getElementById('adv-setting-genai-split-temp-enabled').checked : (currentSettings.genai_split_temp_enabled ?? false)),
    genai_thinking_temperature: activeGenAIPreset?.thinking_temperature ?? parseFloat(document.getElementById('adv-setting-genai-thinking-temperature')?.value ?? (currentSettings.genai_thinking_temperature ?? 0.9)),
    genai_answer_temperature: activeGenAIPreset?.answer_temperature ?? parseFloat(document.getElementById('adv-setting-genai-answer-temperature')?.value ?? (currentSettings.genai_answer_temperature ?? 0.6)),
    active_genai_generation_preset_id: currentSettings.active_genai_generation_preset_id,
    genai_system_prompt_addition: document.getElementById('adv-setting-genai-system-prompt') ? document.getElementById('adv-setting-genai-system-prompt').value.trim() : (currentSettings.genai_system_prompt_addition || ""),
    
    force_reasoning: activeStdPreset?.force_reasoning ?? (document.getElementById('adv-setting-force-reasoning') ? document.getElementById('adv-setting-force-reasoning').checked : !!currentSettings.force_reasoning),
    reasoning_tag_open: activeStdPreset?.reasoning_tag_open ?? (document.getElementById('adv-setting-reasoning-open') ? document.getElementById('adv-setting-reasoning-open').value : (currentSettings.reasoning_tag_open || '<think>')),
    reasoning_tag_close: activeStdPreset?.reasoning_tag_close ?? (document.getElementById('adv-setting-reasoning-close') ? document.getElementById('adv-setting-reasoning-close').value : (currentSettings.reasoning_tag_close || '</think>')),
    jailbreak_always: activeStdPreset?.jailbreak_always ?? (document.getElementById('adv-setting-jailbreak-always') ? document.getElementById('adv-setting-jailbreak-always').checked : !!currentSettings.jailbreak_always),
    jailbreak_prefill: activeStdPreset?.jailbreak_prefill ?? (document.getElementById('adv-setting-jailbreak-prefill') ? document.getElementById('adv-setting-jailbreak-prefill').value : (currentSettings.jailbreak_prefill || '')),

    genai_force_reasoning: activeGenAIPreset?.force_reasoning ?? (document.getElementById('adv-setting-genai-force-reasoning') ? document.getElementById('adv-setting-genai-force-reasoning').checked : !!currentSettings.genai_force_reasoning),
    genai_reasoning_tag_open: activeGenAIPreset?.reasoning_tag_open ?? (document.getElementById('adv-setting-genai-reasoning-open') ? document.getElementById('adv-setting-genai-reasoning-open').value : (currentSettings.genai_reasoning_tag_open || '<think>')),
    genai_reasoning_tag_close: activeGenAIPreset?.reasoning_tag_close ?? (document.getElementById('adv-setting-genai-reasoning-close') ? document.getElementById('adv-setting-genai-reasoning-close').value : (currentSettings.genai_reasoning_tag_close || '</think>')),
    genai_jailbreak_always: activeGenAIPreset?.jailbreak_always ?? (document.getElementById('adv-setting-genai-jailbreak-always') ? document.getElementById('adv-setting-genai-jailbreak-always').checked : !!currentSettings.genai_jailbreak_always),
    genai_jailbreak_prefill: activeGenAIPreset?.jailbreak_prefill ?? (document.getElementById('adv-setting-genai-jailbreak-prefill') ? document.getElementById('adv-setting-genai-jailbreak-prefill').value : (currentSettings.genai_jailbreak_prefill || '')),

    
    completion_mode: activeStdPreset?.completion_mode || document.getElementById('adv-setting-completion-mode')?.value || 'chat_completion',
    active_instruct_template_id: activeStdPreset?.active_instruct_template_id || document.getElementById('adv-setting-instruct-template-select')?.value || 'gemma2',
    active_context_template_id: activeStdPreset?.active_context_template_id || document.getElementById('adv-setting-context-template-select')?.value || 'gemma2',

    typical_p_enabled: document.getElementById('adv-setting-typical-p-enabled')?.checked ?? false,
    typical_p: parseFloat(document.getElementById('adv-setting-typical-p')?.value ?? 1.0),
    frequency_penalty_enabled: document.getElementById('adv-setting-frequency-penalty-enabled')?.checked ?? false,
    frequency_penalty: parseFloat(document.getElementById('adv-setting-frequency-penalty')?.value ?? 0.0),
    top_a_enabled: document.getElementById('adv-setting-top-a-enabled')?.checked ?? false,
    top_a: parseFloat(document.getElementById('adv-setting-top-a')?.value ?? 0.0),
    tfs_enabled: document.getElementById('adv-setting-tfs-enabled')?.checked ?? false,
    tfs: parseFloat(document.getElementById('adv-setting-tfs')?.value ?? 1.0),
    mirostat_enabled: document.getElementById('adv-setting-mirostat-enabled')?.checked ?? false,
    mirostat_mode: parseInt(document.getElementById('adv-setting-mirostat-mode')?.value ?? 0),
    mirostat_tau: parseFloat(document.getElementById('adv-setting-mirostat-tau')?.value ?? 5.0),
    mirostat_eta: parseFloat(document.getElementById('adv-setting-mirostat-eta')?.value ?? 0.1),
    xtc_enabled: document.getElementById('adv-setting-xtc-enabled')?.checked ?? false,
    xtc_threshold: parseFloat(document.getElementById('adv-setting-xtc-threshold')?.value ?? 0.1),
    xtc_probability: parseFloat(document.getElementById('adv-setting-xtc-probability')?.value ?? 0.0),
    top_n_sigma_enabled: document.getElementById('adv-setting-top-n-sigma-enabled')?.checked ?? false,
    top_n_sigma: parseFloat(document.getElementById('adv-setting-top-n-sigma')?.value ?? 0.0),
    rep_pen_range_enabled: document.getElementById('adv-setting-rep-pen-range-enabled')?.checked ?? false,
    rep_pen_range: parseInt(document.getElementById('adv-setting-rep-pen-range')?.value ?? 0),
    rep_pen_slope: parseFloat(document.getElementById('adv-setting-rep-pen-slope')?.value ?? 1.0),
    min_tokens_enabled: document.getElementById('adv-setting-min-tokens-enabled')?.checked ?? false,
    min_tokens: parseInt(document.getElementById('adv-setting-min-tokens')?.value ?? 0),
    guidance_scale_enabled: document.getElementById('adv-setting-guidance-scale-enabled')?.checked ?? false,
    guidance_scale: parseFloat(document.getElementById('adv-setting-guidance-scale')?.value ?? 1.0),
    negative_prompt: document.getElementById('adv-setting-negative-prompt')?.value || '',
    ignore_eos_enabled: document.getElementById('adv-setting-ignore-eos')?.checked ?? false,
    ignore_eos: document.getElementById('adv-setting-ignore-eos')?.checked ?? false,
    banned_strings: document.getElementById('adv-setting-banned-strings')?.value || '',
    logit_bias_enabled: document.getElementById('adv-setting-logit-bias-enabled')?.checked ?? false,
    logit_bias: document.getElementById('adv-setting-logit-bias')?.value || '',

    genai_completion_mode: activeGenAIPreset?.completion_mode || document.getElementById('adv-setting-genai-completion-mode')?.value || 'chat_completion',
    genai_active_instruct_template_id: activeGenAIPreset?.active_instruct_template_id || document.getElementById('adv-setting-genai-instruct-template-select')?.value || 'gemma2',
    genai_active_context_template_id: activeGenAIPreset?.active_context_template_id || document.getElementById('adv-setting-genai-context-template-select')?.value || 'gemma2',

    genai_typical_p_enabled: document.getElementById('adv-setting-genai-typical-p-enabled')?.checked ?? false,
    genai_typical_p: parseFloat(document.getElementById('adv-setting-genai-typical-p')?.value ?? 1.0),
    genai_frequency_penalty_enabled: document.getElementById('adv-setting-genai-frequency-penalty-enabled')?.checked ?? false,
    genai_frequency_penalty: parseFloat(document.getElementById('adv-setting-genai-frequency-penalty')?.value ?? 0.0),
    genai_top_a_enabled: document.getElementById('adv-setting-genai-top-a-enabled')?.checked ?? false,
    genai_top_a: parseFloat(document.getElementById('adv-setting-genai-top-a')?.value ?? 0.0),
    genai_tfs_enabled: document.getElementById('adv-setting-genai-tfs-enabled')?.checked ?? false,
    genai_tfs: parseFloat(document.getElementById('adv-setting-genai-tfs')?.value ?? 1.0),
    genai_mirostat_enabled: document.getElementById('adv-setting-genai-mirostat-enabled')?.checked ?? false,
    genai_mirostat_mode: parseInt(document.getElementById('adv-setting-genai-mirostat-mode')?.value ?? 0),
    genai_mirostat_tau: parseFloat(document.getElementById('adv-setting-genai-mirostat-tau')?.value ?? 5.0),
    genai_mirostat_eta: parseFloat(document.getElementById('adv-setting-genai-mirostat-eta')?.value ?? 0.1),
    genai_xtc_enabled: document.getElementById('adv-setting-genai-xtc-enabled')?.checked ?? false,
    genai_xtc_threshold: parseFloat(document.getElementById('adv-setting-genai-xtc-threshold')?.value ?? 0.1),
    genai_xtc_probability: parseFloat(document.getElementById('adv-setting-genai-xtc-probability')?.value ?? 0.0),
    genai_top_n_sigma_enabled: document.getElementById('adv-setting-genai-top-n-sigma-enabled')?.checked ?? false,
    genai_top_n_sigma: parseFloat(document.getElementById('adv-setting-genai-top-n-sigma')?.value ?? 0.0),
    genai_rep_pen_range_enabled: document.getElementById('adv-setting-genai-rep-pen-range-enabled')?.checked ?? false,
    genai_rep_pen_range: parseInt(document.getElementById('adv-setting-genai-rep-pen-range')?.value ?? 0),
    genai_rep_pen_slope: parseFloat(document.getElementById('adv-setting-genai-rep-pen-slope')?.value ?? 1.0),
    genai_min_tokens_enabled: document.getElementById('adv-setting-genai-min-tokens-enabled')?.checked ?? false,
    genai_min_tokens: parseInt(document.getElementById('adv-setting-genai-min-tokens')?.value ?? 0),
    genai_guidance_scale_enabled: document.getElementById('adv-setting-genai-guidance-scale-enabled')?.checked ?? false,
    genai_guidance_scale: parseFloat(document.getElementById('adv-setting-genai-guidance-scale')?.value ?? 1.0),
    genai_negative_prompt: document.getElementById('adv-setting-genai-negative-prompt')?.value || '',
    genai_ignore_eos_enabled: document.getElementById('adv-setting-genai-ignore-eos')?.checked ?? false,
    genai_ignore_eos: document.getElementById('adv-setting-genai-ignore-eos')?.checked ?? false,
    genai_banned_strings: document.getElementById('adv-setting-genai-banned-strings')?.value || '',
    genai_logit_bias_enabled: document.getElementById('adv-setting-genai-logit-bias-enabled')?.checked ?? false,
    genai_logit_bias: document.getElementById('adv-setting-genai-logit-bias')?.value || '',

    instruct_templates: currentSettings.instruct_templates,
    context_templates: currentSettings.context_templates,
    generation_presets: currentSettings.generation_presets,

    ai_comments_prompt: aiCommentsPromptInput ? aiCommentsPromptInput.value.trim() : currentSettings.ai_comments_prompt,
    ai_comments_history_enabled: historyToggle ? historyToggle.checked : currentSettings.ai_comments_history_enabled,
    dice_prompt_enabled: dicePromptEnabledToggle ? dicePromptEnabledToggle.checked : (currentSettings.dice_prompt_enabled !== false),
    dice_max_sides: diceMaxSidesRange ? clampDiceMaxSides(diceMaxSidesRange.value) : clampDiceMaxSides(currentSettings.dice_max_sides),
    dice_system_prompt: dicePromptInput ? dicePromptInput.value.trim() : currentSettings.dice_system_prompt,
  };

  currentSettings = { ...currentSettings, ...updatedSettings };
  await settingsStore.save(updatedSettings);
  
  // Try to toggle the button visibility if chat is active
  const toggleBtn = document.getElementById('btn-toggle-ai-comments-sidebar');
  if (toggleBtn) {
    if (updatedSettings.ai_comments_history_enabled) {
      toggleBtn.classList.remove('hidden');
    } else {
      toggleBtn.classList.add('hidden');
      const sidebar = document.getElementById('ai-comments-sidebar');
      if (sidebar) sidebar.classList.add('hidden');
      toggleBtn.classList.remove('open');
    }
  }
  
  // Sync sidebar settings if it's open
  window.dispatchEvent(new CustomEvent('settings-updated'));
  
  closeWindow(modal);
  showToast('Advanced settings saved');
}

let editingContextTemplateId = 'gemma2';
let editingInstructTemplateId = 'gemma2';
let contextPresetSearchQuery = '';
let contextPresetSortMode = 'default';
let instructPresetSearchQuery = '';
let instructPresetSortMode = 'default';

function renderFormattingTemplatesUI() {
  const genCtxSelect = document.getElementById('adv-setting-context-template-select');
  const genInstSelect = document.getElementById('adv-setting-instruct-template-select');
  const genaiCtxSelect = document.getElementById('adv-setting-genai-context-template-select');
  const genaiInstSelect = document.getElementById('adv-setting-genai-instruct-template-select');

  if (genCtxSelect) {
    genCtxSelect.innerHTML = '';
    (currentSettings.context_templates || []).forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.name;
      genCtxSelect.appendChild(opt);
    });
    genCtxSelect.value = currentSettings.active_context_template_id || 'gemma2';
  }

  if (genaiCtxSelect) {
    genaiCtxSelect.innerHTML = '';
    (currentSettings.context_templates || []).forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.name;
      genaiCtxSelect.appendChild(opt);
    });
    genaiCtxSelect.value = currentSettings.genai_active_context_template_id || 'gemma2';
  }

  if (genInstSelect) {
    genInstSelect.innerHTML = '';
    (currentSettings.instruct_templates || []).forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.name;
      genInstSelect.appendChild(opt);
    });
    genInstSelect.value = currentSettings.active_instruct_template_id || 'gemma2';
  }

  if (genaiInstSelect) {
    genaiInstSelect.innerHTML = '';
    (currentSettings.instruct_templates || []).forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.name;
      genaiInstSelect.appendChild(opt);
    });
    genaiInstSelect.value = currentSettings.genai_active_instruct_template_id || 'gemma2';
  }

  renderContextTemplatesDropdownUI();
  renderInstructTemplatesDropdownUI();

  loadContextTemplateToEditor(editingContextTemplateId);
  loadInstructTemplateToEditor(editingInstructTemplateId);
}

function renderContextTemplatesDropdownUI() {
  const listEl = document.getElementById('context-preset-list');
  const nameEl = document.getElementById('context-preset-selected-name');
  if (!listEl) return;

  const activeTemplate = (currentSettings.context_templates || []).find(t => t.id === editingContextTemplateId) 
    || (currentSettings.context_templates || [])[0];
  if (activeTemplate) {
    editingContextTemplateId = activeTemplate.id;
    if (nameEl) nameEl.textContent = activeTemplate.name;
  }

  const searchQuery = contextPresetSearchQuery.trim().toLowerCase();
  let items = [...(currentSettings.context_templates || [])];

  if (searchQuery) {
    items = items.filter(t => t.name.toLowerCase().includes(searchQuery));
  }

  if (contextPresetSortMode === 'name') {
    items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  listEl.innerHTML = '';

  if (items.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'preset-no-results';
    emptyEl.textContent = searchQuery ? 'No templates match search' : 'No templates available';
    listEl.appendChild(emptyEl);
    return;
  }

  items.forEach(t => {
    const isSelected = t.id === editingContextTemplateId;
    const isDefault = DEFAULT_CONTEXT_TEMPLATES.some(dt => dt.id === t.id);

    const itemBtn = document.createElement('button');
    itemBtn.type = 'button';
    itemBtn.className = `custom-preset-option ${isSelected ? 'active' : ''}`;
    itemBtn.dataset.id = t.id;

    itemBtn.innerHTML = `
      <div class="custom-preset-option-left">
        <span class="custom-preset-option-title">${t.name}</span>
        ${isDefault ? '<span class="custom-preset-option-badge">Default</span>' : ''}
      </div>
      ${isSelected ? `
        <svg class="custom-preset-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      ` : ''}
    `;

    itemBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('context-preset-menu')?.classList.add('hidden');
      document.getElementById('btn-context-preset-trigger')?.classList.remove('open');
      editingContextTemplateId = t.id;
      loadContextTemplateToEditor(t.id);
      renderContextTemplatesDropdownUI();
    });

    listEl.appendChild(itemBtn);
  });
}

function renderInstructTemplatesDropdownUI() {
  const listEl = document.getElementById('instruct-preset-list');
  const nameEl = document.getElementById('instruct-preset-selected-name');
  if (!listEl) return;

  const activeTemplate = (currentSettings.instruct_templates || []).find(t => t.id === editingInstructTemplateId)
    || (currentSettings.instruct_templates || [])[0];
  if (activeTemplate) {
    editingInstructTemplateId = activeTemplate.id;
    if (nameEl) nameEl.textContent = activeTemplate.name;
  }

  const searchQuery = instructPresetSearchQuery.trim().toLowerCase();
  let items = [...(currentSettings.instruct_templates || [])];

  if (searchQuery) {
    items = items.filter(t => t.name.toLowerCase().includes(searchQuery));
  }

  if (instructPresetSortMode === 'name') {
    items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  listEl.innerHTML = '';

  if (items.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'preset-no-results';
    emptyEl.textContent = searchQuery ? 'No templates match search' : 'No templates available';
    listEl.appendChild(emptyEl);
    return;
  }

  items.forEach(t => {
    const isSelected = t.id === editingInstructTemplateId;
    const isDefault = DEFAULT_INSTRUCT_TEMPLATES.some(dt => dt.id === t.id);

    const itemBtn = document.createElement('button');
    itemBtn.type = 'button';
    itemBtn.className = `custom-preset-option ${isSelected ? 'active' : ''}`;
    itemBtn.dataset.id = t.id;

    itemBtn.innerHTML = `
      <div class="custom-preset-option-left">
        <span class="custom-preset-option-title">${t.name}</span>
        ${isDefault ? '<span class="custom-preset-option-badge">Default</span>' : ''}
      </div>
      ${isSelected ? `
        <svg class="custom-preset-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      ` : ''}
    `;

    itemBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('instruct-preset-menu')?.classList.add('hidden');
      document.getElementById('btn-instruct-preset-trigger')?.classList.remove('open');
      editingInstructTemplateId = t.id;
      loadInstructTemplateToEditor(t.id);
      renderInstructTemplatesDropdownUI();
    });

    listEl.appendChild(itemBtn);
  });
}

function loadContextTemplateToEditor(id) {
  const t = (currentSettings.context_templates || []).find(tmpl => tmpl.id === id);
  if (!t) return;
  editingContextTemplateId = id;
  
  if (document.getElementById('adv-fmt-context-name')) document.getElementById('adv-fmt-context-name').value = t.name || '';
  if (document.getElementById('adv-fmt-story-string')) document.getElementById('adv-fmt-story-string').value = t.story_string || '';
  if (document.getElementById('adv-fmt-context-position')) document.getElementById('adv-fmt-context-position').value = t.position || 'top';
  if (document.getElementById('adv-fmt-example-separator')) document.getElementById('adv-fmt-example-separator').value = t.example_separator !== undefined ? t.example_separator : '***';
  if (document.getElementById('adv-fmt-chat-start')) document.getElementById('adv-fmt-chat-start').value = t.chat_start || '';
  if (document.getElementById('adv-fmt-always-add-name')) document.getElementById('adv-fmt-always-add-name').checked = (t.always_add_character_name !== undefined ? !!t.always_add_character_name : !!t.always_force_name2);
  if (document.getElementById('adv-fmt-use-stop-strings')) document.getElementById('adv-fmt-use-stop-strings').checked = t.use_stop_strings !== undefined ? !!t.use_stop_strings : true;
  if (document.getElementById('adv-fmt-collapse-newlines')) document.getElementById('adv-fmt-collapse-newlines').checked = !!t.collapse_newlines;
  if (document.getElementById('adv-fmt-trim-spaces')) document.getElementById('adv-fmt-trim-spaces').checked = !!t.trim_spaces;
  if (document.getElementById('adv-fmt-trim-sentences')) document.getElementById('adv-fmt-trim-sentences').checked = (t.trim_sentences !== undefined ? !!t.trim_sentences : !!t.trim_incomplete_sentences);
  if (document.getElementById('adv-fmt-separators-as-stop')) document.getElementById('adv-fmt-separators-as-stop').checked = !!t.separators_as_stop;
  if (document.getElementById('adv-fmt-names-as-stop')) document.getElementById('adv-fmt-names-as-stop').checked = !!t.names_as_stop;

  const defaultContextIds = ['gemma2', 'mistral', 'standard'];
  const isDefault = defaultContextIds.includes(id);
  if (document.getElementById('adv-fmt-context-name')) document.getElementById('adv-fmt-context-name').disabled = isDefault;
}

function loadInstructTemplateToEditor(id) {
  const t = (currentSettings.instruct_templates || []).find(tmpl => tmpl.id === id);
  if (!t) return;
  editingInstructTemplateId = id;

  if (document.getElementById('adv-fmt-instruct-name')) document.getElementById('adv-fmt-instruct-name').value = t.name || '';
  if (document.getElementById('adv-fmt-activation-regex')) document.getElementById('adv-fmt-activation-regex').value = t.activation_regex || '';
  if (document.getElementById('adv-fmt-wrap-newlines')) document.getElementById('adv-fmt-wrap-newlines').checked = !!t.wrap_sequences_with_newline;
  if (document.getElementById('adv-fmt-replace-macro')) document.getElementById('adv-fmt-replace-macro').checked = !!t.replace_macro_in_sequences;
  if (document.getElementById('adv-fmt-seq-as-stop')) document.getElementById('adv-fmt-seq-as-stop').checked = !!t.sequences_as_stop_strings;
  const incNames = (t.include_names === 'user_assistant' || t.include_names === 'always') ? 'always' : (t.include_names || 'none');
  if (document.getElementById('adv-fmt-include-names')) document.getElementById('adv-fmt-include-names').value = incNames;
  if (document.getElementById('adv-fmt-stop-sequence')) document.getElementById('adv-fmt-stop-sequence').value = t.stop_sequence || '';
  if (document.getElementById('adv-fmt-user-alignment-message')) document.getElementById('adv-fmt-user-alignment-message').value = t.user_alignment_message || '';

  if (document.getElementById('adv-fmt-user-prefix')) document.getElementById('adv-fmt-user-prefix').value = t.user_prefix || '';
  if (document.getElementById('adv-fmt-user-suffix')) document.getElementById('adv-fmt-user-suffix').value = t.user_suffix || '';
  if (document.getElementById('adv-fmt-assistant-prefix')) document.getElementById('adv-fmt-assistant-prefix').value = t.assistant_prefix || '';
  if (document.getElementById('adv-fmt-assistant-suffix')) document.getElementById('adv-fmt-assistant-suffix').value = t.assistant_suffix || '';
  if (document.getElementById('adv-fmt-story-prefix')) document.getElementById('adv-fmt-story-prefix').value = t.story_prefix || '';
  if (document.getElementById('adv-fmt-story-suffix')) document.getElementById('adv-fmt-story-suffix').value = t.story_suffix || '';

  const defaultInstructIds = ['gemma2', 'llama3', 'chatml', 'alpaca', 'alpaca_input', 'alpaca_simple', 'vicuna', 'mistral'];
  const isDefault = defaultInstructIds.includes(id);
  if (document.getElementById('adv-fmt-instruct-name')) document.getElementById('adv-fmt-instruct-name').disabled = isDefault;
}

function setupFormattingTemplateListeners() {
  // Context Preset Dropdown Trigger & Controls
  const ctxTrigger = document.getElementById('btn-context-preset-trigger');
  const ctxMenu = document.getElementById('context-preset-menu');
  const ctxSearchWrap = document.getElementById('context-preset-search-wrap');
  const ctxSearchToggleBtn = document.getElementById('btn-context-preset-search-toggle');
  const ctxSearchInput = document.getElementById('context-preset-search-input');
  const ctxSearchClearBtn = document.getElementById('btn-context-preset-search-clear');
  const ctxSortToggleBtn = document.getElementById('btn-context-preset-sort-toggle');
  const ctxSortLabel = document.getElementById('context-preset-sort-label');

  ctxTrigger?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = ctxMenu?.classList.contains('hidden');
    document.getElementById('instruct-preset-menu')?.classList.add('hidden');
    document.getElementById('btn-instruct-preset-trigger')?.classList.remove('open');
    if (isHidden) {
      ctxMenu?.classList.remove('hidden');
      ctxTrigger?.classList.add('open');
      renderContextTemplatesDropdownUI();
    } else {
      ctxMenu?.classList.add('hidden');
      ctxTrigger?.classList.remove('open');
    }
  });

  ctxSearchToggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!ctxSearchWrap) return;
    const isActive = ctxSearchWrap.classList.toggle('search-active');
    if (isActive) {
      ctxSearchInput?.focus();
    } else {
      if (ctxSearchInput) ctxSearchInput.value = '';
      contextPresetSearchQuery = '';
      ctxSearchClearBtn?.classList.add('hidden');
      renderContextTemplatesDropdownUI();
    }
  });

  ctxSearchInput?.addEventListener('input', (e) => {
    contextPresetSearchQuery = e.target.value;
    if (contextPresetSearchQuery.trim().length > 0) {
      ctxSearchClearBtn?.classList.remove('hidden');
    } else {
      ctxSearchClearBtn?.classList.add('hidden');
    }
    renderContextTemplatesDropdownUI();
  });

  ctxSearchClearBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (ctxSearchInput) {
      ctxSearchInput.value = '';
      ctxSearchInput.focus();
    }
    contextPresetSearchQuery = '';
    ctxSearchClearBtn?.classList.add('hidden');
    renderContextTemplatesDropdownUI();
  });

  ctxSortToggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    contextPresetSortMode = contextPresetSortMode === 'default' ? 'name' : 'default';
    if (ctxSortLabel) ctxSortLabel.textContent = contextPresetSortMode === 'name' ? 'A-Z' : 'Date';
    if (ctxSortToggleBtn) ctxSortToggleBtn.dataset.sort = contextPresetSortMode;
    renderContextTemplatesDropdownUI();
  });

  // Instruct Preset Dropdown Trigger & Controls
  const instTrigger = document.getElementById('btn-instruct-preset-trigger');
  const instMenu = document.getElementById('instruct-preset-menu');
  const instSearchWrap = document.getElementById('instruct-preset-search-wrap');
  const instSearchToggleBtn = document.getElementById('btn-instruct-preset-search-toggle');
  const instSearchInput = document.getElementById('instruct-preset-search-input');
  const instSearchClearBtn = document.getElementById('btn-instruct-preset-search-clear');
  const instSortToggleBtn = document.getElementById('btn-instruct-preset-sort-toggle');
  const instSortLabel = document.getElementById('instruct-preset-sort-label');

  instTrigger?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = instMenu?.classList.contains('hidden');
    document.getElementById('context-preset-menu')?.classList.add('hidden');
    document.getElementById('btn-context-preset-trigger')?.classList.remove('open');
    if (isHidden) {
      instMenu?.classList.remove('hidden');
      instTrigger?.classList.add('open');
      renderInstructTemplatesDropdownUI();
    } else {
      instMenu?.classList.add('hidden');
      instTrigger?.classList.remove('open');
    }
  });

  instSearchToggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!instSearchWrap) return;
    const isActive = instSearchWrap.classList.toggle('search-active');
    if (isActive) {
      instSearchInput?.focus();
    } else {
      if (instSearchInput) instSearchInput.value = '';
      instructPresetSearchQuery = '';
      instSearchClearBtn?.classList.add('hidden');
      renderInstructTemplatesDropdownUI();
    }
  });

  instSearchInput?.addEventListener('input', (e) => {
    instructPresetSearchQuery = e.target.value;
    if (instructPresetSearchQuery.trim().length > 0) {
      instSearchClearBtn?.classList.remove('hidden');
    } else {
      instSearchClearBtn?.classList.add('hidden');
    }
    renderInstructTemplatesDropdownUI();
  });

  instSearchClearBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (instSearchInput) {
      instSearchInput.value = '';
      instSearchInput.focus();
    }
    instructPresetSearchQuery = '';
    instSearchClearBtn?.classList.add('hidden');
    renderInstructTemplatesDropdownUI();
  });

  instSortToggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    instructPresetSortMode = instructPresetSortMode === 'default' ? 'name' : 'default';
    if (instSortLabel) instSortLabel.textContent = instructPresetSortMode === 'name' ? 'A-Z' : 'Date';
    if (instSortToggleBtn) instSortToggleBtn.dataset.sort = instructPresetSortMode;
    renderInstructTemplatesDropdownUI();
  });

  // Action buttons - Context Template
  document.getElementById('btn-add-context-template')?.addEventListener('click', () => {
    const name = window.prompt("Enter name for new Context Template:", "Custom Context");
    if (!name) return;
    const id = 'custom_ctx_' + Date.now();
    const currentT = currentSettings.context_templates.find(tmpl => tmpl.id === editingContextTemplateId);
    const newTmpl = currentT ? JSON.parse(JSON.stringify(currentT)) : {
      story_string: '{{#if system}}{{system}}\n\n{{/if}}{{#if description}}{{description}}\n\n{{/if}}{{trim}}',
      position: 'top',
      example_separator: '***',
      chat_start: '',
      always_add_character_name: false,
      collapse_newlines: false,
      trim_spaces: true,
      separators_as_stop: false,
      names_as_stop: true
    };
    newTmpl.id = id;
    newTmpl.name = name;
    currentSettings.context_templates.push(newTmpl);
    editingContextTemplateId = id;
    renderFormattingTemplatesUI();
    showToast(`Created context template "${name}"`);
  });

  document.getElementById('btn-reset-context-template')?.addEventListener('click', () => {
    const defaultTmpl = DEFAULT_CONTEXT_TEMPLATES.find(dt => dt.id === editingContextTemplateId);
    if (!defaultTmpl) {
      showToast('Only default templates can be reset to original values');
      return;
    }
    const idx = currentSettings.context_templates.findIndex(t => t.id === editingContextTemplateId);
    if (idx !== -1) {
      currentSettings.context_templates[idx] = JSON.parse(JSON.stringify(defaultTmpl));
      loadContextTemplateToEditor(editingContextTemplateId);
      renderFormattingTemplatesUI();
      showToast(`Reset "${defaultTmpl.name}" to defaults`);
    }
  });

  document.getElementById('btn-delete-context-template')?.addEventListener('click', async () => {
    const defaultContextIds = DEFAULT_CONTEXT_TEMPLATES.map(dt => dt.id);
    if (defaultContextIds.includes(editingContextTemplateId)) {
      showToast("Cannot delete default template");
      return;
    }
    const t = currentSettings.context_templates.find(tmpl => tmpl.id === editingContextTemplateId);
    const confirm = await showConfirm('Delete Template', `Delete context template "${t ? t.name : ''}"?`);
    if (confirm) {
      currentSettings.context_templates = currentSettings.context_templates.filter(tmpl => tmpl.id !== editingContextTemplateId);
      editingContextTemplateId = 'gemma2';
      renderFormattingTemplatesUI();
      showToast('Context template deleted');
    }
  });

  // Action buttons - Instruct Template
  document.getElementById('btn-add-instruct-template')?.addEventListener('click', () => {
    const name = window.prompt("Enter name for new Instruct Template:", "Custom Instruct");
    if (!name) return;
    const id = 'custom_inst_' + Date.now();
    const currentT = currentSettings.instruct_templates.find(tmpl => tmpl.id === editingInstructTemplateId);
    const newTmpl = currentT ? JSON.parse(JSON.stringify(currentT)) : {
      activation_regex: '',
      wrap_sequences_with_newline: true,
      replace_macro_in_sequences: true,
      sequences_as_stop_strings: true,
      include_names: 'none',
      stop_sequence: '',
      user_alignment_message: '',
      story_prefix: '<start_of_turn>user\n',
      story_suffix: '<end_of_turn>\n',
      user_prefix: '<start_of_turn>user\n',
      user_suffix: '<end_of_turn>\n',
      assistant_prefix: '<start_of_turn>model\n',
      assistant_suffix: '<end_of_turn>\n',
      system_prefix: '<start_of_turn>user\n',
      system_suffix: '<end_of_turn>\n'
    };
    newTmpl.id = id;
    newTmpl.name = name;
    currentSettings.instruct_templates.push(newTmpl);
    editingInstructTemplateId = id;
    renderFormattingTemplatesUI();
    showToast(`Created instruct template "${name}"`);
  });

  document.getElementById('btn-reset-instruct-template')?.addEventListener('click', () => {
    const defaultTmpl = DEFAULT_INSTRUCT_TEMPLATES.find(dt => dt.id === editingInstructTemplateId);
    if (!defaultTmpl) {
      showToast('Only default templates can be reset to original values');
      return;
    }
    const idx = currentSettings.instruct_templates.findIndex(t => t.id === editingInstructTemplateId);
    if (idx !== -1) {
      currentSettings.instruct_templates[idx] = JSON.parse(JSON.stringify(defaultTmpl));
      loadInstructTemplateToEditor(editingInstructTemplateId);
      renderFormattingTemplatesUI();
      showToast(`Reset "${defaultTmpl.name}" to defaults`);
    }
  });

  document.getElementById('btn-delete-instruct-template')?.addEventListener('click', async () => {
    const defaultInstructIds = DEFAULT_INSTRUCT_TEMPLATES.map(dt => dt.id);
    if (defaultInstructIds.includes(editingInstructTemplateId)) {
      showToast("Cannot delete default template");
      return;
    }
    const t = currentSettings.instruct_templates.find(tmpl => tmpl.id === editingInstructTemplateId);
    const confirm = await showConfirm('Delete Template', `Delete instruct template "${t ? t.name : ''}"?`);
    if (confirm) {
      currentSettings.instruct_templates = currentSettings.instruct_templates.filter(tmpl => tmpl.id !== editingInstructTemplateId);
      editingInstructTemplateId = 'gemma2';
      renderFormattingTemplatesUI();
      showToast('Instruct template deleted');
    }
  });

  // Live save for Context template editor
  const syncContextEditor = () => {
    const t = currentSettings.context_templates.find(tmpl => tmpl.id === editingContextTemplateId);
    if (!t) return;
    const nameVal = document.getElementById('adv-fmt-context-name')?.value;
    if (nameVal && nameVal !== t.name) {
      t.name = nameVal;
      const nameEl = document.getElementById('context-preset-selected-name');
      if (nameEl) nameEl.textContent = nameVal;
      renderContextTemplatesDropdownUI();
    }
    t.story_string = document.getElementById('adv-fmt-story-string')?.value || '';
    t.position = document.getElementById('adv-fmt-context-position')?.value || 'top';
    t.example_separator = document.getElementById('adv-fmt-example-separator')?.value ?? '';
    t.chat_start = document.getElementById('adv-fmt-chat-start')?.value || '';
    t.always_add_character_name = !!document.getElementById('adv-fmt-always-add-name')?.checked;
    t.always_force_name2 = t.always_add_character_name;
    t.use_stop_strings = !!document.getElementById('adv-fmt-use-stop-strings')?.checked;
    t.collapse_newlines = !!document.getElementById('adv-fmt-collapse-newlines')?.checked;
    t.trim_spaces = !!document.getElementById('adv-fmt-trim-spaces')?.checked;
    t.trim_sentences = !!document.getElementById('adv-fmt-trim-sentences')?.checked;
    t.trim_incomplete_sentences = t.trim_sentences;
    t.separators_as_stop = !!document.getElementById('adv-fmt-separators-as-stop')?.checked;
    t.names_as_stop = !!document.getElementById('adv-fmt-names-as-stop')?.checked;
  };

  ['adv-fmt-context-name', 'adv-fmt-story-string', 'adv-fmt-context-position', 'adv-fmt-example-separator', 'adv-fmt-chat-start', 'adv-fmt-always-add-name', 'adv-fmt-use-stop-strings', 'adv-fmt-collapse-newlines', 'adv-fmt-trim-spaces', 'adv-fmt-trim-sentences', 'adv-fmt-separators-as-stop', 'adv-fmt-names-as-stop'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', syncContextEditor);
      el.addEventListener('change', syncContextEditor);
    }
  });

  // Live save for Instruct template editor
  const syncInstructEditor = () => {
    const t = currentSettings.instruct_templates.find(tmpl => tmpl.id === editingInstructTemplateId);
    if (!t) return;
    const nameVal = document.getElementById('adv-fmt-instruct-name')?.value;
    if (nameVal && nameVal !== t.name) {
      t.name = nameVal;
      const nameEl = document.getElementById('instruct-preset-selected-name');
      if (nameEl) nameEl.textContent = nameVal;
      renderInstructTemplatesDropdownUI();
    }
    t.activation_regex = document.getElementById('adv-fmt-activation-regex')?.value || '';
    t.wrap_sequences_with_newline = !!document.getElementById('adv-fmt-wrap-newlines')?.checked;
    t.replace_macro_in_sequences = !!document.getElementById('adv-fmt-replace-macro')?.checked;
    t.sequences_as_stop_strings = !!document.getElementById('adv-fmt-seq-as-stop')?.checked;
    t.include_names = document.getElementById('adv-fmt-include-names')?.value || 'none';
    t.stop_sequence = document.getElementById('adv-fmt-stop-sequence')?.value || '';
    t.user_alignment_message = document.getElementById('adv-fmt-user-alignment-message')?.value || '';
    t.user_prefix = document.getElementById('adv-fmt-user-prefix')?.value || '';
    t.user_suffix = document.getElementById('adv-fmt-user-suffix')?.value || '';
    t.assistant_prefix = document.getElementById('adv-fmt-assistant-prefix')?.value || '';
    t.assistant_suffix = document.getElementById('adv-fmt-assistant-suffix')?.value || '';
    t.story_prefix = document.getElementById('adv-fmt-story-prefix')?.value || '';
    t.story_suffix = document.getElementById('adv-fmt-story-suffix')?.value || '';
  };

  ['adv-fmt-instruct-name', 'adv-fmt-activation-regex', 'adv-fmt-wrap-newlines', 'adv-fmt-replace-macro', 'adv-fmt-seq-as-stop', 'adv-fmt-include-names', 'adv-fmt-stop-sequence', 'adv-fmt-user-alignment-message', 'adv-fmt-user-prefix', 'adv-fmt-user-suffix', 'adv-fmt-assistant-prefix', 'adv-fmt-assistant-suffix', 'adv-fmt-story-prefix', 'adv-fmt-story-suffix'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', syncInstructEditor);
      el.addEventListener('change', syncInstructEditor);
    }
  });
}

/**
 * Handles importing SillyTavern JSON preset files (containing instruct, context, sysprompt, and/or sampler presets)
 */
async function handleImportPresetFile(file) {
  try {
    const text = await file.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (parseErr) {
      showToast('Error parsing JSON file: invalid JSON format');
      return;
    }

    if (!data || typeof data !== 'object') {
      showToast('Invalid preset file: root must be an object');
      return;
    }

    const fileNameClean = file.name.replace(/\.[^/.]+$/, "");
    const detected = [];

    // 1. Detect Instruct Template
    const rawInstruct = data.instruct || (data.input_sequence !== undefined ? data : null);
    if (rawInstruct && (rawInstruct.input_sequence !== undefined || rawInstruct.output_sequence !== undefined || rawInstruct.user_prefix !== undefined)) {
      detected.push({
        type: 'instruct',
        name: rawInstruct.name || fileNameClean,
        data: rawInstruct
      });
    }

    // 2. Detect Context Template
    const rawContext = data.context || (data.story_string !== undefined ? data : null);
    if (rawContext && rawContext.story_string !== undefined) {
      detected.push({
        type: 'context',
        name: rawContext.name || fileNameClean,
        data: rawContext
      });
    }

    // 3. Detect System Prompt Preset
    const rawSysPrompt = data.sysprompt || (data.content !== undefined && !data.story_string && !data.input_sequence ? data : null);
    if (rawSysPrompt && rawSysPrompt.content !== undefined) {
      detected.push({
        type: 'sysprompt',
        name: rawSysPrompt.name || fileNameClean,
        data: rawSysPrompt
      });
    }

    // 4. Detect Generation / Sampler Preset
    const rawPreset = data.preset || (data.temp !== undefined || data.temperature !== undefined || data.top_p !== undefined ? data : null);
    if (rawPreset && (rawPreset.temp !== undefined || rawPreset.temperature !== undefined || rawPreset.top_p !== undefined || rawPreset.top_k !== undefined)) {
      detected.push({
        type: 'preset',
        name: rawPreset.name || fileNameClean,
        data: rawPreset
      });
    }

    if (detected.length === 0) {
      showToast('No recognizable presets or templates found in this JSON file.');
      return;
    }

    // Build English confirmation dialog content
    const typeLabels = {
      instruct: 'Instruct Template',
      context: 'Context Template',
      sysprompt: 'System Prompt',
      preset: 'Generation Preset'
    };

    const detectedLines = detected.map(d => `• ${typeLabels[d.type]}: "${d.name}"`);
    const confirmMessage = `The following preset(s) were found in "${file.name}":\n\n` +
      detectedLines.join('\n') +
      `\n\nWould you like to import and apply these settings now?`;

    const confirmed = await showConfirm('Import Presets', confirmMessage);
    if (!confirmed) {
      return;
    }

    // Execute Import
    let newInstructId = null;
    let newContextId = null;
    let newSysPromptId = null;
    let newGenerationId = null;

    // Process in order: instruct -> context -> sysprompt -> generation preset
    const order = ['instruct', 'context', 'sysprompt', 'preset'];
    const sortedDetected = detected.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));

    for (const item of sortedDetected) {
      if (item.type === 'instruct') {
        const d = item.data;
        const id = 'inst_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        let includeNames = 'none';
        if (d.names_behavior !== undefined) {
          if (d.names_behavior === 'always' || d.names_behavior === 2 || d.names_behavior === 'force' || d.names_behavior === 'user_assistant') {
            includeNames = 'always';
          } else if (d.names_behavior === 'all' || d.names_behavior === 1 || d.names_behavior === 'groups') {
            includeNames = 'all';
          } else {
            includeNames = 'none';
          }
        } else if (d.include_names) {
          includeNames = (d.include_names === 'user_assistant' || d.include_names === 'always') ? 'always' : d.include_names;
        }

        const rawContextObj = data.context || (data.story_string !== undefined ? data : null);
        const contextStopSetting = rawContextObj?.use_stop_strings;
        const seqAsStop = (contextStopSetting !== undefined)
          ? !!contextStopSetting
          : (d.use_stop_strings !== undefined ? !!d.use_stop_strings : (d.sequences_as_stop_strings !== undefined ? !!d.sequences_as_stop_strings : true));

        const template = {
          id,
          name: d.name || fileNameClean,
          activation_regex: d.activation_regex || '',
          wrap_sequences_with_newline: d.wrap !== undefined ? !!d.wrap : !!d.wrap_sequences_with_newline,
          replace_macro_in_sequences: d.macro !== undefined ? !!d.macro : (d.replace_macro_in_sequences !== undefined ? !!d.replace_macro_in_sequences : true),
          sequences_as_stop_strings: seqAsStop,
          skip_example_dialogues: !!d.skip_examples || !!d.skip_example_dialogues,
          include_names: includeNames,
          stop_sequence: d.stop_sequence || '',
          user_alignment_message: d.user_alignment_message || '',
          user_prefix: d.input_sequence !== undefined ? d.input_sequence : (d.user_prefix || ''),
          user_suffix: d.input_suffix !== undefined ? d.input_suffix : (d.user_suffix || ''),
          assistant_prefix: d.output_sequence !== undefined ? d.output_sequence : (d.assistant_prefix || ''),
          assistant_suffix: d.output_suffix !== undefined ? d.output_suffix : (d.assistant_suffix || ''),
          story_prefix: d.system_sequence !== undefined ? d.system_sequence : (d.story_prefix || ''),
          story_suffix: d.system_suffix !== undefined ? d.system_suffix : (d.story_suffix || ''),
          system_prefix: d.system_sequence !== undefined ? d.system_sequence : (d.system_prefix || ''),
          system_suffix: d.system_suffix !== undefined ? d.system_suffix : (d.system_suffix || '')
        };

        if (!currentSettings.instruct_templates) currentSettings.instruct_templates = [];
        currentSettings.instruct_templates.push(template);
        editingInstructTemplateId = id;
        currentSettings.active_instruct_template_id = id;
        newInstructId = id;
      }

      if (item.type === 'context') {
        const d = item.data;
        const id = 'ctx_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        const template = {
          id,
          name: d.name || fileNameClean,
          story_string: d.story_string || '',
          position: d.position || 'top',
          example_separator: d.example_separator !== undefined ? d.example_separator : '***',
          chat_start: d.chat_start || '',
          use_stop_strings: d.use_stop_strings !== undefined ? !!d.use_stop_strings : true,
          always_add_character_name: d.always_force_name2 !== undefined ? !!d.always_force_name2 : (d.always_add_character_name !== undefined ? !!d.always_add_character_name : true),
          always_force_name2: d.always_force_name2 !== undefined ? !!d.always_force_name2 : true,
          collapse_newlines: !!d.collapse_newlines,
          trim_spaces: d.trim_spaces !== undefined ? !!d.trim_spaces : true,
          trim_sentences: d.trim_sentences !== undefined ? !!d.trim_sentences : !!d.trim_incomplete_sentences,
          trim_incomplete_sentences: d.trim_sentences !== undefined ? !!d.trim_sentences : !!d.trim_incomplete_sentences,
          single_line: !!d.single_line,
          separators_as_stop: d.separators_as_stop !== undefined ? !!d.separators_as_stop : false,
          names_as_stop: d.names_as_stop_strings !== undefined ? !!d.names_as_stop_strings : !!d.names_as_stop
        };

        if (!currentSettings.context_templates) currentSettings.context_templates = [];
        currentSettings.context_templates.push(template);
        editingContextTemplateId = id;
        currentSettings.active_context_template_id = id;
        newContextId = id;
      }

      if (item.type === 'sysprompt') {
        const d = item.data;
        const id = 'custom_sys_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        const promptPreset = {
          id,
          name: d.name || fileNameClean,
          content: d.content || ''
        };

        if (!currentSettings.system_prompt_presets) currentSettings.system_prompt_presets = [];
        currentSettings.system_prompt_presets.push(promptPreset);
        editingPresetId = id;
        currentSettings.active_system_prompt_preset_id = id;
        newSysPromptId = id;
      }

      if (item.type === 'preset') {
        const d = item.data;
        const id = 'gen_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        
        let breakers = ["\n", ":", "\"", "*"];
        if (d.dry_sequence_breakers) {
          if (Array.isArray(d.dry_sequence_breakers)) {
            breakers = d.dry_sequence_breakers;
          } else if (typeof d.dry_sequence_breakers === 'string') {
            try { breakers = JSON.parse(d.dry_sequence_breakers); } catch (e) { breakers = ["\n", ":", "\"", "*"]; }
          }
        }

        // Set context limit (prompt_token_limit) if present in preset (unless Auto mode is enabled)
        if (!settingsStore.get().auto_prompt_token_limit && d.max_length !== undefined && parseInt(d.max_length) > 0) {
          const maxLen = parseInt(d.max_length);
          currentSettings.prompt_token_limit = maxLen;
          const promptLimitEl = document.getElementById('setting-prompt-token-limit');
          if (promptLimitEl) promptLimitEl.value = maxLen;
        }

        const preset = {
          id,
          name: d.name || fileNameClean,
          completion_mode: (newInstructId || newContextId || d.completion_mode === 'text_completion') ? 'text_completion' : (d.completion_mode || 'chat_completion'),
          active_instruct_template_id: newInstructId || currentSettings.active_instruct_template_id || 'gemma2',
          active_context_template_id: newContextId || currentSettings.active_context_template_id || 'gemma2',
          max_tokens: d.genamt !== undefined ? parseInt(d.genamt) : (d.max_tokens !== undefined ? parseInt(d.max_tokens) : 2048),
          temperature: d.temp !== undefined ? parseFloat(d.temp) : (d.temperature !== undefined ? parseFloat(d.temperature) : 0.7),
          top_p: d.top_p !== undefined ? parseFloat(d.top_p) : 0.9,
          top_k: d.top_k !== undefined ? parseInt(d.top_k) : 40,
          rep_penalty: d.rep_pen !== undefined ? parseFloat(d.rep_pen) : (d.rep_penalty !== undefined ? parseFloat(d.rep_penalty) : 1.0),
          smoothing_factor: d.smoothing_factor !== undefined ? parseFloat(d.smoothing_factor) : 0,
          min_p: d.min_p !== undefined ? parseFloat(d.min_p) : 0.05,
          min_p_enabled: (d.min_p !== undefined && parseFloat(d.min_p) > 0) || d.min_p_enabled === true,
          adaptive_target: d.adaptive_target !== undefined ? parseFloat(d.adaptive_target) : 0.8,
          adaptive_target_enabled: d.adaptive_target_enabled !== undefined ? !!d.adaptive_target_enabled : false,
          adaptive_decay: d.adaptive_decay !== undefined ? parseFloat(d.adaptive_decay) : 0.9,
          adaptive_decay_enabled: d.adaptive_decay_enabled !== undefined ? !!d.adaptive_decay_enabled : false,
          presence_penalty: d.presence_pen !== undefined ? parseFloat(d.presence_pen) : (d.presence_penalty !== undefined ? parseFloat(d.presence_penalty) : 0.0),
          force_reasoning: d.include_reasoning !== undefined ? !!d.include_reasoning : !!d.force_reasoning,
          reasoning_tag_open: d.reasoning_tag_open || '<think>',
          reasoning_tag_close: d.reasoning_tag_close || '</think>',
          jailbreak_always: !!d.jailbreak_always,
          jailbreak_prefill: typeof d.jailbreak_prefill === 'string' ? d.jailbreak_prefill : '',

          // DRY
          dry_multiplier_enabled: d.dry_multiplier !== undefined ? parseFloat(d.dry_multiplier) > 0 : !!d.dry_multiplier_enabled,
          dry_multiplier: d.dry_multiplier !== undefined ? parseFloat(d.dry_multiplier) : 0.8,
          dry_base: d.dry_base !== undefined ? parseFloat(d.dry_base) : 1.75,
          dry_allowed_length: d.dry_allowed_length !== undefined ? parseInt(d.dry_allowed_length) : 2,
          dry_sequence_breakers: breakers,
          dry_penalty_last_n_enabled: d.dry_penalty_last_n !== undefined ? parseInt(d.dry_penalty_last_n) > 0 : !!d.dry_penalty_last_n_enabled,
          dry_penalty_last_n: d.dry_penalty_last_n !== undefined ? parseInt(d.dry_penalty_last_n) : 0,

          // Dynatemp
          dynatemp_enabled: d.dynatemp !== undefined ? !!d.dynatemp : !!d.dynatemp_enabled,
          dynatemp_min: d.min_temp !== undefined ? parseFloat(d.min_temp) : (d.dynatemp_min !== undefined ? parseFloat(d.dynatemp_min) : 0.5),
          dynatemp_max: d.max_temp !== undefined ? parseFloat(d.max_temp) : (d.dynatemp_max !== undefined ? parseFloat(d.dynatemp_max) : 3.0),
          dynatemp_range: (d.max_temp !== undefined && d.min_temp !== undefined) ? Math.max(0, (parseFloat(d.max_temp) - parseFloat(d.min_temp)) / 2) : (d.dynatemp_range !== undefined ? parseFloat(d.dynatemp_range) : 0.0),
          dynatemp_exponent: d.dynatemp_exponent !== undefined ? parseFloat(d.dynatemp_exponent) : 1.0,
          split_temp_enabled: d.thinking_temperature !== undefined ? true : !!d.split_temp_enabled,
          thinking_temperature: d.thinking_temperature !== undefined ? parseFloat(d.thinking_temperature) : 0.9,
          answer_temperature: d.answer_temperature !== undefined ? parseFloat(d.answer_temperature) : (d.temp !== undefined ? parseFloat(d.temp) : (d.temperature !== undefined ? parseFloat(d.temperature) : 0.6)),

          // Extended samplers
          typical_p_enabled: (d.typical_p !== undefined && parseFloat(d.typical_p) < 1) || !!d.typical_p_enabled,
          typical_p: d.typical_p !== undefined ? parseFloat(d.typical_p) : 1.0,
          frequency_penalty_enabled: (d.freq_pen !== undefined && parseFloat(d.freq_pen) !== 0) || (d.frequency_penalty !== undefined && parseFloat(d.frequency_penalty) !== 0) || !!d.frequency_penalty_enabled,
          frequency_penalty: d.freq_pen !== undefined ? parseFloat(d.freq_pen) : (d.frequency_penalty !== undefined ? parseFloat(d.frequency_penalty) : 0.0),
          top_a_enabled: (d.top_a !== undefined && parseFloat(d.top_a) > 0) || !!d.top_a_enabled,
          top_a: d.top_a !== undefined ? parseFloat(d.top_a) : 0.0,
          tfs_enabled: (d.tfs !== undefined && parseFloat(d.tfs) < 1) || !!d.tfs_enabled,
          tfs: d.tfs !== undefined ? parseFloat(d.tfs) : 1.0,
          mirostat_enabled: (d.mirostat_mode !== undefined && parseInt(d.mirostat_mode) > 0) || !!d.mirostat_enabled,
          mirostat_mode: d.mirostat_mode !== undefined ? parseInt(d.mirostat_mode) : 0,
          mirostat_tau: d.mirostat_tau !== undefined ? parseFloat(d.mirostat_tau) : 5.0,
          mirostat_eta: d.mirostat_eta !== undefined ? parseFloat(d.mirostat_eta) : 0.1,
          xtc_enabled: (d.xtc_probability !== undefined && parseFloat(d.xtc_probability) > 0) || !!d.xtc_enabled,
          xtc_threshold: d.xtc_threshold !== undefined ? parseFloat(d.xtc_threshold) : 0.10,
          xtc_probability: d.xtc_probability !== undefined ? parseFloat(d.xtc_probability) : 0.0,
          top_n_sigma_enabled: (d.nsigma !== undefined && parseFloat(d.nsigma) > 0) || !!d.top_n_sigma_enabled,
          top_n_sigma: d.nsigma !== undefined ? parseFloat(d.nsigma) : 0.0,
          rep_pen_range_enabled: (d.rep_pen_range !== undefined && parseInt(d.rep_pen_range) > 0) || !!d.rep_pen_range_enabled,
          rep_pen_range: d.rep_pen_range !== undefined ? parseInt(d.rep_pen_range) : 0,
          rep_pen_slope: d.rep_pen_slope !== undefined ? parseFloat(d.rep_pen_slope) : 1.0,
          smoothing_curve_enabled: (d.smoothing_curve !== undefined && parseFloat(d.smoothing_curve) !== 1) || !!d.smoothing_curve_enabled,
          smoothing_curve: d.smoothing_curve !== undefined ? parseFloat(d.smoothing_curve) : 1.0,
          min_tokens_enabled: (d.min_length !== undefined && parseInt(d.min_length) > 0) || !!d.min_tokens_enabled,
          min_tokens: d.min_length !== undefined ? parseInt(d.min_length) : 0,
          guidance_scale_enabled: (d.guidance_scale !== undefined && parseFloat(d.guidance_scale) !== 1) || !!d.guidance_scale_enabled,
          guidance_scale: d.guidance_scale !== undefined ? parseFloat(d.guidance_scale) : 1.0,
          negative_prompt: d.negative_prompt || '',
          ignore_eos_enabled: !!d.ignore_eos_token || !!d.ban_eos_token,
          ignore_eos: !!d.ignore_eos_token || !!d.ban_eos_token,
          banned_strings_enabled: !!(d.banned_tokens || d.global_banned_tokens),
          banned_strings: d.banned_tokens || d.global_banned_tokens || '',
          logit_bias_enabled: Array.isArray(d.logit_bias) && d.logit_bias.length > 0,
          logit_bias: Array.isArray(d.logit_bias) ? JSON.stringify(d.logit_bias) : (d.logit_bias || ''),
          sampler_order_enabled: Array.isArray(d.sampler_order),
          sampler_order: d.sampler_order || [6, 0, 1, 3, 4, 2, 5],
          is_sync: true,
          preset_mode: 'none'
        };

        if (!currentSettings.generation_presets) currentSettings.generation_presets = [];
        currentSettings.generation_presets.push(preset);
        currentSettings.active_generation_preset_id = id;
        newGenerationId = id;
      }
    }

    // Refresh UI components
    renderPresets();
    renderGenerationPresetsUI();
    renderFormattingTemplatesUI();

    if (newSysPromptId) {
      selectPreset(newSysPromptId);
    }

    if (newGenerationId) {
      applyGenerationPreset(newGenerationId, false);
    } else {
      if (newInstructId) {
        currentSettings.active_instruct_template_id = newInstructId;
        const el = document.getElementById('adv-setting-instruct-template-select');
        if (el) el.value = newInstructId;
      }
      if (newContextId) {
        currentSettings.active_context_template_id = newContextId;
        const el = document.getElementById('adv-setting-context-template-select');
        if (el) el.value = newContextId;
      }
      if (newInstructId || newContextId) {
        const compEl = document.getElementById('adv-setting-completion-mode');
        if (compEl) {
          compEl.value = 'text_completion';
          currentSettings.completion_mode = 'text_completion';
          const grp = document.getElementById('text-completion-templates-group');
          if (grp) grp.style.display = 'flex';
        }
      }
    }

    // Synchronize top-level currentSettings sampler values with active generation preset
    const activeGenPreset = (currentSettings.generation_presets || []).find(p => p.id === currentSettings.active_generation_preset_id);
    if (activeGenPreset) {
      Object.assign(currentSettings, {
        max_tokens: activeGenPreset.max_tokens,
        temperature: activeGenPreset.temperature,
        top_p: activeGenPreset.top_p,
        top_k: activeGenPreset.top_k,
        rep_penalty: activeGenPreset.rep_penalty,
        smoothing_factor: activeGenPreset.smoothing_factor,
        min_p: activeGenPreset.min_p,
        min_p_enabled: activeGenPreset.min_p_enabled,
        adaptive_target: activeGenPreset.adaptive_target,
        adaptive_target_enabled: activeGenPreset.adaptive_target_enabled,
        adaptive_decay: activeGenPreset.adaptive_decay,
        adaptive_decay_enabled: activeGenPreset.adaptive_decay_enabled,
        presence_penalty: activeGenPreset.presence_penalty,
        force_reasoning: activeGenPreset.force_reasoning,
        reasoning_tag_open: activeGenPreset.reasoning_tag_open,
        reasoning_tag_close: activeGenPreset.reasoning_tag_close,
        jailbreak_always: activeGenPreset.jailbreak_always,
        jailbreak_prefill: activeGenPreset.jailbreak_prefill,
        dry_multiplier_enabled: activeGenPreset.dry_multiplier_enabled,
        dry_multiplier: activeGenPreset.dry_multiplier,
        dry_base: activeGenPreset.dry_base,
        dry_allowed_length: activeGenPreset.dry_allowed_length,
        dry_sequence_breakers: activeGenPreset.dry_sequence_breakers,
        dry_penalty_last_n_enabled: activeGenPreset.dry_penalty_last_n_enabled,
        dry_penalty_last_n: activeGenPreset.dry_penalty_last_n,
        dynatemp_enabled: activeGenPreset.dynatemp_enabled,
        dynatemp_min: activeGenPreset.dynatemp_min,
        dynatemp_max: activeGenPreset.dynatemp_max,
        dynatemp_range: activeGenPreset.dynatemp_range,
        dynatemp_exponent: activeGenPreset.dynatemp_exponent,
        split_temp_enabled: activeGenPreset.split_temp_enabled,
        thinking_temperature: activeGenPreset.thinking_temperature,
        answer_temperature: activeGenPreset.answer_temperature,
        typical_p: activeGenPreset.typical_p,
        typical_p_enabled: activeGenPreset.typical_p_enabled,
        frequency_penalty: activeGenPreset.frequency_penalty,
        frequency_penalty_enabled: activeGenPreset.frequency_penalty_enabled,
        top_a: activeGenPreset.top_a,
        top_a_enabled: activeGenPreset.top_a_enabled,
        tfs: activeGenPreset.tfs,
        tfs_enabled: activeGenPreset.tfs_enabled,
        mirostat_enabled: activeGenPreset.mirostat_enabled,
        mirostat_mode: activeGenPreset.mirostat_mode,
        mirostat_tau: activeGenPreset.mirostat_tau,
        mirostat_eta: activeGenPreset.mirostat_eta,
        xtc_enabled: activeGenPreset.xtc_enabled,
        xtc_threshold: activeGenPreset.xtc_threshold,
        xtc_probability: activeGenPreset.xtc_probability,
        top_n_sigma_enabled: activeGenPreset.top_n_sigma_enabled,
        top_n_sigma: activeGenPreset.top_n_sigma,
        rep_pen_range_enabled: activeGenPreset.rep_pen_range_enabled,
        rep_pen_range: activeGenPreset.rep_pen_range,
        rep_pen_slope: activeGenPreset.rep_pen_slope,
        min_tokens_enabled: activeGenPreset.min_tokens_enabled,
        min_tokens: activeGenPreset.min_tokens,
        guidance_scale_enabled: activeGenPreset.guidance_scale_enabled,
        guidance_scale: activeGenPreset.guidance_scale,
        negative_prompt: activeGenPreset.negative_prompt,
        ignore_eos: activeGenPreset.ignore_eos,
        ignore_eos_enabled: activeGenPreset.ignore_eos_enabled,
        banned_strings: activeGenPreset.banned_strings,
        banned_strings_enabled: activeGenPreset.banned_strings_enabled,
        logit_bias: activeGenPreset.logit_bias,
        logit_bias_enabled: activeGenPreset.logit_bias_enabled,
        completion_mode: activeGenPreset.completion_mode || currentSettings.completion_mode,
        active_instruct_template_id: activeGenPreset.active_instruct_template_id || currentSettings.active_instruct_template_id,
        active_context_template_id: activeGenPreset.active_context_template_id || currentSettings.active_context_template_id
      });
    }

    updateAllToggleVisualStates();

    // Persist all imported settings
    await settingsStore.save({
      ...settingsStore.get(),
      ...currentSettings,
      prompt_token_limit: currentSettings.prompt_token_limit || settingsStore.get().prompt_token_limit,
      instruct_templates: currentSettings.instruct_templates,
      context_templates: currentSettings.context_templates,
      generation_presets: currentSettings.generation_presets,
      system_prompt_presets: currentSettings.system_prompt_presets,
      active_instruct_template_id: currentSettings.active_instruct_template_id,
      active_context_template_id: currentSettings.active_context_template_id,
      active_generation_preset_id: currentSettings.active_generation_preset_id,
      active_system_prompt_preset_id: currentSettings.active_system_prompt_preset_id,
      completion_mode: currentSettings.completion_mode
    });

    window.dispatchEvent(new CustomEvent('settings-updated'));
    showToast('Presets imported and applied successfully!');
  } catch (err) {
    console.error('Error importing preset JSON:', err);
    showToast(`Failed to import presets: ${err.message}`);
  }
}

