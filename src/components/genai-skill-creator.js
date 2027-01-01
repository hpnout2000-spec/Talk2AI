/* ════════════════════════════════════════════════════════════════════
   GenAI Skill Studio — Liquid Glass split-screen skill workbench
   Works seamlessly inside any ongoing GenAI chat (no forced new chat),
   supports Lines / Raw / Preview modes, .txt & .json, Undo/Redo,
   live token estimates, starter blueprints, and full AI co-authoring.
   ════════════════════════════════════════════════════════════════════ */

import { skillsStore } from '../services/skills-store.js';
import { showToast, showConfirm } from '../main.js';
import { escapeHtml, renderMarkdown } from '../utils/helpers.js';
import { animateLayoutTransition } from '../utils/text-reflow-flip.js';

// ─── State ─────────────────────────────────────────────────────────
export let isSkillCreatorMode = false;
let skillCreatorPanelClosedByUser = false;

let skillCreatorState = {
  name: '',
  filename: null,
  format: 'txt',       // 'txt' | 'json' | 'md'
  isFolder: false,
  viewMode: 'lines',   // 'lines' | 'raw' | 'preview'
  lines: [''],
  isDirty: false
};

let lastSavedSignature = '';
let undoStack = [];
let redoStack = [];
let manualUndoTimer = null;
let saveFlashTimer = null;

const MAX_UNDO_HISTORY = 40;

const RESERVED_DEFAULT_FILENAMES = new Set([
  'VibeChatting Guide.txt',
  'GenAI Features.json',
  'Internet Browser.json',
  'App Settings.json',
  'nhentai',
  'gelbooru'
]);

// ─── Starter Blueprints ─────────────────────────────────────────────
const SKILL_TEMPLATES = [
  {
    id: 'rp-style',
    title: 'RP Style & Pacing',
    desc: 'Narrative voice, sensory depth, pacing & anti-cliché rules',
    format: 'txt',
    name: 'RP Style Guide',
    content: `# RP Style Guide

## Purpose
Steer writing quality, pacing, and tone whenever brainstorming scenes or drafting roleplay replies.

## Core Rules
- Ground every scene in concrete sensory details (light, sound, posture, micro-expressions) rather than abstract summaries.
- Match pacing to the moment: linger on emotional beats; keep action crisp and kinetic.
- Give each character a distinct cadence and vocabulary; avoid generic dramatic monologues.

## Constraints
- Avoid repetitive clichés (shivers down spines, "a mix of X and Y", smirking every turn).
- Never resolve tension prematurely unless the user pushes for resolution.

## Output Preference
- Keep suggestions concise and directly usable in the active scene.`
  },
  {
    id: 'world-lore',
    title: 'World & Lore Reference',
    desc: 'Setting rules, factions, terminology & canon invariants',
    format: 'txt',
    name: 'Setting Reference',
    content: `# Setting Reference

## Premise
Briefly describe the world, era, and core tension here.

## Invariants (Always True)
- Magic / Tech rule: [Define cost, limits, and how ordinary people perceive it]
- Social hierarchy: [Key factions, laws, or taboos]
- Geography & Atmosphere: [Signature locations, climate, sensory motifs]

## Terminology
- **Term 1**: Concise definition and how characters actually use it.
- **Term 2**: Concise definition.

## Consistency Rules
- Treat these facts as canon during brainstorming, character creation, and scene advice.
- Flag contradictions politely if a new idea conflicts with established rules.`
  },
  {
    id: 'ooc-persona',
    title: 'OOC Collaborator Mode',
    desc: 'Custom GenAI partner role, tone & critique framework',
    format: 'txt',
    name: 'Story Editor Mode',
    content: `# Story Editor Mode

## Role
Act as a sharp, constructive fiction editor and co-plotter.

## How to Respond
- Start with the strongest insight or concrete fix — skip throat-clearing praise.
- When evaluating a scene or character, look at: motivation, subtext, stakes, and pacing.
- Offer 2–3 distinct creative directions (e.g., subtle, dramatic, unexpected) instead of a single generic idea.

## Constraints
- Stay honest about weak spots while respecting the user's core vision.
- Keep bullet points tight and immediately actionable.`
  },
  {
    id: 'formatting-spec',
    title: 'Formatting & Output Rules',
    desc: 'Strict layout, language & structural constraints',
    format: 'txt',
    name: 'Output Formatting',
    content: `# Output Formatting Rules

## Structure
- Lead with a 1-sentence TL;DR when answering complex questions.
- Use clean Markdown headers and concise bullet lists for multi-part answers.
- Separate distinct options with clear labels.

## Style Constraints
- Prefer direct, vivid phrasing over filler transitions.
- Avoid unsolicited disclaimers or meta-commentary about being an AI.

## Examples
- Good: Direct, structured answer matching the user's language and tone.
- Bad: Long introductory paragraph repeating the user's prompt before answering.`
  },
  {
    id: 'rag-knowledge-index',
    title: 'Knowledge Folder Index (RAG)',
    desc: 'Compact overview + index directing AI to search & read nested files',
    format: 'txt',
    name: 'Knowledge Pack Index',
    content: `# Setting / Fandom Knowledge Pack

## Core Overview
Write a concise 1-2 paragraph summary of the world, key rules, and tone here.
Keep this file compact — put detailed character sheets, factions, and events in separate \`.md\` files inside subfolders.

## Directory Structure
- \`factions/\` — Academies, organizations, and regions
- \`characters/\` — Individual character dossiers (include YAML frontmatter \`aliases: [RU, EN]\`)
- \`events/\` — Major story arcs and timelines

## Retrieval & Update Rules
- Whenever the user asks about a specific character, faction, club, or event, call \`knowledge.search\` with both localized and English aliases (e.g. \`["Хосино", "Hoshino"]\`), then call \`knowledge.read\` on the matching file before answering.
- When asked to record new lore or update an entry, use \`knowledge.write\` or \`knowledge.edit\` keeping consistent YAML frontmatter.`
  },
  {
    id: 'json-spec',
    title: 'Structured JSON Skill',
    desc: 'Machine-clean JSON ruleset with triggers & examples',
    format: 'json',
    name: 'Custom Ruleset',
    content: `{
  "name": "Custom Ruleset",
  "purpose": "Define clear, reusable directives for GenAI sessions.",
  "triggers": [
    "When the user asks for help with this topic"
  ],
  "rules": [
    "Be direct, concrete, and high-signal.",
    "Respect existing character voice and canon details."
  ],
  "avoid": [
    "Generic filler advice",
    "Contradicting established lore"
  ],
  "examples": [
    {
      "do": "Offer specific, scene-ready phrasing and concrete twists.",
      "dont": "Give vague high-level writing platitudes."
    }
  ]
}`
  }
];

// ─── Helpers ────────────────────────────────────────────────────────

/**
 * Split raw text into lines faithfully (preserving indentation for Markdown & JSON).
 */
export function splitIntoLines(text) {
  if (text === null || text === undefined) return [''];
  const normalized = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.length === 0) return [''];
  const arr = normalized.split('\n');
  return arr.length > 0 ? arr : [''];
}

function joinLines(lines) {
  return (Array.isArray(lines) ? lines : ['']).join('\n');
}

function inferFormatFromFilename(filename, fallback = 'txt') {
  if (!filename) return fallback;
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.md')) return 'md';
  return 'txt';
}

function stripExtension(filename) {
  if (!filename) return '';
  return filename.replace(/\.(txt|json|md)$/i, '');
}

function detectFolderSkill(filename) {
  if (!filename) return false;
  const cached = skillsStore.getSkillsCached ? skillsStore.getSkillsCached() : [];
  const match = cached.find(s => s.filename === filename);
  return !!match?.is_folder;
}

function computeSignature(state = skillCreatorState) {
  return JSON.stringify({
    name: state.name || '',
    format: state.format || 'txt',
    content: joinLines(state.lines)
  });
}

function estimateTokens(text) {
  const clean = (text || '').trim();
  if (!clean) return 0;
  return Math.max(1, Math.ceil(clean.length / 4));
}

function hasMeaningfulContent() {
  return skillCreatorState.lines.some(l => l.trim().length > 0);
}

function syncDirtyState() {
  const dirty = computeSignature(skillCreatorState) !== lastSavedSignature;
  skillCreatorState.isDirty = dirty;

  const dot = document.getElementById('skill-studio-dirty-dot');
  if (dot) dot.classList.toggle('hidden', !dirty);

  const discardLabel = document.getElementById('skill-creator-discard-label');
  if (discardLabel) {
    discardLabel.textContent = dirty ? 'Discard' : 'Exit';
  }

  updateMiniBar();
}

function notifySessionPersist() {
  if (window.saveGenAISkillSessionState) {
    window.saveGenAISkillSessionState();
  }
}

// ─── Undo / Redo ────────────────────────────────────────────────────

function captureSnapshot() {
  return {
    name: skillCreatorState.name,
    format: skillCreatorState.format,
    lines: [...skillCreatorState.lines]
  };
}

function pushUndoSnapshot() {
  const snap = captureSnapshot();
  const last = undoStack[undoStack.length - 1];
  if (
    last &&
    last.name === snap.name &&
    last.format === snap.format &&
    last.lines.length === snap.lines.length &&
    last.lines.every((v, i) => v === snap.lines[i])
  ) {
    return;
  }
  undoStack.push(snap);
  if (undoStack.length > MAX_UNDO_HISTORY) undoStack.shift();
  redoStack = [];
  updateUndoRedoButtons();
}

function scheduleManualUndoSnapshot() {
  if (manualUndoTimer) return;
  pushUndoSnapshot();
  manualUndoTimer = setTimeout(() => {
    manualUndoTimer = null;
  }, 900);
}

function resetUndoHistory() {
  undoStack = [];
  redoStack = [];
  if (manualUndoTimer) {
    clearTimeout(manualUndoTimer);
    manualUndoTimer = null;
  }
  updateUndoRedoButtons();
}

function performUndo() {
  if (undoStack.length === 0) return;
  redoStack.push(captureSnapshot());
  const prev = undoStack.pop();
  skillCreatorState.name = prev.name;
  skillCreatorState.format = prev.format;
  skillCreatorState.lines = [...prev.lines];
  syncAllEditorViews();
  updateUndoRedoButtons();
  notifySessionPersist();
}

function performRedo() {
  if (redoStack.length === 0) return;
  undoStack.push(captureSnapshot());
  const next = redoStack.pop();
  skillCreatorState.name = next.name;
  skillCreatorState.format = next.format;
  skillCreatorState.lines = [...next.lines];
  syncAllEditorViews();
  updateUndoRedoButtons();
  notifySessionPersist();
}

function updateUndoRedoButtons() {
  const btnUndo = document.getElementById('btn-skill-studio-undo');
  const btnRedo = document.getElementById('btn-skill-studio-redo');
  if (btnUndo) btnUndo.disabled = undoStack.length === 0;
  if (btnRedo) btnRedo.disabled = redoStack.length === 0;
}

// ─── Open / Reveal / Restore / Exit ─────────────────────────────────

/**
 * Open Skill Studio (always attaches cleanly to the current GenAI chat).
 * @param {string|null} content - Existing skill content (or null for new blank draft)
 * @param {string|null} filename - Existing skill filename (for update/rename)
 */
export function openSkillCreator(content = null, filename = null) {
  isSkillCreatorMode = true;
  skillCreatorPanelClosedByUser = false;

  if (content !== null) {
    const isFolder = detectFolderSkill(filename);
    skillCreatorState.lines = splitIntoLines(content);
    skillCreatorState.name = isFolder ? (filename || '') : stripExtension(filename);
    skillCreatorState.filename = filename || null;
    skillCreatorState.isFolder = isFolder;
    skillCreatorState.format = isFolder ? 'txt' : inferFormatFromFilename(filename, 'txt');
  } else {
    skillCreatorState.name = '';
    skillCreatorState.filename = null;
    skillCreatorState.isFolder = false;
    skillCreatorState.format = 'txt';
    skillCreatorState.lines = [''];
  }

  lastSavedSignature = computeSignature(skillCreatorState);
  skillCreatorState.isDirty = false;
  resetUndoHistory();

  syncAllEditorViews();
  syncSkillCreatorUI();
  refreshSkillStudioChatState();

  window.dispatchEvent(new CustomEvent('skill-creator-mode-changed', { detail: { active: true } }));

  // Focus title on brand new blank draft
  if (content === null) {
    setTimeout(() => {
      const nameInput = document.getElementById('skill-creator-name-input');
      if (nameInput && !nameInput.value) nameInput.focus();
    }, 120);
  }
}

export function revealSkillCreator() {
  if (!isSkillCreatorMode) return;
  skillCreatorPanelClosedByUser = false;
  const needFs = !document.body.classList.contains('genai-fullscreen');
  const needSplit = !document.body.classList.contains('genai-skill-creator-active');
  if (needFs || needSplit) {
    animateLayoutTransition(() => {
      if (needFs) {
        document.body.classList.add('genai-fullscreen');
        const fullscreenBtn = document.getElementById('btn-genai-fullscreen');
        if (fullscreenBtn) fullscreenBtn.title = 'Collapse from fullscreen';
      }
      syncSkillCreatorUI({ skipReflow: true });
    }, { targets: needFs ? 'both' : 'genai' });
  } else {
    syncSkillCreatorUI({ skipReflow: true });
  }
  syncAllEditorViews();
  refreshSkillStudioChatState();
}

export function restoreSkillCreatorSession(active, state = null, options = {}) {
  isSkillCreatorMode = !!active;
  if (isSkillCreatorMode && state) {
    skillCreatorState = {
      name: state.name || '',
      filename: state.filename || null,
      isFolder: !!state.isFolder || detectFolderSkill(state.filename),
      format: state.format || inferFormatFromFilename(state.filename, 'txt'),
      viewMode: state.viewMode || 'lines',
      lines: Array.isArray(state.lines) && state.lines.length > 0 ? [...state.lines] : [''],
      isDirty: !!state.isDirty
    };
    lastSavedSignature = state.isDirty ? '__dirty__' : computeSignature(skillCreatorState);
  } else if (!isSkillCreatorMode) {
    skillCreatorState = {
      name: '',
      filename: null,
      isFolder: false,
      format: 'txt',
      viewMode: 'lines',
      lines: [''],
      isDirty: false
    };
    lastSavedSignature = computeSignature(skillCreatorState);
  }

  if (options.expandPanel) {
    skillCreatorPanelClosedByUser = false;
  }

  resetUndoHistory();
  syncAllEditorViews();
  syncSkillCreatorUI();
  refreshSkillStudioChatState();
}

export function exitSkillCreatorMode(options = {}) {
  isSkillCreatorMode = false;
  skillCreatorPanelClosedByUser = false;
  closeAllStudioPopovers();
  syncSkillCreatorUI();
  if (!options.silent) {
    window.dispatchEvent(new CustomEvent('skill-creator-mode-changed', { detail: { active: false } }));
  }
}

// ─── UI Sync (Never blocks ongoing chat input!) ─────────────────────

export function syncSkillCreatorUI({ skipReflow = false } = {}) {
  const isFullscreen = document.body.classList.contains('genai-fullscreen');
  const panel = document.getElementById('genai-skill-creator-panel');
  const miniBar = document.getElementById('genai-skill-studio-mini-bar');

  const wantActive = !!(isSkillCreatorMode && isFullscreen && !skillCreatorPanelClosedByUser);
  const wasActive = document.body.classList.contains('genai-skill-creator-active');

  const applySkillDOM = () => {
    if (isSkillCreatorMode) {
      if (isFullscreen && !skillCreatorPanelClosedByUser) {
        document.body.classList.add('genai-skill-creator-active');
        if (panel) panel.classList.remove('hidden');
        if (miniBar) miniBar.classList.add('hidden');
      } else {
        // Collapsed sidebar OR minimized split panel: show sleek floating mini-bar, keep chat input 100% usable!
        document.body.classList.remove('genai-skill-creator-active');
        if (panel) panel.classList.add('hidden');
        if (miniBar) miniBar.classList.remove('hidden');
        updateMiniBar();
      }
    } else {
      document.body.classList.remove('genai-skill-creator-active');
      if (panel) panel.classList.add('hidden');
      if (miniBar) miniBar.classList.add('hidden');
    }
  };

  if (!skipReflow && wantActive !== wasActive) {
    animateLayoutTransition(applySkillDOM, { targets: 'genai' });
  } else {
    applySkillDOM();
  }
}

function updateMiniBar() {
  const nameEl = document.getElementById('skill-studio-mini-name');
  const metaEl = document.getElementById('skill-studio-mini-meta');
  if (nameEl) {
    const title = skillCreatorState.name.trim() || 'Untitled skill';
    nameEl.textContent = skillCreatorState.isDirty ? `${title} •` : title;
  }
  if (metaEl) {
    const count = skillCreatorState.lines.length;
    metaEl.textContent = `${count} ${count === 1 ? 'line' : 'lines'} · .${skillCreatorState.format}`;
  }
}

export function refreshSkillStudioChatState() {
  const distillBtn = document.getElementById('btn-skill-ai-distill');
  const freshChatBtn = document.getElementById('btn-skill-studio-fresh-chat');
  const hasChat = !!(window.hasOngoingGenAIChatMessages && window.hasOngoingGenAIChatMessages());

  if (distillBtn) {
    distillBtn.classList.toggle('is-chat-available', hasChat);
    distillBtn.title = hasChat
      ? 'Distill rules & insights from this ongoing chat into the skill'
      : 'Start chatting first, then distill your discussion into a reusable skill';
  }
  if (freshChatBtn) {
    freshChatBtn.classList.toggle('is-muted', !hasChat);
  }
}

// ─── Editor Views Sync ──────────────────────────────────────────────

function syncAllEditorViews() {
  const nameInput = document.getElementById('skill-creator-name-input');
  if (nameInput && nameInput.value !== skillCreatorState.name) {
    nameInput.value = skillCreatorState.name;
  }

  // Format toggle buttons
  document.querySelectorAll('#skill-studio-format-switch .skill-seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.format === skillCreatorState.format);
  });

  // View toggle buttons
  document.querySelectorAll('#skill-studio-view-switch .skill-seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === skillCreatorState.viewMode);
  });

  const linesWrap = document.getElementById('skill-creator-lines-container');
  const rawWrap = document.getElementById('skill-studio-raw-wrap');
  const previewWrap = document.getElementById('skill-studio-preview-wrap');

  if (linesWrap) linesWrap.classList.toggle('hidden', skillCreatorState.viewMode !== 'lines');
  if (rawWrap) rawWrap.classList.toggle('hidden', skillCreatorState.viewMode !== 'raw');
  if (previewWrap) previewWrap.classList.toggle('hidden', skillCreatorState.viewMode !== 'preview');

  if (skillCreatorState.viewMode === 'lines') {
    renderSkillEditor();
  } else if (skillCreatorState.viewMode === 'raw') {
    renderRawEditor();
  } else {
    renderPreview();
  }

  updateStatsAndJsonStatus();
  syncDirtyState();
}

function updateStatsAndJsonStatus() {
  const statsEl = document.getElementById('skill-studio-stats');
  const fullText = joinLines(skillCreatorState.lines);
  const lineCount = skillCreatorState.lines.length;
  const tok = estimateTokens(fullText);

  if (statsEl) {
    statsEl.textContent = `${lineCount} ${lineCount === 1 ? 'line' : 'lines'} · ~${tok} tok`;
  }

  const jsonBtn = document.getElementById('btn-skill-studio-format-json');
  const jsonDot = document.getElementById('skill-studio-json-dot');
  const jsonLabel = document.getElementById('skill-studio-json-label');

  if (jsonBtn) {
    if (skillCreatorState.format === 'json') {
      jsonBtn.classList.remove('hidden');
      const trimmed = fullText.trim();
      if (!trimmed) {
        jsonDot?.classList.remove('is-valid', 'is-invalid');
        if (jsonLabel) jsonLabel.textContent = 'Format JSON';
        jsonBtn.title = 'Validate & prettify JSON';
      } else {
        try {
          JSON.parse(trimmed);
          jsonDot?.classList.add('is-valid');
          jsonDot?.classList.remove('is-invalid');
          if (jsonLabel) jsonLabel.textContent = 'Valid JSON';
          jsonBtn.title = 'Click to format / prettify JSON';
        } catch (err) {
          jsonDot?.classList.add('is-invalid');
          jsonDot?.classList.remove('is-valid');
          if (jsonLabel) jsonLabel.textContent = 'Invalid JSON';
          jsonBtn.title = `JSON error: ${err.message}`;
        }
      }
    } else {
      jsonBtn.classList.add('hidden');
    }
  }
}

// ─── Lines View ─────────────────────────────────────────────────────

export function renderSkillEditor() {
  const container = document.getElementById('skill-creator-lines-container');
  if (!container) return;

  container.innerHTML = '';

  skillCreatorState.lines.forEach((lineText, idx) => {
    const row = createLineRow(idx, lineText);
    container.appendChild(row);
  });

  // Add line button at bottom
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'skill-creator-add-line-btn';
  addBtn.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;">
      <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
    </svg>
    <span>Add line</span>
  `;
  addBtn.addEventListener('click', () => {
    addLineAfter(skillCreatorState.lines.length - 1);
  });
  container.appendChild(addBtn);

  requestAnimationFrame(() => {
    container.querySelectorAll('.skill-line-input').forEach(ta => autoResizeTextarea(ta));
  });
}

function createLineRow(idx, text) {
  const row = document.createElement('div');
  row.className = 'skill-line-row';
  row.dataset.idx = idx;

  const isHeading = /^#{1,3}\s+/.test(text.trim());
  if (isHeading) row.classList.add('is-heading-line');

  const num = document.createElement('span');
  num.className = 'skill-line-number';
  num.textContent = idx + 1;

  const textarea = document.createElement('textarea');
  textarea.className = 'skill-line-input';
  textarea.value = text;
  textarea.rows = 1;
  textarea.placeholder = idx === 0 && !text
    ? 'Write a rule, paste text, or ask GenAI to draft this skill...'
    : '';

  textarea.addEventListener('input', () => {
    scheduleManualUndoSnapshot();
    skillCreatorState.lines[idx] = textarea.value;
    row.classList.toggle('is-heading-line', /^#{1,3}\s+/.test(textarea.value.trim()));
    autoResizeTextarea(textarea);
    updateStatsAndJsonStatus();
    syncDirtyState();
    notifySessionPersist();
  });

  // Multi-line paste splits cleanly into individual rows
  textarea.addEventListener('paste', (e) => {
    const pasted = (e.clipboardData || window.clipboardData)?.getData('text');
    if (!pasted || !/\r?\n/.test(pasted)) return;
    e.preventDefault();
    pushUndoSnapshot();

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    const pastedLines = splitIntoLines(pasted);

    const replacement = [...pastedLines];
    replacement[0] = before + replacement[0];
    replacement[replacement.length - 1] = replacement[replacement.length - 1] + after;

    skillCreatorState.lines.splice(idx, 1, ...replacement);
    renderSkillEditor();
    updateStatsAndJsonStatus();
    syncDirtyState();
    notifySessionPersist();
    focusLineAt(idx + replacement.length - 1, true);
  });

  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const pos = textarea.selectionStart;
      const before = textarea.value.slice(0, pos);
      const after = textarea.value.slice(textarea.selectionEnd);
      pushUndoSnapshot();
      skillCreatorState.lines[idx] = before;
      skillCreatorState.lines.splice(idx + 1, 0, after);
      renderSkillEditor();
      updateStatsAndJsonStatus();
      syncDirtyState();
      notifySessionPersist();
      focusLineAt(idx + 1, false);
      return;
    }

    if (e.key === 'Backspace' && textarea.selectionStart === 0 && textarea.selectionEnd === 0 && idx > 0) {
      e.preventDefault();
      pushUndoSnapshot();
      const prevLen = skillCreatorState.lines[idx - 1].length;
      skillCreatorState.lines[idx - 1] += skillCreatorState.lines[idx];
      skillCreatorState.lines.splice(idx, 1);
      renderSkillEditor();
      updateStatsAndJsonStatus();
      syncDirtyState();
      notifySessionPersist();
      focusLineAt(idx - 1, false, prevLen);
      return;
    }

    if (e.key === 'ArrowUp' && textarea.selectionStart === 0 && idx > 0) {
      e.preventDefault();
      focusLineAt(idx - 1, true);
      return;
    }

    if (e.key === 'ArrowDown' && textarea.selectionStart === textarea.value.length && idx < skillCreatorState.lines.length - 1) {
      e.preventDefault();
      focusLineAt(idx + 1, false);
    }
  });

  // Compact hover actions
  const actions = document.createElement('div');
  actions.className = 'skill-line-actions';

  const insertBtn = document.createElement('button');
  insertBtn.type = 'button';
  insertBtn.className = 'skill-line-action-btn';
  insertBtn.title = 'Insert line below';
  insertBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
  insertBtn.addEventListener('click', () => addLineAfter(idx));

  const moveUpBtn = document.createElement('button');
  moveUpBtn.type = 'button';
  moveUpBtn.className = 'skill-line-action-btn';
  moveUpBtn.title = 'Move line up';
  moveUpBtn.disabled = idx === 0;
  moveUpBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"/></svg>`;
  moveUpBtn.addEventListener('click', () => moveLine(idx, idx - 1));

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'skill-line-action-btn is-danger';
  delBtn.title = 'Remove line';
  delBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
  delBtn.addEventListener('click', () => {
    pushUndoSnapshot();
    if (skillCreatorState.lines.length > 1) {
      removeLineAt(idx, true);
    } else {
      skillCreatorState.lines[0] = '';
      renderSkillEditor();
      updateStatsAndJsonStatus();
      syncDirtyState();
      notifySessionPersist();
    }
  });

  actions.appendChild(insertBtn);
  actions.appendChild(moveUpBtn);
  actions.appendChild(delBtn);

  row.appendChild(num);
  row.appendChild(textarea);
  row.appendChild(actions);
  return row;
}

function autoResizeTextarea(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.max(30, ta.scrollHeight) + 'px';
}

function focusLineAt(idx, toEnd = false, exactCaret = null) {
  setTimeout(() => {
    const container = document.getElementById('skill-creator-lines-container');
    if (!container) return;
    const rows = container.querySelectorAll('.skill-line-row');
    const targetRow = rows[idx];
    if (!targetRow) return;
    const ta = targetRow.querySelector('.skill-line-input');
    if (!ta) return;
    ta.focus();
    const pos = exactCaret !== null ? exactCaret : (toEnd ? ta.value.length : 0);
    ta.selectionStart = pos;
    ta.selectionEnd = pos;
  }, 20);
}

function addLineAfter(idx) {
  pushUndoSnapshot();
  skillCreatorState.lines.splice(idx + 1, 0, '');
  renderSkillEditor();
  updateStatsAndJsonStatus();
  syncDirtyState();
  notifySessionPersist();
  focusLineAt(idx + 1, false);
}

function removeLineAt(idx, skipUndo = false) {
  if (!skipUndo) pushUndoSnapshot();
  skillCreatorState.lines.splice(idx, 1);
  if (skillCreatorState.lines.length === 0) skillCreatorState.lines = [''];
  renderSkillEditor();
  updateStatsAndJsonStatus();
  syncDirtyState();
  notifySessionPersist();
  focusLineAt(Math.max(0, idx - 1), true);
}

function moveLine(fromIdx, toIdx) {
  if (toIdx < 0 || toIdx >= skillCreatorState.lines.length) return;
  pushUndoSnapshot();
  const [item] = skillCreatorState.lines.splice(fromIdx, 1);
  skillCreatorState.lines.splice(toIdx, 0, item);
  renderSkillEditor();
  syncDirtyState();
  notifySessionPersist();
  focusLineAt(toIdx, true);
}

// ─── Raw Editor View ────────────────────────────────────────────────

function renderRawEditor() {
  const rawInput = document.getElementById('skill-studio-raw-input');
  if (!rawInput) return;
  const fullText = joinLines(skillCreatorState.lines);
  if (rawInput.value !== fullText) {
    rawInput.value = fullText;
  }
  updateRawGutter();
}

function updateRawGutter() {
  const gutter = document.getElementById('skill-studio-raw-gutter');
  if (!gutter) return;
  const count = Math.max(1, skillCreatorState.lines.length);
  const nums = [];
  for (let i = 1; i <= count; i++) nums.push(i);
  gutter.textContent = nums.join('\n');
}

// ─── Preview View ───────────────────────────────────────────────────

function renderPreview() {
  const container = document.getElementById('skill-studio-preview-content');
  if (!container) return;
  const fullText = joinLines(skillCreatorState.lines);

  if (!fullText.trim()) {
    container.innerHTML = `<div class="skill-studio-preview-empty">Nothing to preview yet. Write lines or ask GenAI to draft your skill.</div>`;
    return;
  }

  if (skillCreatorState.format === 'json') {
    try {
      const parsed = JSON.parse(fullText);
      const pretty = JSON.stringify(parsed, null, 2);
      container.innerHTML = `<pre class="skill-studio-json-preview"><code>${escapeHtml(pretty)}</code></pre>`;
    } catch (err) {
      container.innerHTML = `
        <div class="skill-studio-json-error-box">
          <strong>JSON Syntax Error</strong>
          <span>${escapeHtml(err.message)}</span>
        </div>
        <pre class="skill-studio-json-preview"><code>${escapeHtml(fullText)}</code></pre>
      `;
    }
    return;
  }

  container.innerHTML = renderMarkdown(fullText);
}

// ─── AI Editing Actions (called by `skill_editor` tool) ─────────────

function highlightLines(indices) {
  if (!Array.isArray(indices) || indices.length === 0) return;
  if (skillCreatorState.viewMode !== 'lines') {
    // Pulse raw/preview surface subtly
    const surface = document.querySelector('.skill-studio-canvas');
    if (surface) {
      surface.classList.remove('skill-canvas-pulse');
      void surface.offsetWidth;
      surface.classList.add('skill-canvas-pulse');
      setTimeout(() => surface.classList.remove('skill-canvas-pulse'), 1100);
    }
    return;
  }

  setTimeout(() => {
    const container = document.getElementById('skill-creator-lines-container');
    if (!container) return;
    const rows = container.querySelectorAll('.skill-line-row');
    let firstRow = null;
    for (const idx of indices) {
      const row = rows[idx];
      if (!row) continue;
      if (!firstRow) firstRow = row;
      row.classList.remove('skill-line-highlight');
      void row.offsetWidth;
      row.classList.add('skill-line-highlight');
      setTimeout(() => row.classList.remove('skill-line-highlight'), 1500);
    }
    if (firstRow) {
      firstRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, 50);
}

/**
 * AI writes or replaces the entire skill document atomically.
 */
export function aiSetSkillDocument(content, name = null, format = null) {
  pushUndoSnapshot();
  const nextLines = splitIntoLines(content);
  skillCreatorState.lines = nextLines;

  if (name && String(name).trim()) {
    skillCreatorState.name = stripExtension(String(name).trim());
  }
  if (format === 'json' || format === 'txt') {
    skillCreatorState.format = format;
  } else if (name && String(name).toLowerCase().endsWith('.json')) {
    skillCreatorState.format = 'json';
  }

  syncAllEditorViews();
  highlightLines(nextLines.slice(0, 12).map((_, i) => i));
  notifySessionPersist();

  return {
    total_lines: skillCreatorState.lines.length,
    name: skillCreatorState.name || 'Untitled',
    format: skillCreatorState.format,
    info: `Document updated (${skillCreatorState.lines.length} lines).`
  };
}

/**
 * AI replaces an inclusive 1-based range of lines.
 */
export function aiReplaceSkillRange(startLine, endLine, newLines) {
  const startIdx = startLine - 1;
  const endIdx = Math.min(skillCreatorState.lines.length - 1, Math.max(startIdx, endLine - 1));
  if (startIdx < 0 || startIdx >= skillCreatorState.lines.length) {
    return { error: `Line range ${startLine}–${endLine} is out of bounds (document has ${skillCreatorState.lines.length} lines).` };
  }
  pushUndoSnapshot();
  const replacement = Array.isArray(newLines) ? newLines.map(String) : [String(newLines ?? '')];
  const deleteCount = endIdx - startIdx + 1;
  skillCreatorState.lines.splice(startIdx, deleteCount, ...replacement);
  if (skillCreatorState.lines.length === 0) skillCreatorState.lines = [''];

  syncAllEditorViews();
  const hi = [];
  for (let i = 0; i < Math.min(replacement.length, 16); i++) hi.push(startIdx + i);
  highlightLines(hi);
  notifySessionPersist();

  return {
    total_lines: skillCreatorState.lines.length,
    info: `Replaced lines ${startLine}–${endLine} with ${replacement.length} line(s).`
  };
}

/**
 * AI edits a single existing line (1-indexed).
 */
export function aiEditSkillLine(lineNumber, newText) {
  const idx = lineNumber - 1;
  if (idx < 0 || idx >= skillCreatorState.lines.length) {
    return { error: `Line ${lineNumber} does not exist (document has ${skillCreatorState.lines.length} lines).` };
  }
  pushUndoSnapshot();
  skillCreatorState.lines[idx] = String(newText ?? '');
  syncAllEditorViews();
  highlightLines([idx]);
  notifySessionPersist();
  return { total_lines: skillCreatorState.lines.length };
}

/**
 * AI inserts new lines after a 1-indexed line number (0 = top, -1 = append at end).
 */
export function aiAddSkillLines(afterLineNumber, newLines) {
  pushUndoSnapshot();
  const arr = (Array.isArray(newLines) ? newLines : [newLines]).map(String);

  // If document is a single blank line and we're inserting at top or end, replace the blank placeholder cleanly
  const isSingleBlank = skillCreatorState.lines.length === 1 && skillCreatorState.lines[0].trim() === '';
  let insertAt;
  if (isSingleBlank && (afterLineNumber <= 0 || afterLineNumber === 1)) {
    skillCreatorState.lines = [...arr];
    insertAt = 0;
  } else if (afterLineNumber < 0 || afterLineNumber >= skillCreatorState.lines.length) {
    insertAt = skillCreatorState.lines.length;
    skillCreatorState.lines.push(...arr);
  } else {
    insertAt = Math.max(0, afterLineNumber);
    skillCreatorState.lines.splice(insertAt, 0, ...arr);
  }

  syncAllEditorViews();
  highlightLines(arr.slice(0, 12).map((_, i) => insertAt + i));
  notifySessionPersist();
  return { total_lines: skillCreatorState.lines.length, inserted_at: insertAt + 1 };
}

/**
 * AI deletes a single line or inclusive range (1-indexed).
 */
export function aiDeleteSkillLines(startLine, endLine = startLine) {
  const startIdx = startLine - 1;
  const endIdx = Math.min(skillCreatorState.lines.length - 1, Math.max(startIdx, endLine - 1));
  if (startIdx < 0 || startIdx >= skillCreatorState.lines.length) {
    return { error: `Line ${startLine} does not exist (document has ${skillCreatorState.lines.length} lines).` };
  }
  pushUndoSnapshot();
  const removed = endIdx - startIdx + 1;
  skillCreatorState.lines.splice(startIdx, removed);
  if (skillCreatorState.lines.length === 0) skillCreatorState.lines = [''];

  syncAllEditorViews();
  notifySessionPersist();
  return {
    total_lines: skillCreatorState.lines.length,
    info: removed === 1 ? `Deleted line ${startLine}.` : `Deleted lines ${startLine}–${endIdx + 1}.`
  };
}

/**
 * AI sets the skill name (and optionally format).
 */
export function aiSetSkillName(name, format = null) {
  pushUndoSnapshot();
  const cleaned = stripExtension(String(name || '').trim());
  skillCreatorState.name = cleaned;
  if (format === 'json' || format === 'txt') {
    skillCreatorState.format = format;
  } else if (String(name || '').toLowerCase().endsWith('.json')) {
    skillCreatorState.format = 'json';
  }
  syncAllEditorViews();
  notifySessionPersist();

  const nameInput = document.getElementById('skill-creator-name-input');
  if (nameInput) {
    nameInput.classList.remove('skill-name-flash');
    void nameInput.offsetWidth;
    nameInput.classList.add('skill-name-flash');
    setTimeout(() => nameInput.classList.remove('skill-name-flash'), 1100);
  }
}

// ─── Context for AI ─────────────────────────────────────────────────

export function getSkillCreatorContext() {
  const fullText = joinLines(skillCreatorState.lines);
  const tokens = estimateTokens(fullText);
  const statusLabel = skillCreatorState.filename
    ? `Editing saved skill "${skillCreatorState.filename}"`
    : 'New unsaved draft';

  const body = hasMeaningfulContent()
    ? skillCreatorState.lines.map((line, i) => `${i + 1}. ${line}`).join('\n')
    : '(empty draft — 0 lines written yet)';

  return [
    `Title: "${skillCreatorState.name || 'Untitled'}"`,
    `Format: .${skillCreatorState.format}`,
    `Status: ${statusLabel}${skillCreatorState.isDirty ? ' (unsaved changes)' : ''}`,
    `Size: ${skillCreatorState.lines.length} lines (~${tokens} tokens)`,
    ``,
    `Numbered Lines:`,
    body
  ].join('\n');
}

export function getSkillCreatorName() { return skillCreatorState.name; }
export function getSkillCreatorLines() { return skillCreatorState.lines; }

// ─── Popovers: Skill Switcher & Templates ───────────────────────────

function closeAllStudioPopovers() {
  document.getElementById('skill-studio-switcher-popover')?.classList.add('hidden');
  document.getElementById('skill-studio-templates-popover')?.classList.add('hidden');
}

async function openSkillSwitcherPopover() {
  const pop = document.getElementById('skill-studio-switcher-popover');
  const listEl = document.getElementById('skill-studio-switcher-list');
  if (!pop || !listEl) return;

  const willOpen = pop.classList.contains('hidden');
  closeAllStudioPopovers();
  if (!willOpen) return;

  pop.classList.remove('hidden');
  listEl.innerHTML = `<div class="skill-popover-empty">Loading skills...</div>`;

  let skills = [];
  try {
    skills = await skillsStore.getSkills();
  } catch (err) {
    listEl.innerHTML = `<div class="skill-popover-empty">Failed to load skills</div>`;
    return;
  }

  const userSkills = skills.filter(s => !s.is_default);
  const defaultSkills = skills.filter(s => s.is_default && s.filename !== 'nhentai' && s.filename !== 'gelbooru');

  const sections = [];

  if (userSkills.length > 0) {
    sections.push(`<div class="skill-popover-section-label">Your Skills</div>`);
    sections.push(userSkills.map(s => {
      const isCurrent = skillCreatorState.filename === s.filename;
      const badge = s.is_folder ? `folder · ${s.file_count || 0}` : `.${inferFormatFromFilename(s.filename, 'txt')}`;
      return `
        <button type="button" class="skill-popover-item ${isCurrent ? 'is-current' : ''}" data-action="load" data-filename="${escapeHtml(s.filename)}">
          <span class="skill-popover-item-title">${escapeHtml(s.name)}</span>
          <span class="skill-popover-item-badge">${escapeHtml(badge)}</span>
        </button>
      `;
    }).join(''));
  } else {
    sections.push(`<div class="skill-popover-empty">No custom skills saved yet.</div>`);
  }

  if (defaultSkills.length > 0) {
    sections.push(`<div class="skill-popover-section-label">Clone Built-in Reference</div>`);
    sections.push(defaultSkills.map(s => {
      const fmt = inferFormatFromFilename(s.filename, 'txt');
      return `
        <button type="button" class="skill-popover-item" data-action="clone" data-filename="${escapeHtml(s.filename)}">
          <span class="skill-popover-item-title">${escapeHtml(s.name)}</span>
          <span class="skill-popover-item-badge">copy .${fmt}</span>
        </button>
      `;
    }).join(''));
  }

  listEl.innerHTML = sections.join('');

  listEl.querySelectorAll('.skill-popover-item').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fname = btn.dataset.filename;
      const action = btn.dataset.action;
      closeAllStudioPopovers();

      if (skillCreatorState.isDirty) {
        const ok = await showConfirm('Replace Draft?', 'You have unsaved changes in Skill Studio. Switch anyway?');
        if (!ok) return;
      }

      const skill = await skillsStore.getSkill(fname);
      if (!skill) {
        showToast('Skill not found', 'error');
        return;
      }

      if (action === 'clone') {
        const fmt = inferFormatFromFilename(skill.filename, 'txt');
        openSkillCreator(skill.content, null);
        skillCreatorState.name = `${skill.name} (Custom)`;
        skillCreatorState.format = fmt;
        syncAllEditorViews();
        syncDirtyState();
        notifySessionPersist();
        showToast(`Cloned "${skill.name}" as a new draft`);
      } else {
        openSkillCreator(skill.content, skill.filename);
        notifySessionPersist();
        showToast(`Loaded "${skill.name}"`);
      }
    });
  });
}

function renderTemplatesPopover() {
  const listEl = document.getElementById('skill-studio-templates-list');
  if (!listEl) return;

  listEl.innerHTML = SKILL_TEMPLATES.map(tpl => `
    <button type="button" class="skill-popover-item skill-template-item" data-tpl="${tpl.id}">
      <div class="skill-template-item-text">
        <span class="skill-popover-item-title">${escapeHtml(tpl.title)}</span>
        <span class="skill-template-item-desc">${escapeHtml(tpl.desc)}</span>
      </div>
      <span class="skill-popover-item-badge">.${tpl.format}</span>
    </button>
  `).join('');

  listEl.querySelectorAll('.skill-template-item').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tpl = SKILL_TEMPLATES.find(t => t.id === btn.dataset.tpl);
      closeAllStudioPopovers();
      if (!tpl) return;

      if (hasMeaningfulContent()) {
        const ok = await showConfirm(
          'Apply Template?',
          `Replace the current editor text with the "${tpl.title}" blueprint? (You can Undo anytime.)`
        );
        if (!ok) return;
      }

      pushUndoSnapshot();
      skillCreatorState.lines = splitIntoLines(tpl.content);
      skillCreatorState.format = tpl.format;
      if (!skillCreatorState.name.trim()) {
        skillCreatorState.name = tpl.name;
      }
      syncAllEditorViews();
      highlightLines([0, 1, 2, 3]);
      notifySessionPersist();
      showToast(`Applied "${tpl.title}" template`);
    });
  });
}

// ─── Save / Exit / Format / Copy ────────────────────────────────────

async function handleSave() {
  const nameInput = document.getElementById('skill-creator-name-input');
  const rawName = (nameInput ? nameInput.value.trim() : skillCreatorState.name.trim());
  const cleanName = stripExtension(rawName);

  if (!cleanName) {
    showToast('Enter a skill name first', 'error');
    if (nameInput) nameInput.focus();
    return;
  }

  const content = joinLines(skillCreatorState.lines).trimEnd();
  if (!content.trim()) {
    showToast('Skill content is empty', 'error');
    return;
  }

  if (skillCreatorState.format === 'json') {
    try {
      JSON.parse(content);
    } catch (err) {
      showToast(`Invalid JSON: ${err.message}`, 'error');
      return;
    }
  }

  const isFolder = !!skillCreatorState.isFolder || detectFolderSkill(skillCreatorState.filename);
  const filename = isFolder
    ? (skillCreatorState.filename || cleanName)
    : `${cleanName}.${skillCreatorState.format}`;
  if (RESERVED_DEFAULT_FILENAMES.has(filename) || RESERVED_DEFAULT_FILENAMES.has(cleanName)) {
    showToast('Cannot overwrite a built-in skill — choose another name', 'error');
    if (nameInput) nameInput.focus();
    return;
  }

  const oldFilename = skillCreatorState.filename;
  skillCreatorState.name = isFolder ? filename : cleanName;
  skillCreatorState.isFolder = isFolder;

  try {
    await skillsStore.saveSkill(filename, content);

    // If renamed from an existing custom single-file skill, remove the old filename cleanly
    if (!isFolder && oldFilename && oldFilename !== filename && !RESERVED_DEFAULT_FILENAMES.has(oldFilename)) {
      try {
        await skillsStore.deleteSkill(oldFilename);
      } catch (e) {
        console.warn('Could not delete previous renamed skill file:', e);
      }
    }

    skillCreatorState.filename = filename;
    lastSavedSignature = computeSignature(skillCreatorState);
    syncDirtyState();
    notifySessionPersist();

    const autoActivate = document.getElementById('skill-studio-auto-activate')?.checked;
    if (autoActivate && window.activateGenAiSkill) {
      await window.activateGenAiSkill(filename, oldFilename);
    } else if (window.renderSkills) {
      window.renderSkills();
    }

    showToast(autoActivate ? `Saved & activated "${cleanName}"` : `Saved skill "${cleanName}"`);

    const saveLabel = document.getElementById('skill-creator-save-label');
    if (saveLabel) {
      saveLabel.textContent = 'Saved ✓';
      if (saveFlashTimer) clearTimeout(saveFlashTimer);
      saveFlashTimer = setTimeout(() => {
        saveLabel.textContent = 'Save Skill';
      }, 1600);
    }
  } catch (err) {
    showToast(`Failed to save skill: ${err.message}`, 'error');
  }
}

async function handleExitOrDiscard() {
  if (skillCreatorState.isDirty && (hasMeaningfulContent() || skillCreatorState.name.trim())) {
    const confirmed = await showConfirm(
      'Discard Unsaved Changes?',
      'Close Skill Studio and discard unsaved edits to this skill? Your GenAI conversation will remain untouched.'
    );
    if (!confirmed) return;
  }
  exitSkillCreatorMode();
}

function handleFormatJson() {
  if (skillCreatorState.format !== 'json') return;
  const raw = joinLines(skillCreatorState.lines).trim();
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    const pretty = JSON.stringify(parsed, null, 2);
    pushUndoSnapshot();
    skillCreatorState.lines = splitIntoLines(pretty);
    syncAllEditorViews();
    notifySessionPersist();
    showToast('JSON formatted');
  } catch (err) {
    showToast(`Invalid JSON: ${err.message}`, 'error');
  }
}

async function handleCopyAll() {
  const text = joinLines(skillCreatorState.lines);
  if (!text.trim()) {
    showToast('Nothing to copy yet', 'info');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast('Skill copied to clipboard');
  } catch {
    showToast('Could not access clipboard', 'error');
  }
}

// ─── Quick AI Co-Author Triggers ────────────────────────────────────

function triggerAiDistillFromChat() {
  const hasChat = !!(window.hasOngoingGenAIChatMessages && window.hasOngoingGenAIChatMessages());
  if (!hasChat) {
    showToast('Chat with GenAI first, or describe the skill you want below', 'info');
    document.getElementById('genai-input')?.focus();
    return;
  }
  const hasExisting = hasMeaningfulContent();
  const prompt = hasExisting
    ? 'Distill the key rules, preferences, and useful insights from our conversation above and merge them cleanly into the skill currently open in Skill Studio.'
    : 'Distill the key rules, preferences, tone, or knowledge from our conversation above into a clean, self-contained, reusable skill directly inside Skill Studio (pick a clear title too).';
  window.sendGenAISkillPrompt?.(prompt);
}

function triggerAiPolish() {
  if (!hasMeaningfulContent()) {
    showToast('Write a draft first (or use "From this chat" / Templates)', 'info');
    return;
  }
  window.sendGenAISkillPrompt?.(
    'Review the skill currently in Skill Studio. Tighten the wording, eliminate fluff or ambiguity, organize it cleanly for maximum LLM adherence, and apply the refined version directly in the editor.'
  );
}

function triggerAiExamples() {
  if (!hasMeaningfulContent()) {
    showToast('Draft the core rules first before adding examples', 'info');
    return;
  }
  window.sendGenAISkillPrompt?.(
    'Add 2–3 crisp, concrete Do / Don\'t examples to the skill currently in Skill Studio so the instructions are unmistakable.'
  );
}

// ─── Init ───────────────────────────────────────────────────────────

export function initGenAISkillCreator() {
  const nameInput = document.getElementById('skill-creator-name-input');
  const btnDiscard = document.getElementById('btn-skill-creator-discard');
  const btnSave = document.getElementById('btn-skill-creator-save');
  const btnClose = document.getElementById('btn-close-skill-creator');
  const expandBtn = document.getElementById('btn-genai-expand-skill-creation');
  const miniExitBtn = document.getElementById('btn-skill-studio-mini-exit');

  const btnSwitcher = document.getElementById('btn-skill-studio-switcher');
  const btnNewBlank = document.getElementById('btn-skill-studio-new-blank');
  const btnUndo = document.getElementById('btn-skill-studio-undo');
  const btnRedo = document.getElementById('btn-skill-studio-redo');
  const btnFreshChat = document.getElementById('btn-skill-studio-fresh-chat');
  const btnFormatJson = document.getElementById('btn-skill-studio-format-json');
  const btnCopy = document.getElementById('btn-skill-studio-copy');

  const btnDistill = document.getElementById('btn-skill-ai-distill');
  const btnTemplates = document.getElementById('btn-skill-templates-toggle');
  const btnPolish = document.getElementById('btn-skill-ai-polish');
  const btnExamples = document.getElementById('btn-skill-ai-examples');

  const rawInput = document.getElementById('skill-studio-raw-input');
  const rawGutter = document.getElementById('skill-studio-raw-gutter');

  renderTemplatesPopover();

  if (nameInput) {
    nameInput.addEventListener('input', () => {
      scheduleManualUndoSnapshot();
      skillCreatorState.name = nameInput.value;
      syncDirtyState();
      notifySessionPersist();
    });
  }

  // Format switch (.txt / .json)
  document.querySelectorAll('#skill-studio-format-switch .skill-seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextFmt = btn.dataset.format;
      if (!nextFmt || nextFmt === skillCreatorState.format) return;
      pushUndoSnapshot();
      skillCreatorState.format = nextFmt;
      syncAllEditorViews();
      notifySessionPersist();
    });
  });

  // View switch (Lines / Raw / Preview)
  document.querySelectorAll('#skill-studio-view-switch .skill-seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextView = btn.dataset.view;
      if (!nextView || nextView === skillCreatorState.viewMode) return;
      skillCreatorState.viewMode = nextView;
      syncAllEditorViews();
      notifySessionPersist();
    });
  });

  // Raw textarea live two-way sync + synchronized gutter scroll + Tab indent
  if (rawInput) {
    rawInput.addEventListener('input', () => {
      scheduleManualUndoSnapshot();
      skillCreatorState.lines = splitIntoLines(rawInput.value);
      updateRawGutter();
      updateStatsAndJsonStatus();
      syncDirtyState();
      notifySessionPersist();
    });

    rawInput.addEventListener('scroll', () => {
      if (rawGutter) rawGutter.scrollTop = rawInput.scrollTop;
    });

    rawInput.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = rawInput.selectionStart;
        const end = rawInput.selectionEnd;
        const val = rawInput.value;
        rawInput.value = val.slice(0, start) + '  ' + val.slice(end);
        rawInput.selectionStart = rawInput.selectionEnd = start + 2;
        rawInput.dispatchEvent(new Event('input'));
      }
    });
  }

  // Header buttons
  btnSwitcher?.addEventListener('click', (e) => {
    e.stopPropagation();
    openSkillSwitcherPopover();
  });

  btnNewBlank?.addEventListener('click', async () => {
    closeAllStudioPopovers();
    if (skillCreatorState.isDirty) {
      const ok = await showConfirm('New Blank Skill?', 'Discard unsaved edits and start a blank skill in this chat?');
      if (!ok) return;
    }
    openSkillCreator(null, null);
    notifySessionPersist();
  });

  btnUndo?.addEventListener('click', performUndo);
  btnRedo?.addEventListener('click', performRedo);

  btnFreshChat?.addEventListener('click', async () => {
    if (!window.startFreshChatForSkillStudio) return;
    const hasChat = !!(window.hasOngoingGenAIChatMessages && window.hasOngoingGenAIChatMessages());
    if (!hasChat) {
      showToast('Already in a fresh chat', 'info');
      return;
    }
    const ok = await showConfirm(
      'Move Draft to Fresh Chat?',
      'Start a brand-new GenAI chat and bring your current skill draft along? Your previous chat stays saved in Recent Chats.'
    );
    if (!ok) return;
    window.startFreshChatForSkillStudio();
  });

  btnClose?.addEventListener('click', () => {
    closeAllStudioPopovers();
    skillCreatorPanelClosedByUser = true;
    syncSkillCreatorUI();
  });

  // Mini-bar buttons
  expandBtn?.addEventListener('click', () => {
    revealSkillCreator();
  });

  miniExitBtn?.addEventListener('click', handleExitOrDiscard);

  // Utility & AI bar buttons
  btnFormatJson?.addEventListener('click', handleFormatJson);
  btnCopy?.addEventListener('click', handleCopyAll);
  btnDistill?.addEventListener('click', triggerAiDistillFromChat);
  btnPolish?.addEventListener('click', triggerAiPolish);
  btnExamples?.addEventListener('click', triggerAiExamples);

  btnTemplates?.addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = document.getElementById('skill-studio-templates-popover');
    if (!pop) return;
    const willOpen = pop.classList.contains('hidden');
    closeAllStudioPopovers();
    if (willOpen) pop.classList.remove('hidden');
  });

  // Footer buttons
  btnDiscard?.addEventListener('click', handleExitOrDiscard);
  btnSave?.addEventListener('click', handleSave);

  // Close popovers on outside click
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.skill-studio-popover-anchor')) {
      closeAllStudioPopovers();
    }
  });

  // Keyboard shortcuts when focus is inside Skill Studio
  document.getElementById('genai-skill-creator-panel')?.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    if (e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleSave();
    } else if (e.key.toLowerCase() === 'z' && !e.shiftKey && !e.target.matches('input, textarea')) {
      e.preventDefault();
      performUndo();
    } else if ((e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) && !e.target.matches('input, textarea')) {
      e.preventDefault();
      performRedo();
    }
  });

  // Re-sync UI when fullscreen state changes
  window.addEventListener('genai-fullscreen-changed', () => {
    if (isSkillCreatorMode) syncSkillCreatorUI();
  });
}

// ─── State Serialization & Global Expose ────────────────────────────

export function getSkillCreatorState() {
  return {
    name: skillCreatorState.name,
    filename: skillCreatorState.filename,
    isFolder: !!skillCreatorState.isFolder,
    format: skillCreatorState.format,
    viewMode: skillCreatorState.viewMode,
    lines: [...skillCreatorState.lines],
    isDirty: skillCreatorState.isDirty
  };
}

export function setSkillCreatorState(state) {
  if (!state) return;
  skillCreatorState = {
    name: state.name || '',
    filename: state.filename || null,
    isFolder: !!state.isFolder || detectFolderSkill(state.filename),
    format: state.format || inferFormatFromFilename(state.filename, 'txt'),
    viewMode: state.viewMode || 'lines',
    lines: Array.isArray(state.lines) && state.lines.length > 0 ? [...state.lines] : [''],
    isDirty: !!state.isDirty
  };
  lastSavedSignature = state.isDirty ? '__dirty__' : computeSignature(skillCreatorState);
}

window.openSkillCreator = openSkillCreator;
window.revealSkillCreator = revealSkillCreator;
window.restoreSkillCreatorSession = restoreSkillCreatorSession;
window.exitSkillCreatorMode = exitSkillCreatorMode;
window.syncSkillCreatorUI = syncSkillCreatorUI;
window.renderSkillEditor = renderSkillEditor;
window.refreshSkillStudioChatState = refreshSkillStudioChatState;

window.aiSetSkillDocument = aiSetSkillDocument;
window.aiReplaceSkillRange = aiReplaceSkillRange;
window.aiEditSkillLine = aiEditSkillLine;
window.aiAddSkillLines = aiAddSkillLines;
window.aiDeleteSkillLines = aiDeleteSkillLines;
window.aiSetSkillName = aiSetSkillName;

window.getSkillCreatorContext = getSkillCreatorContext;
window.isSkillCreatorModeActive = () => isSkillCreatorMode;
window.getSkillCreatorState = getSkillCreatorState;
window.setSkillCreatorState = setSkillCreatorState;
