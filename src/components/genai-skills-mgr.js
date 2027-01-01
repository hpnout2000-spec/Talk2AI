/* ════════════════════════════════════════════════════════════════════
   GenAI Skills Manager — View and manage single-file & Folder Skills
   ════════════════════════════════════════════════════════════════════ */

import { skillsStore } from '../services/skills-store.js';
import { showToast, showConfirm, showPrompt, openWindow, closeWindow } from '../main.js';
import { openSettingsView } from './settings-panel.js';
import { escapeHtml } from '../utils/helpers.js';

let expandedFilename = null;

export function initGenAISkillsMgr() {
  const btnOpen = document.getElementById('btn-open-genai-skills');
  const btnClose = document.getElementById('btn-close-genai-skills');
  const modal = document.getElementById('modal-genai-skills');
  const backdrop = modal ? modal.querySelector('.modal-backdrop') : null;
  const btnImport = document.getElementById('btn-import-genai-skill');
  const inputImport = document.getElementById('input-import-genai-skill');
  const btnOpenFolder = document.getElementById('btn-open-skills-folder');
  const btnNewSkill = document.getElementById('btn-new-genai-skill');
  const btnNewFolderSkill = document.getElementById('btn-new-folder-skill');

  if (!modal) {
    console.error('modal-genai-skills element not found');
    return;
  }

  // Open inside Settings Float & Morph (level 2 under GenAI)
  if (btnOpen) {
    btnOpen.addEventListener('click', () => {
      expandedFilename = null;
      renderSkills();
      openSettingsView('genai-skills');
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

  // Import button triggers file input
  if (btnImport && inputImport) {
    btnImport.addEventListener('click', () => {
      inputImport.click();
    });

    inputImport.addEventListener('change', handleFileImport);
  }

  // New Skill button opens Skill Studio directly inside current GenAI chat
  if (btnNewSkill) {
    btnNewSkill.addEventListener('click', () => {
      if (window.openNewSkillCreatorFromManager) {
        window.openNewSkillCreatorFromManager();
      } else {
        showToast('Skill Studio not available', 'error');
      }
    });
  }

  // New Folder Skill button creates a Knowledge Pack folder with SKILL.md
  if (btnNewFolderSkill) {
    btnNewFolderSkill.addEventListener('click', async () => {
      const folderName = await showPrompt(
        'New Knowledge Folder Skill',
        'Enter a folder name (e.g. "Blue Archive"). A SKILL.md overview file will be created inside so you or the AI can store nested reference files.',
        ''
      );
      if (!folderName || !folderName.trim()) return;
      try {
        const created = await skillsStore.createFolderSkill(folderName.trim());
        expandedFilename = created.filename;
        showToast(`Created folder skill "${created.name}"`);
        await renderSkills();
        if (window.renderChatKnowledgeList) window.renderChatKnowledgeList();
      } catch (err) {
        showToast(`Failed to create folder skill: ${err.message || err}`, 'error');
      }
    });
  }

  // Open skills folder
  if (btnOpenFolder) {
    btnOpenFolder.addEventListener('click', async () => {
      try {
        if (window.__TAURI_INTERNALS__) {
          await window.__TAURI_INTERNALS__.invoke('open_skills_folder');
        } else {
          showToast('Not running in Tauri environment', 'error');
        }
      } catch (err) {
        showToast(`Failed to open folder: ${err.message || err}`, 'error');
      }
    });
  }

  // Live refresh when AI or UI modifies skill files
  window.addEventListener('skills-updated', () => {
    const listContainer = document.getElementById('genai-skills-list-container');
    if (listContainer && listContainer.offsetParent !== null) {
      renderSkills();
    }
  });
}

async function handleFileImport(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (event) => {
    try {
      const content = event.target.result;
      const filename = file.name;

      if (!/\.(txt|md|json)$/i.test(filename)) {
        showToast('Only .txt, .md, or .json files are supported', 'error');
        return;
      }

      await skillsStore.saveSkill(filename, content);
      showToast(`Skill "${filename}" imported successfully`);
      renderSkills();
    } catch (err) {
      showToast(`Import failed: ${err.message}`, 'error');
    }
  };

  reader.onerror = () => {
    showToast('Failed to read file', 'error');
  };

  reader.readAsText(file);
  e.target.value = '';
}

export async function renderSkills() {
  const container = document.getElementById('genai-skills-list-container');
  const countEl = document.getElementById('genai-skills-count');
  if (!container) return;

  const skills = await skillsStore.getSkills();

  if (countEl) {
    countEl.textContent = skills.length;
  }

  if (skills.length === 0) {
    container.innerHTML = `
      <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: var(--space-6) 0; color: var(--text-tertiary); text-align: center; gap: 8px;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 32px; height: 32px; color: var(--text-tertiary); opacity: 0.6;">
          <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>
        </svg>
        <div style="font-size: var(--text-sm); font-weight: 500;">No skills found</div>
        <div style="font-size: var(--text-xs); opacity: 0.8;">Create a Folder Skill for RAG search or import .txt / .md / .json skills.</div>
      </div>
    `;
    return;
  }

  // If an expanded folder skill is open, fetch its reference file listing
  let expandedFolderListing = null;
  const expandedEntry = skills.find(s => s.filename === expandedFilename);
  if (expandedEntry?.is_folder) {
    try {
      expandedFolderListing = await skillsStore.listSkillFiles(expandedEntry.filename);
    } catch {
      expandedFolderListing = null;
    }
  }

  container.innerHTML = skills.map(entry => {
    const isExpanded = entry.filename === expandedFilename;
    const isDefault = !!entry.is_default;
    const isFolder = !!entry.is_folder;

    const iconSvg = isFolder
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="width: 14px; height: 14px; color: var(--text-primary); display: block;">
           <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
         </svg>`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width: 14px; height: 14px; color: var(--text-accent); display: block;">
           <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>
         </svg>`;

    const folderBadge = isFolder
      ? `<span style="font-size: 10px; background: rgba(255, 255, 255, 0.08); color: var(--text-secondary); border: 1px solid rgba(255, 255, 255, 0.12); padding: 2px 7px; border-radius: 20px; font-weight: 600; letter-spacing: 0.02em;">Folder · ${entry.file_count || 0} file${(entry.file_count || 0) === 1 ? '' : 's'}</span>`
      : '';

    const metaSubtitle = isFolder
      ? `${escapeHtml(entry.filename)}/${escapeHtml(entry.entry_file || 'SKILL.md')}${entry.folders?.length ? ` · ${escapeHtml(entry.folders.join(', '))}` : ''}`
      : escapeHtml(entry.filename);

    let expandedFilesHtml = '';
    if (isExpanded && isFolder) {
      const refFiles = (expandedFolderListing?.files || []).filter(f => !f.is_entry);
      if (refFiles.length > 0) {
        const rows = refFiles.slice(0, 30).map(f => `
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 6px; border-radius: 6px; background: rgba(255,255,255,0.03); font-size: 11px;">
            <span style="font-family: monospace; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(f.path)}</span>
            <span style="color: var(--text-tertiary); flex-shrink: 0;">${f.lines} L</span>
          </div>
        `).join('');
        const moreNote = refFiles.length > 30
          ? `<div style="font-size: 11px; color: var(--text-tertiary); padding-top: 4px;">+ ${refFiles.length - 30} more files inside folder</div>`
          : '';
        expandedFilesHtml = `
          <div class="skill-content-view" style="margin-top: 8px; padding: 10px; background: var(--bg-primary); border: 1px solid var(--border-light); border-radius: var(--radius-md); max-height: 140px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; cursor: default;">
            <div style="font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-tertiary); margin-bottom: 2px;">Knowledge Files (${refFiles.length})</div>
            ${rows}
            ${moreNote}
          </div>
        `;
      } else {
        expandedFilesHtml = `
          <div class="skill-content-view" style="margin-top: 8px; padding: 8px 10px; background: var(--bg-primary); border: 1px solid var(--border-light); border-radius: var(--radius-md); font-size: 11px; color: var(--text-tertiary); cursor: default;">
            No reference files yet. Open the folder to add .md/.txt files, or ask GenAI / Chat AI to create them with <code>knowledge.write</code>.
          </div>
        `;
      }
    }

    return `
      <div class="memory-entry skill-entry ${isExpanded ? 'expanded' : ''}" data-filename="${escapeHtml(entry.filename)}" style="cursor: pointer; transition: all 0.2s ease;">
        <div class="memory-entry-icon" style="display: flex; align-items: center; gap: 8px;">
          ${iconSvg}
        </div>
        <div class="memory-entry-body" style="flex: 1; padding: 0 4px; overflow: hidden;">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <span class="memory-entry-content" style="font-weight: 600; color: var(--text-primary); font-size: var(--text-sm);">${escapeHtml(entry.name)}</span>
            ${folderBadge}
            ${isDefault ? `
              <span style="font-size: 10px; background: rgba(14, 165, 233, 0.15); color: var(--text-accent); padding: 2px 6px; border-radius: 20px; font-weight: 600; letter-spacing: 0.02em;">Default</span>
            ` : ''}
          </div>
          <div class="memory-entry-meta" style="font-size: 11px; color: var(--text-tertiary); margin-top: 2px;">
            ${metaSubtitle}
          </div>

          ${isExpanded ? `
            <div class="skill-content-view" style="margin-top: 10px; padding: 10px; background: var(--bg-primary); border: 1px solid var(--border-light); border-radius: var(--radius-md); font-family: monospace; font-size: 12px; max-height: 150px; overflow-y: auto; color: var(--text-secondary); white-space: pre-wrap; cursor: text;">${escapeHtml(entry.content || '(Empty overview)')}</div>
            ${expandedFilesHtml}
          ` : ''}
        </div>

        <div style="display: flex; gap: 8px; align-items: center;">
          <button class="skill-entry-toggle btn-icon small" data-filename="${escapeHtml(entry.filename)}" title="${isExpanded ? 'Collapse' : 'Expand'}" style="background: none; border: none; cursor: pointer;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px; transform: ${isExpanded ? 'rotate(180deg)' : 'none'}; transition: transform 0.2s;">
              <polyline points="6 9 12 15 18 9"/>
            </svg>
          </button>

          ${isFolder ? `
            <button class="skill-entry-open-folder btn-icon small" data-filename="${escapeHtml(entry.filename)}" title="Open skill folder" style="background: none; border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 4px; color: var(--text-tertiary);">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
              </svg>
            </button>
          ` : ''}

          ${!isDefault ? `
            <button class="skill-entry-edit" data-filename="${escapeHtml(entry.filename)}" title="${isFolder ? 'Edit SKILL.md in Skill Studio' : 'Edit in Skill Studio'}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 12px; height: 12px;">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
              </svg>
              Edit
            </button>
            <button class="skill-entry-delete btn-icon small" data-filename="${escapeHtml(entry.filename)}" data-is-folder="${isFolder ? '1' : '0'}" title="${isFolder ? 'Delete folder skill and all its files' : 'Delete skill'}" style="background: none; border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 4px; color: var(--text-tertiary);">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;">
                <polyline points="3 6 5 6 21 6"></polyline>
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
              </svg>
            </button>
          ` : ''}

          <button class="skill-entry-activate" data-filename="${escapeHtml(entry.filename)}" title="Toggle activate in GenAI" style="background: none; border: none; cursor: pointer; padding: 0; display: flex; align-items: center; justify-content: center; width: 44px; height: 24px; flex-shrink: 0;">
            <label class="toggle-switch small" style="pointer-events: none; flex-shrink: 0; margin: 0;">
              <input type="checkbox" ${(() => {
                try {
                  const active = window.getGenAiActiveSkills ? window.getGenAiActiveSkills() : [];
                  const fname = entry.filename;
                  const isAct = active.includes(fname);
                  return isAct ? 'checked' : '';
                } catch (e) { return ''; }
              })()} />
              <span class="toggle-slider"></span>
            </label>
          </button>
        </div>
      </div>
    `;
  }).join('');

  // Click on row toggles expansion
  container.querySelectorAll('.skill-entry').forEach(row => {
    row.addEventListener('click', (e) => {
      if (
        e.target.closest('.skill-entry-delete') ||
        e.target.closest('.skill-content-view') ||
        e.target.closest('.skill-entry-toggle') ||
        e.target.closest('.skill-entry-activate') ||
        e.target.closest('.skill-entry-edit') ||
        e.target.closest('.skill-entry-open-folder')
      ) {
        return;
      }

      const filename = row.dataset.filename;
      expandedFilename = expandedFilename === filename ? null : filename;
      renderSkills();
    });
  });

  // Expand toggle buttons
  container.querySelectorAll('.skill-entry-toggle').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const filename = btn.dataset.filename;
      expandedFilename = expandedFilename === filename ? null : filename;
      renderSkills();
    });
  });

  // Open subfolder buttons
  container.querySelectorAll('.skill-entry-open-folder').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const filename = btn.dataset.filename;
      try {
        await skillsStore.openSkillSubfolder(filename);
      } catch (err) {
        showToast(`Failed to open folder: ${err.message || err}`, 'error');
      }
    });
  });

  // Activate toggle buttons
  container.querySelectorAll('.skill-entry-activate').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const filename = btn.dataset.filename;
      try {
        if (window.toggleGenAiSkill) {
          const lowerFname = filename.toLowerCase().trim();
          const id = (lowerFname === 'nhentai' || lowerFname === 'nhentai.txt') ? 'nhentai' :
                     (lowerFname === 'gelbooru' || lowerFname === 'gelbooru.txt') ? 'gelbooru' : filename;
          await window.toggleGenAiSkill(id, btn);
          await renderSkills();
        } else {
          showToast('Skill activation not available', 'error');
        }
      } catch (err) {
        showToast('Failed to toggle skill', 'error');
      }
    });
  });

  // Handle delete click
  container.querySelectorAll('.skill-entry-delete').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const filename = btn.dataset.filename;
      const isFolder = btn.dataset.isFolder === '1';
      const confirmed = await showConfirm(
        isFolder ? 'Delete Folder Skill' : 'Delete Skill',
        isFolder
          ? `Are you sure you want to permanently delete the folder skill "${filename}" and all reference files inside it?`
          : `Are you sure you want to delete the skill "${filename}"?`
      );
      if (confirmed) {
        try {
          await skillsStore.deleteSkill(filename);
          showToast(isFolder ? `Folder skill "${filename}" deleted` : 'Skill deleted successfully');
          if (expandedFilename === filename) expandedFilename = null;
          renderSkills();
          if (window.syncKnowledgeIndicators) window.syncKnowledgeIndicators();
        } catch (err) {
          showToast(`Failed to delete skill: ${err.message}`, 'error');
        }
      }
    });
  });

  // Handle edit click — open in Skill Creator
  container.querySelectorAll('.skill-entry-edit').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const filename = btn.dataset.filename;
      const skill = await skillsStore.getSkill(filename);
      if (!skill) {
        showToast('Skill not found', 'error');
        return;
      }

      if (window.openSkillCreatorFromManager) {
        window.openSkillCreatorFromManager(skill.content, skill.filename);
      } else {
        showToast('Skill Creator not available', 'error');
      }
    });
  });
}

// Bind globally
window.renderSkills = renderSkills;
