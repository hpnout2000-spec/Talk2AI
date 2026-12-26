/* ════════════════════════════════════════════════════════════════════
   GenAI Context Breakdown & Captured Data Manager
   Spatial Double-Blur (Advanced Settings aesthetic) — Strictly Monochrome
   ════════════════════════════════════════════════════════════════════ */

import {
  getGenaiHistory,
  saveHistory,
  renderMessages,
  getCurrentGenaiSession,
  getGenAIContextBreakdown
} from './genai-panel.js';
import { showToast, showConfirm, openWindow, closeWindow } from '../main.js';
import { escapeHtml } from '../utils/helpers.js';
import { normalizeToolCall } from '../services/genai-tools/index.js';

let modalContextAbort = null;
let activeContextTab = 'overview';

function classifyFetchedTool(action) {
  const norm = normalizeToolCall(action);
  if (!norm) return null;
  if (norm.tool === 'web' && norm.action === 'search') return 'web_search';
  if (norm.tool === 'web' && norm.action === 'fetch') return 'web_fetch';
  if (norm.tool === 'chat' && (norm.action === 'read' || norm.action === '_legacy_history')) return 'chat_history';
  if (norm.tool === 'group' && norm.action === 'read') return 'group_history';
  return null;
}

function formatCompactTokens(n) {
  const num = Math.max(0, Math.round(Number(n) || 0));
  if (num >= 10000) return `${(num / 1000).toFixed(1)}k`;
  return `${num}t`;
}

function setActiveTab(tabName) {
  activeContextTab = tabName || 'overview';
  const nav = document.getElementById('genai-ctx-nav');
  if (nav) {
    nav.querySelectorAll('.genai-ctx-nav-item').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === activeContextTab);
    });
  }
  const modal = document.getElementById('modal-genai-fetched-data');
  if (modal) {
    modal.querySelectorAll('.genai-ctx-tab').forEach(panel => {
      panel.classList.toggle('active', panel.id === `genai-ctx-tab-${activeContextTab}`);
    });
  }
}

export function initGenAIFetchedDataMgr() {
  const btnOpen = document.getElementById('btn-genai-fetched-data');
  const btnContextDonut = document.getElementById('genai-context-indicator');
  const btnClose = document.getElementById('btn-close-genai-fetched-data');
  const btnDone = document.getElementById('btn-done-genai-context');
  const btnRefresh = document.getElementById('btn-refresh-genai-context');
  const modal = document.getElementById('modal-genai-fetched-data');
  const backdrop = modal ? modal.querySelector('.modal-backdrop') : null;
  const btnClearAll = document.getElementById('btn-clear-all-genai-fetched-data');
  const nav = document.getElementById('genai-ctx-nav');

  if (!modal) {
    console.error('modal-genai-fetched-data element not found');
    return;
  }

  const handleOpenContextModal = () => {
    openWindow(modal);
    renderFetchedData();
    refreshGenAIContextModal(false);
  };

  const handleCloseContextModal = () => {
    if (modalContextAbort) {
      try { modalContextAbort.abort(); } catch (_) {}
      modalContextAbort = null;
    }
    closeWindow(modal);
  };

  if (btnOpen) {
    btnOpen.addEventListener('click', handleOpenContextModal);
  }
  if (btnContextDonut) {
    btnContextDonut.addEventListener('click', (e) => {
      e.stopPropagation();
      handleOpenContextModal();
    });
  }

  if (btnClose) {
    btnClose.addEventListener('click', handleCloseContextModal);
  }
  if (btnDone) {
    btnDone.addEventListener('click', handleCloseContextModal);
  }
  if (backdrop) {
    backdrop.addEventListener('click', handleCloseContextModal);
  }

  // Escape key closes modal when open
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      handleCloseContextModal();
    }
  });

  // Refresh button
  if (btnRefresh) {
    btnRefresh.addEventListener('click', async () => {
      const svg = btnRefresh.querySelector('svg');
      if (svg) svg.classList.add('spin-animation');
      try {
        await refreshGenAIContextModal(true);
      } finally {
        if (svg) svg.classList.remove('spin-animation');
      }
    });
  }

  // Left navigation tabs
  if (nav) {
    nav.addEventListener('click', (e) => {
      const btn = e.target.closest('.genai-ctx-nav-item');
      if (!btn || !btn.dataset.tab) return;
      setActiveTab(btn.dataset.tab);
    });
  }

  // Overview accordions
  modal.querySelectorAll('.genai-ctx-panel-header').forEach(header => {
    header.addEventListener('click', () => {
      const panel = header.closest('.genai-ctx-panel');
      const body = panel?.querySelector('.genai-ctx-panel-body');
      if (!panel || !body) return;
      const isHidden = body.classList.toggle('hidden');
      panel.classList.toggle('is-open', !isHidden);
    });
  });

  // Clear all captured data
  if (btnClearAll) {
    btnClearAll.addEventListener('click', clearAllFetchedData);
  }

  updateFetchedDataButtonVisibility();
}

export async function refreshGenAIContextModal(force = false) {
  const modal = document.getElementById('modal-genai-fetched-data');
  if (!modal || modal.classList.contains('hidden')) return;

  if (modalContextAbort) {
    try { modalContextAbort.abort(); } catch (_) {}
  }
  modalContextAbort = new AbortController();
  const { signal } = modalContextAbort;

  const accuracyBadge = document.getElementById('genai-ctx-accuracy-badge');
  if (accuracyBadge && force) {
    accuracyBadge.textContent = 'Calculating…';
  }

  try {
    const breakdown = await getGenAIContextBreakdown({ signal });
    if (!breakdown || signal.aborted) return;
    populateGenAIContextModal(breakdown);
  } catch (err) {
    if (err?.name !== 'AbortError') {
      console.warn('[GenAI Context Modal] Failed to compute breakdown:', err);
    }
  }
}

function renderHistoryItemsHtml(items) {
  if (!items || items.length === 0) {
    return `<div class="genai-ctx-empty">No messages in GenAI chat history yet.</div>`;
  }
  return items.map(item => {
    const roleClass = item.role === 'user' ? 'role-user' : (item.role === 'tool' ? 'role-tool' : 'role-assistant');
    let roleLabel = item.role.toUpperCase();
    if (item.role === 'tool') {
      roleLabel = item.toolName ? `TOOL · ${item.toolName.toUpperCase()}` : 'TOOL';
    } else if (item.hasToolCalls) {
      roleLabel = 'ASSISTANT · TOOL CALL';
    } else if (item.isCaptured && item.role === 'user') {
      roleLabel = 'TOOL OUTPUT';
    }
    return `
      <div class="genai-ctx-history-item ${roleClass}">
        <div class="genai-ctx-history-head">
          <span>#${item.index} · ${escapeHtml(roleLabel)}</span>
          <span>${item.tokens.toLocaleString()} tokens</span>
        </div>
        <div class="genai-ctx-history-body">${escapeHtml(item.text)}</div>
      </div>
    `;
  }).join('');
}

function populateGenAIContextModal(b) {
  const freePct = Math.max(0, 100 - (b.totalUsed / Math.max(1, b.maxContext)) * 100);
  const freeRounded = Math.round(freePct);
  const usedRounded = Math.min(100, Math.round(100 - freePct));

  // Header accuracy badge (strictly monochrome)
  const accuracyBadge = document.getElementById('genai-ctx-accuracy-badge');
  if (accuracyBadge) {
    accuracyBadge.textContent = b.precise ? 'Precise' : 'Approximate';
  }

  // Left nav badges
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText('genai-ctx-nav-total', `${usedRounded}%`);
  setText('genai-ctx-nav-system', formatCompactTokens(b.systemTokens));
  setText('genai-ctx-nav-memory', formatCompactTokens(b.appMemoryTokens));
  setText('genai-ctx-nav-history', formatCompactTokens(b.historyTokens));

  // Left side summary metrics card
  setText('genai-ctx-side-used', b.totalUsed.toLocaleString());
  setText('genai-ctx-side-budget', b.maxContext.toLocaleString());
  setText('genai-ctx-side-reserved', b.reservedOutput.toLocaleString());
  setText('genai-ctx-side-free', `${freeRounded}%`);

  // Overview summary header
  const totalInfo = document.getElementById('genai-ctx-total-info');
  if (totalInfo) {
    totalInfo.textContent = `${b.totalUsed.toLocaleString()} / ${b.maxContext.toLocaleString()} tokens used`;
    totalInfo.title = `Prompt budget: ${b.maxContext.toLocaleString()} (${b.rawMaxContext.toLocaleString()} total context − ${b.reservedOutput.toLocaleString()} reserved output)`;
  }
  setText('genai-ctx-free-info', `${freeRounded}% free`);

  // Segmented monochrome bar widths
  const pct = (val) => `${Math.min(100, Math.max(0, (val / Math.max(1, b.maxContext)) * 100)).toFixed(2)}%`;
  const setWidth = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.style.width = pct(val);
  };
  setWidth('genai-bar-system', b.systemTokens);
  setWidth('genai-bar-memory', b.appMemoryTokens);
  setWidth('genai-bar-history', b.historyTokens);
  setWidth('genai-bar-captured', b.capturedTokens);

  // Legend counts
  setText('genai-legend-system', `${b.systemTokens.toLocaleString()}t`);
  setText('genai-legend-memory', `${b.appMemoryTokens.toLocaleString()}t`);
  setText('genai-legend-history', `${b.historyTokens.toLocaleString()}t`);
  setText('genai-legend-captured', `${b.capturedTokens.toLocaleString()}t`);

  // Accordion badges
  setText('genai-badge-details-system', `${b.systemTokens.toLocaleString()} tokens`);
  setText('genai-badge-details-memory', `${b.appMemoryTokens.toLocaleString()} tokens`);
  setText('genai-badge-details-history', `${b.historyTokens.toLocaleString()} tokens`);

  // Accordion contents (Overview)
  const sysCombined = [
    b.baseSystemText,
    b.skillsText ? `\n--- Active Skills (${b.skillsTokens.toLocaleString()} tokens) ---\n${b.skillsText}` : ''
  ].filter(Boolean).join('\n');
  const sysContentEl = document.getElementById('genai-content-details-system');
  if (sysContentEl) {
    sysContentEl.textContent = sysCombined || '(No system prompt configured)';
  }

  const memCombined = [
    b.appContextText ? `--- Dynamic App Context (${b.appContextTokens.toLocaleString()} tokens) ---\n${b.appContextText}` : '',
    b.memoryText ? `--- GenAI Memories & Smart Context (${b.memoryTokens.toLocaleString()} tokens) ---\n${b.memoryText}` : ''
  ].filter(Boolean).join('\n\n');
  const memContentEl = document.getElementById('genai-content-details-memory');
  if (memContentEl) {
    memContentEl.textContent = memCombined || '(No active app context or memory entries)';
  }

  const histContentEl = document.getElementById('genai-content-details-history');
  if (histContentEl) {
    histContentEl.classList.add('is-list');
    histContentEl.innerHTML = renderHistoryItemsHtml(b.historyItems);
  }

  // Dedicated Tab Views
  setText('genai-tab-badge-system', `${b.systemTokens.toLocaleString()} tokens`);
  setText('genai-tab-sub-base', `${b.baseSystemTokens.toLocaleString()} tokens`);
  setText('genai-tab-sub-skills', `${b.skillsTokens.toLocaleString()} tokens`);
  setText('genai-full-system-base', b.baseSystemText || '(No base system prompt)');
  setText('genai-full-system-skills', b.skillsText || '(No active skills enabled for this chat)');

  setText('genai-tab-badge-memory', `${b.appMemoryTokens.toLocaleString()} tokens`);
  setText('genai-tab-sub-app', `${b.appContextTokens.toLocaleString()} tokens`);
  setText('genai-tab-sub-mem', `${b.memoryTokens.toLocaleString()} tokens`);
  setText('genai-full-app-context', b.appContextText || '(No dynamic app context)');
  setText('genai-full-memory-context', b.memoryText || '(No stored memories or Smart Context active)');

  setText('genai-tab-badge-history', `${b.historyTokens.toLocaleString()} tokens`);
  const fullHistEl = document.getElementById('genai-full-history-list');
  if (fullHistEl) {
    fullHistEl.innerHTML = renderHistoryItemsHtml(b.historyItems);
  }

  // Re-sync captured data list & overview preview
  renderFetchedData();
}

export function updateFetchedDataButtonVisibility() {
  const btnOpen = document.getElementById('btn-genai-fetched-data');
  if (!btnOpen) return;
  const dataList = getFetchedDataList();
  btnOpen.classList.toggle('visible', dataList.length > 0);
}

window.updateFetchedDataButtonVisibility = updateFetchedDataButtonVisibility;
window.renderFetchedData = renderFetchedData;
window.refreshGenAIContextModal = refreshGenAIContextModal;

function getFetchedDataList() {
  const history = getGenaiHistory();
  const list = [];

  // 1. Draft uploaded images waiting in current session
  const session = getCurrentGenaiSession();
  if (session && Array.isArray(session.uploadedImages)) {
    session.uploadedImages.forEach((img) => {
      list.push({
        isUploadedImage: true,
        isDraft: true,
        imgId: img.id,
        label: img.name || 'Uploaded Image',
        size: img.base64?.length || 0,
        enabled: img.enabled !== false,
        base64: img.base64,
        timestamp: img.timestamp || new Date().toISOString()
      });
    });
  }

  // 2. Sent user images & tool-fetched data in chat history
  history.forEach((msg, msgIdx) => {
    if (msg.role === 'user' && Array.isArray(msg.images)) {
      msg.images.forEach((img, imgIdx) => {
        const isObj = typeof img === 'object' && img !== null;
        const base64 = isObj ? img.base64 : img;
        const enabled = isObj ? img.enabled !== false : true;
        const label = isObj ? (img.name || `Sent Image ${imgIdx + 1}`) : `Sent Image ${imgIdx + 1}`;
        const imgId = isObj ? (img.id || `sent_${msgIdx}_${imgIdx}`) : `sent_${msgIdx}_${imgIdx}`;
        list.push({
          isUploadedImage: true,
          isDraft: false,
          msgIdx,
          imgIdx,
          imgId,
          label,
          size: base64?.length || 0,
          enabled,
          base64,
          timestamp: msg.timestamp || new Date().toISOString()
        });
      });
    }

    if (msg.role === 'assistant' && Array.isArray(msg.tools)) {
      msg.tools.forEach((tool, toolIdx) => {
        const action = tool.action || {};
        const kind = classifyFetchedTool(action);
        if (tool.state === 'done' && kind) {
          let size = 0;
          let label = '';
          let isCleared = false;
          let extraInfo = '';

          if (kind === 'web_search') {
            const resultsStr = typeof tool.result?.results === 'string'
              ? tool.result.results
              : JSON.stringify(tool.result?.results || '');
            size = resultsStr.length;
            label = `Web Search: "${action.query || 'unknown'}"`;
            isCleared = resultsStr === 'Cleared by user.' || resultsStr.includes('Cleared by user');
          } else if (kind === 'web_fetch') {
            const contentStr = typeof tool.result?.content === 'string'
              ? tool.result.content
              : JSON.stringify(tool.result?.content || '');
            size = contentStr.length;
            label = `Web Fetch: "${action.url || 'unknown'}"`;
            isCleared = contentStr === 'Cleared by user.' || contentStr.includes('Cleared by user');
          } else {
            const isHistory = tool.result?.history !== undefined;
            const isMessages = tool.result?.messages !== undefined;
            const historyStr = isHistory
              ? (typeof tool.result.history === 'string' ? tool.result.history : JSON.stringify(tool.result.history))
              : (isMessages ? JSON.stringify(tool.result.messages) : '');

            size = historyStr.length;
            label = kind === 'group_history'
              ? 'Group Chat History'
              : (action.full || action._legacy_name === 'gethistory' ? 'Chat History (Full)' : 'Chat History');
            isCleared = historyStr.includes('user deleted the context');

            const tokensApprox = Math.round(size / 3.2);
            const msgCount = tool.result?.messages_count || tool.result?.message_count || 0;
            extraInfo = `${msgCount} msgs · ~${tokensApprox.toLocaleString()}t`;
          }

          list.push({
            msgIdx,
            toolIdx,
            name: kind,
            label,
            size,
            isCleared,
            extraInfo,
            timestamp: msg.timestamp || new Date().toISOString()
          });
        }
      });
    }
  });

  return list;
}

function buildCapturedRowsHtml(dataList) {
  if (!dataList || dataList.length === 0) {
    return `
      <div class="genai-ctx-empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="width: 28px; height: 28px; opacity: 0.55;">
          <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
          <polyline points="3.27 6.96 12 12.01 20.73 6.96"/>
          <line x1="12" y1="22.08" x2="12" y2="12"/>
        </svg>
        <div style="font-weight: 500; color: var(--text-secondary);">No captured data</div>
        <div style="font-size: 11.5px; opacity: 0.75; max-width: 300px;">Web search results, fetched pages, read chat histories, and uploaded images appear here.</div>
      </div>
    `;
  }

  return dataList.map(entry => {
    if (entry.isUploadedImage) {
      const kb = (entry.size / 1024).toFixed(1);
      const statusText = entry.enabled ? 'Active in context' : 'Excluded';
      const draftTag = entry.isDraft ? 'Draft' : 'History';
      return `
        <div class="genai-ctx-captured-row ${entry.enabled ? '' : 'is-cleared'}">
          <div class="genai-ctx-captured-icon">
            <img src="${entry.base64}" alt="" onclick="if(window.openLightbox){window.openLightbox('${entry.base64}')}else{window.open('${entry.base64}','_blank')}" />
          </div>
          <div class="genai-ctx-captured-info">
            <div class="genai-ctx-captured-label" title="${escapeHtml(entry.label)}">${escapeHtml(entry.label)}</div>
            <div class="genai-ctx-captured-meta">
              <span>${draftTag}</span>
              <span>·</span>
              <span>${kb} KB</span>
              <span>·</span>
              <span>${statusText}</span>
            </div>
          </div>
          <div class="genai-ctx-captured-controls">
            <label class="toggle-switch small" title="Include image in LLM context" style="margin: 0; display: flex;">
              <input type="checkbox" class="toggle-fetched-image" data-is-draft="${entry.isDraft}" data-msg-idx="${entry.msgIdx !== undefined ? entry.msgIdx : ''}" data-img-idx="${entry.imgIdx !== undefined ? entry.imgIdx : ''}" data-img-id="${escapeHtml(entry.imgId)}" ${entry.enabled ? 'checked' : ''}>
              <span class="toggle-slider"></span>
            </label>
            <button type="button" class="genai-ctx-icon-btn btn-delete-fetched-image" data-is-draft="${entry.isDraft}" data-msg-idx="${entry.msgIdx !== undefined ? entry.msgIdx : ''}" data-img-idx="${entry.imgIdx !== undefined ? entry.imgIdx : ''}" data-img-id="${escapeHtml(entry.imgId)}" title="Remove image">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 13px; height: 13px;">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
              </svg>
            </button>
          </div>
        </div>
      `;
    }

    const metaText = entry.isCleared
      ? 'Cleared'
      : (entry.extraInfo || `${entry.size.toLocaleString()} chars · ~${Math.round(entry.size / 3.2).toLocaleString()}t`);

    const iconSvg = (entry.name === 'chat_history' || entry.name === 'group_history')
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;

    return `
      <div class="genai-ctx-captured-row ${entry.isCleared ? 'is-cleared' : ''}">
        <div class="genai-ctx-captured-icon">${iconSvg}</div>
        <div class="genai-ctx-captured-info">
          <div class="genai-ctx-captured-label" title="${escapeHtml(entry.label)}">${escapeHtml(entry.label)}</div>
          <div class="genai-ctx-captured-meta"><span>${escapeHtml(metaText)}</span></div>
        </div>
        <div class="genai-ctx-captured-controls">
          ${entry.isCleared ? '' : `
          <button type="button" class="genai-ctx-icon-btn btn-delete-fetched-data" data-msg-idx="${entry.msgIdx}" data-tool-idx="${entry.toolIdx}" title="Prune from context">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 13px; height: 13px;">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
            </svg>
          </button>`}
        </div>
      </div>
    `;
  }).join('');
}

function bindCapturedRowHandlers(rootEl) {
  if (!rootEl) return;

  rootEl.querySelectorAll('.btn-delete-fetched-data').forEach(btn => {
    btn.addEventListener('click', async () => {
      const msgIdx = parseInt(btn.dataset.msgIdx, 10);
      const toolIdx = parseInt(btn.dataset.toolIdx, 10);
      const confirmed = await showConfirm(
        'Clear Captured Data',
        'Prune this content from GenAI context? The assistant will remember the tool ran, while its heavy text is freed.'
      );
      if (confirmed) {
        clearFetchedData(msgIdx, toolIdx);
      }
    });
  });

  rootEl.querySelectorAll('.btn-delete-fetched-image').forEach(btn => {
    btn.addEventListener('click', () => {
      const imgId = btn.dataset.imgId;
      const isDraft = btn.dataset.isDraft === 'true';
      if (isDraft) {
        if (window.deleteUploadedImage) {
          window.deleteUploadedImage(imgId);
        }
        refreshGenAIContextModal(true);
      } else {
        const msgIdx = parseInt(btn.dataset.msgIdx, 10);
        const imgIdx = parseInt(btn.dataset.imgIdx, 10);
        const history = getGenaiHistory();
        const msg = history[msgIdx];
        if (msg && Array.isArray(msg.images)) {
          msg.images.splice(imgIdx, 1);
          if (msg.images.length === 0) delete msg.images;
          saveHistory();
          renderMessages();
          renderFetchedData();
          refreshGenAIContextModal(true);
          if (window.updateGenAIContextIndicator) {
            window.updateGenAIContextIndicator(false, true);
          }
          showToast('Image removed from history');
        }
      }
    });
  });

  rootEl.querySelectorAll('.toggle-fetched-image').forEach(toggle => {
    toggle.addEventListener('change', () => {
      const imgId = toggle.dataset.imgId;
      const enabled = toggle.checked;
      const isDraft = toggle.dataset.isDraft === 'true';

      if (isDraft) {
        const session = getCurrentGenaiSession();
        if (session && Array.isArray(session.uploadedImages)) {
          const img = session.uploadedImages.find(i => i.id === imgId);
          if (img) {
            img.enabled = enabled;
            saveHistory();
            if (window.updateGenAIImagePreviews) {
              window.updateGenAIImagePreviews();
            }
            renderFetchedData();
            refreshGenAIContextModal(true);
            showToast(enabled ? 'Image included in context' : 'Image excluded from context');
          }
        }
      } else {
        const msgIdx = parseInt(toggle.dataset.msgIdx, 10);
        const imgIdx = parseInt(toggle.dataset.imgIdx, 10);
        const history = getGenaiHistory();
        const msg = history[msgIdx];
        if (msg && Array.isArray(msg.images)) {
          let img = msg.images[imgIdx];
          if (typeof img === 'string') {
            img = {
              id: imgId,
              name: `Sent Image ${imgIdx + 1}`,
              base64: img,
              enabled
            };
            msg.images[imgIdx] = img;
          } else if (typeof img === 'object' && img !== null) {
            img.enabled = enabled;
          }
          saveHistory();
          renderFetchedData();
          refreshGenAIContextModal(true);
          showToast(enabled ? 'Image included in context' : 'Image excluded from context');
        }
      }
    });
  });
}

export function renderFetchedData() {
  const container = document.getElementById('genai-fetched-data-list-container');
  const overviewContainer = document.getElementById('genai-content-details-captured');
  const countEl = document.getElementById('genai-fetched-data-count');
  const overviewBadge = document.getElementById('genai-badge-details-captured');
  const tabBadge = document.getElementById('genai-tab-badge-captured');
  const btnClearAll = document.getElementById('btn-clear-all-genai-fetched-data');

  const dataList = getFetchedDataList();
  const activeCount = dataList.filter(d => (d.isUploadedImage ? d.enabled : !d.isCleared)).length;

  if (countEl) countEl.textContent = String(activeCount);
  const itemLabel = `${activeCount} ${activeCount === 1 ? 'item' : 'items'}`;
  if (overviewBadge) overviewBadge.textContent = itemLabel;
  if (tabBadge) tabBadge.textContent = itemLabel;

  if (btnClearAll) {
    const hasPrunable = dataList.some(d => d.isUploadedImage || !d.isCleared);
    btnClearAll.disabled = !hasPrunable;
  }

  updateFetchedDataButtonVisibility();

  const html = buildCapturedRowsHtml(dataList);
  if (container) {
    container.innerHTML = html;
    bindCapturedRowHandlers(container);
  }
  if (overviewContainer) {
    overviewContainer.classList.add('is-list');
    overviewContainer.innerHTML = html;
    bindCapturedRowHandlers(overviewContainer);
  }
}

function clearFetchedData(msgIdx, toolIdx) {
  const history = getGenaiHistory();
  const msg = history[msgIdx];
  if (msg && Array.isArray(msg.tools)) {
    const tool = msg.tools[toolIdx];
    if (tool && tool.result) {
      const kind = classifyFetchedTool(tool.action);
      if (kind === 'web_search') {
        tool.result.results = 'Cleared by user.';
      } else if (kind === 'web_fetch') {
        tool.result.content = 'Cleared by user.';
      } else if (kind === 'chat_history' || kind === 'group_history') {
        if (tool.result.history !== undefined) {
          tool.result.history = '[user deleted the context for token saving purposes.]';
          delete tool.result.summary;
        } else if (tool.result.messages !== undefined) {
          tool.result.messages = '[user deleted the context for token saving purposes.]';
        }
      }
      saveHistory();
      renderMessages();
      renderFetchedData();
      refreshGenAIContextModal(true);
      if (window.updateGenAIContextIndicator) {
        window.updateGenAIContextIndicator(false, true);
      }
      showToast('Captured data cleared from context');
    }
  }
}

async function clearAllFetchedData() {
  const dataList = getFetchedDataList();
  const unclearedWeb = dataList.filter(d => !d.isUploadedImage && !d.isCleared);
  const uploadedImages = dataList.filter(d => d.isUploadedImage);

  if (unclearedWeb.length === 0 && uploadedImages.length === 0) {
    showToast('All captured data is already cleared', 'info');
    return;
  }

  const confirmed = await showConfirm(
    'Clear All Captured Data',
    'Clear all fetched web results, read chat histories, and uploaded images from GenAI context?'
  );

  if (confirmed) {
    const history = getGenaiHistory();
    let clearedCount = 0;

    history.forEach(msg => {
      if (msg.role === 'user' && Array.isArray(msg.images) && msg.images.length > 0) {
        clearedCount += msg.images.length;
        delete msg.images;
      }
      if (msg.role === 'assistant' && Array.isArray(msg.tools)) {
        msg.tools.forEach(tool => {
          const kind = classifyFetchedTool(tool.action);
          if (tool.state === 'done' && kind && tool.result) {
            if (kind === 'web_search' && tool.result.results !== 'Cleared by user.') {
              tool.result.results = 'Cleared by user.';
              clearedCount++;
            } else if (kind === 'web_fetch' && tool.result.content !== 'Cleared by user.') {
              tool.result.content = 'Cleared by user.';
              clearedCount++;
            } else if (kind === 'chat_history' || kind === 'group_history') {
              if (tool.result.history !== undefined && tool.result.history !== '[user deleted the context for token saving purposes.]') {
                tool.result.history = '[user deleted the context for token saving purposes.]';
                delete tool.result.summary;
                clearedCount++;
              } else if (tool.result.messages !== undefined && tool.result.messages !== '[user deleted the context for token saving purposes.]') {
                tool.result.messages = '[user deleted the context for token saving purposes.]';
                clearedCount++;
              }
            }
          }
        });
      }
    });

    const session = getCurrentGenaiSession();
    if (session && Array.isArray(session.uploadedImages) && session.uploadedImages.length > 0) {
      clearedCount += session.uploadedImages.length;
      session.uploadedImages = [];
    }

    if (clearedCount > 0) {
      saveHistory();
      renderMessages();
      renderFetchedData();
      refreshGenAIContextModal(true);
      if (window.updateGenAIImagePreviews) {
        window.updateGenAIImagePreviews();
      }
      if (window.updateFetchedDataButtonVisibility) {
        window.updateFetchedDataButtonVisibility();
      }
      if (window.updateGenAIContextIndicator) {
        window.updateGenAIContextIndicator(false, true);
      }
      showToast(`Cleared ${clearedCount} captured data entries from context`);
    }
  }
}
