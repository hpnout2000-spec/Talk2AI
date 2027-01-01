import { settingsStore, SETTING_META } from './settings-store.js';

function getAppSettingsContent() {
  const settings = settingsStore.get();
  const settingsList = Object.entries(SETTING_META).map(([key, meta]) => {
    const val = settings[key];
    return {
      key,
      label: meta.label,
      type: meta.type,
      values: meta.values || undefined,
      value: val
    };
  });
  return JSON.stringify({
    name: "App Settings",
    description: "VibeChatting Application Settings Guide and Key-Value Options",
    settings: settingsList
  }, null, 2);
}

async function invokeTauri(cmd, args = {}) {
  if (window.__TAURI_INTERNALS__) {
    return await window.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  throw new Error('Not running in Tauri environment');
}

const DEFAULT_SKILL_FILENAMES = new Set([
  'VibeChatting Guide.txt',
  'GenAI Features.json',
  'Internet Browser.json',
  'App Settings.json'
]);

const DEFAULT_GUIDE_CONTENT = `VibeChatting Application Guide:
- Characters: Users can chat with individual character cards. Each character has a unique description, personality, scenario, system prompt, and alternate greetings.
- Group Chats: Multiple characters can be added to a group chat. The response mode can be Auto (AI chooses who speaks) or Round-robin.
- RPG Game Mode: Interactive text-based RPG adventures where a Game Master (GM) guides the story, tracks stats (HP, Stress, Lust, Money), manages scene choices, and maintains a story chronicle.
- Settings: Customizable parameters including API URL, font size, AI comments, AI suggestions, Thinking Mode, Auto Memory, and translation options.`;

const DEFAULT_FEATURES_CONTENT = `{
  "name": "GenAI Features",
  "capabilities": [
    "Personal Memory & Smart Context: Recall/save long-term chat summaries and remember personal facts using the 'memory' tool group (recall, save_context, add_fact, delete_fact, list_facts).",
    "Character & Lorebook Workbench: Search characters by name/description, inspect specific fields, create cards, and surgically edit fields (set/append/replace) via 'character' and 'lorebook' tool groups.",
    "Knowledge Pack RAG: Folder skills store compact overviews (SKILL.md) with nested reference files searched, read, created, and edited on demand via the 'knowledge' tool group.",
    "Interface Controls: Search and update app settings on request via 'app' (get_settings, set_setting, list_skills, read_skill, toggle_skill, create_folder_skill).",
    "Active Roleplay Interventions: Read/search chat history, switch or rename chats, send RP messages, manage group chats, or play RPG games via 'chat', 'group', and 'game' tool groups."
  ]
}`;

const DEFAULT_INTERNET_CONTENT = `{
  "name": "Web Search",
  "capabilities": [
    "Web Search: Search the web for real-time information, weather, news, facts, and documentation using the 'web' tool group (action: 'search').",
    "Web Page Reader: Fetch and read the text content of a specific webpage or URL using the 'web' tool group (action: 'fetch')."
  ],
  "instructions": "Whenever the user asks about current events, facts you don't know, or requests web data, write a brief 1-5 word status note in the user's language and emit one of these JSON commands on its own line:\n1. {\"tool\":\"web\",\"action\":\"search\",\"query\":\"your search query\"}\n2. {\"tool\":\"web\",\"action\":\"fetch\",\"url\":\"https://...\"}"
}`;

const LOCAL_FOLDER_FILES_KEY = 'vibechat_folder_skill_files';

let userSkillsLocal = [];
let cachedSkills = [];

function emitSkillsUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('skills-updated'));
  }
}

function loadLocalFolderFilesMap() {
  try {
    const raw = localStorage.getItem(LOCAL_FOLDER_FILES_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLocalFolderFilesMap(map) {
  try {
    localStorage.setItem(LOCAL_FOLDER_FILES_KEY, JSON.stringify(map));
  } catch (e) {
    console.warn('Failed to persist local folder skill files:', e);
  }
}

function normalizeRelPath(relPath) {
  const parts = String(relPath || '')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.some(p => p === '.' || p === '..' || p.startsWith('.'))) {
    throw new Error(`Invalid relative path: "${relPath}"`);
  }
  return parts.join('/');
}

function extractHeadingsJS(content) {
  const headings = [];
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trimStart();
    if (t.startsWith('```') || t.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = t.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (m) {
      headings.push({ level: m[1].length, title: m[2].trim(), line: i + 1 });
    }
  }
  return headings;
}

function findSectionRangeJS(lines, sectionQuery) {
  const q = String(sectionQuery || '').trim().toLowerCase();
  if (!q) return null;
  const headings = extractHeadingsJS(lines.join('\n'));
  let idx = headings.findIndex(h => h.title.toLowerCase() === q);
  if (idx === -1) idx = headings.findIndex(h => h.title.toLowerCase().includes(q));
  if (idx === -1) return null;
  const matched = headings[idx];
  let endLine = lines.length;
  for (let i = idx + 1; i < headings.length; i++) {
    if (headings[i].level <= matched.level) {
      endLine = Math.max(matched.line, headings[i].line - 1);
      break;
    }
  }
  return [matched.line, endLine];
}

function normalizeSkillEntry(s) {
  return {
    name: s.name || s.filename || 'Untitled',
    filename: s.filename,
    is_default: !!s.is_default,
    content: typeof s.content === 'string' ? s.content : '',
    is_folder: !!s.is_folder,
    entry_file: s.entry_file || (s.is_folder ? 'SKILL.md' : null),
    file_count: typeof s.file_count === 'number' ? s.file_count : 0,
    folders: Array.isArray(s.folders) ? s.folders : []
  };
}

export const skillsStore = {
  getSkillsCached() {
    return cachedSkills;
  },

  async getSkills() {
    // 1. Try Tauri
    try {
      const result = await invokeTauri('load_skills');
      if (result) {
        let skills = JSON.parse(result).map(s => {
          const norm = normalizeSkillEntry(s);
          if (norm.filename === 'App Settings.json') {
            norm.content = getAppSettingsContent();
          }
          return norm;
        });
        cachedSkills = skills;
        return skills;
      }
    } catch (e) {
      console.warn('Tauri load skills failed, using fallback:', e);
    }

    // 2. Browser fallback: Merge defaults with local storage skills
    const defaults = [
      {
        name: 'VibeChatting Guide',
        filename: 'VibeChatting Guide.txt',
        is_default: true,
        content: DEFAULT_GUIDE_CONTENT,
        is_folder: false
      },
      {
        name: 'nhentai',
        filename: 'nhentai',
        is_default: true,
        content: `nhentai Skill: Tag Search Assistant\nPurpose: Help user search and browse galleries, tags, and related content from the nhentai API v2.\nUsage: Activate this skill for the current chat to enable nhentai-specific tool calls (search_galleries, get_gallery, get_cover, get_page, search_tags, etc.). Do NOT expose API keys in chat text.`,
        is_folder: false
      },
      {
        name: 'Gelbooru',
        filename: 'gelbooru',
        is_default: true,
        content: `Gelbooru Skill: Image Search Assistant\nPurpose: Help user search and browse posts, tags, and related comments from the Gelbooru API.\nUsage: Activate this skill for the current chat to enable Gelbooru-specific tool calls (gelbooru_search_posts, gelbooru_get_post, gelbooru_get_image, gelbooru_search_tags, gelbooru_get_comments, etc.). Do NOT expose API keys in chat text.`,
        is_folder: false
      },
      {
        name: 'GenAI Features',
        filename: 'GenAI Features.json',
        is_default: true,
        content: DEFAULT_FEATURES_CONTENT,
        is_folder: false
      },
      {
        name: 'Web Search',
        filename: 'Internet Browser.json',
        is_default: true,
        content: DEFAULT_INTERNET_CONTENT,
        is_folder: false
      },
      {
        name: 'App Settings',
        filename: 'App Settings.json',
        is_default: true,
        content: getAppSettingsContent(),
        is_folder: false
      }
    ];

    try {
      const saved = localStorage.getItem('vibechat_user_skills');
      if (saved) {
        userSkillsLocal = JSON.parse(saved);
      }
    } catch (e) {
      console.warn('LocalStorage load skills failed:', e);
    }

    const folderMap = loadLocalFolderFilesMap();
    const enrichedUser = userSkillsLocal.map(raw => {
      const s = normalizeSkillEntry(raw);
      if (s.is_folder) {
        const filesObj = folderMap[s.filename] || {};
        const relPaths = Object.keys(filesObj).filter(p => p.toLowerCase() !== 'skill.md');
        const topDirs = new Set();
        relPaths.forEach(p => {
          const idx = p.indexOf('/');
          if (idx > 0) topDirs.add(p.slice(0, idx));
        });
        s.file_count = relPaths.length;
        s.folders = Array.from(topDirs).sort((a, b) => a.localeCompare(b));
      }
      return s;
    });

    cachedSkills = [...defaults.map(normalizeSkillEntry), ...enrichedUser];
    return cachedSkills;
  },

  async getSkill(filename) {
    const list = await this.getSkills();
    return list.find(s => s.filename === filename) || null;
  },

  async saveSkill(filename, content) {
    if (DEFAULT_SKILL_FILENAMES.has(filename)) {
      throw new Error('Cannot overwrite default skills');
    }

    const existing = cachedSkills.find(s => s.filename === filename);
    const isFolder = !!existing?.is_folder;
    const name = isFolder ? filename : filename.replace(/\.(txt|json|md)$/i, '');

    // 1. Try Tauri first
    try {
      await invokeTauri('save_skill', { filename, content });
      await this.getSkills();
      emitSkillsUpdated();
      return;
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw e;
      }
    }

    // 2. Browser fallback
    const list = await this.getSkills();
    const userList = list.filter(s => !s.is_default);
    const existingIdx = userList.findIndex(s => s.filename === filename);
    const newSkill = normalizeSkillEntry({
      ...(existingIdx >= 0 ? userList[existingIdx] : {}),
      name,
      filename,
      is_default: false,
      is_folder: isFolder,
      entry_file: isFolder ? (existing?.entry_file || 'SKILL.md') : null,
      content
    });

    if (existingIdx >= 0) userList[existingIdx] = newSkill;
    else userList.push(newSkill);

    userSkillsLocal = userList;
    localStorage.setItem('vibechat_user_skills', JSON.stringify(userSkillsLocal));
    await this.getSkills();
    emitSkillsUpdated();
  },

  async deleteSkill(filename) {
    if (DEFAULT_SKILL_FILENAMES.has(filename)) {
      throw new Error('Cannot delete default skills');
    }

    // 1. Try Tauri first
    try {
      await invokeTauri('delete_skill', { filename });
      await this.getSkills();
      emitSkillsUpdated();
      return;
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw e;
      }
    }

    // 2. Browser fallback
    const list = await this.getSkills();
    userSkillsLocal = list.filter(s => !s.is_default && s.filename !== filename);
    localStorage.setItem('vibechat_user_skills', JSON.stringify(userSkillsLocal));
    const folderMap = loadLocalFolderFilesMap();
    if (folderMap[filename]) {
      delete folderMap[filename];
      saveLocalFolderFilesMap(folderMap);
    }
    await this.getSkills();
    emitSkillsUpdated();
  },

  async createFolderSkill(name, content = '') {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Folder skill name is required.');

    try {
      const raw = await invokeTauri('create_folder_skill', {
        name: clean,
        content: content && content.trim() ? content : null
      });
      const created = normalizeSkillEntry(JSON.parse(raw));
      await this.getSkills();
      emitSkillsUpdated();
      return created;
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw new Error(typeof e === 'string' ? e : (e?.message || String(e)));
      }
    }

    // Browser fallback
    const defaultBody = (content && content.trim()) ? content : `# ${clean}\n\n## Overview\nAdd the core overview and rules here. Store detailed entries as separate .md files inside this skill folder.\n\n## Retrieval Instructions\nWhen the user asks about a specific character, faction, or event, call \`knowledge.search\` and \`knowledge.read\` before answering.\n`;
    const list = await this.getSkills();
    const userList = list.filter(s => !s.is_default);
    const created = normalizeSkillEntry({
      name: clean,
      filename: clean,
      is_default: false,
      is_folder: true,
      entry_file: 'SKILL.md',
      content: defaultBody,
      file_count: 0,
      folders: []
    });
    const idx = userList.findIndex(s => s.filename === clean);
    if (idx >= 0) userList[idx] = created;
    else userList.push(created);
    userSkillsLocal = userList;
    localStorage.setItem('vibechat_user_skills', JSON.stringify(userSkillsLocal));
    const folderMap = loadLocalFolderFilesMap();
    if (!folderMap[clean]) folderMap[clean] = {};
    folderMap[clean]['SKILL.md'] = defaultBody;
    saveLocalFolderFilesMap(folderMap);
    await this.getSkills();
    emitSkillsUpdated();
    return created;
  },

  async openSkillSubfolder(skillDir) {
    return await invokeTauri('open_skill_subfolder', { skillDir });
  },

  async listSkillFiles(skillDir, subpath = '') {
    try {
      const raw = await invokeTauri('list_skill_files', {
        skillDir,
        subpath: subpath && subpath.trim() ? subpath.trim() : null
      });
      return JSON.parse(raw);
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw new Error(typeof e === 'string' ? e : (e?.message || String(e)));
      }
    }

    // Browser fallback
    const folderMap = loadLocalFolderFilesMap();
    const filesObj = folderMap[skillDir] || {};
    const prefix = subpath && subpath.trim() ? normalizeRelPath(subpath) + '/' : '';
    const folders = new Set();
    const files = [];
    for (const [p, body] of Object.entries(filesObj)) {
      if (prefix && !p.startsWith(prefix)) continue;
      const rest = prefix ? p.slice(prefix.length) : p;
      const slash = rest.indexOf('/');
      if (slash > 0) folders.add(rest.slice(0, slash));
      files.push({
        path: p,
        size: body.length,
        lines: body.split('\n').length,
        title: (body.match(/^#\s+(.+)$/m) || [])[1] || null,
        aliases: [],
        is_entry: p.toLowerCase() === 'skill.md'
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    return {
      skill: skillDir,
      subpath: subpath || '',
      total_files: files.length,
      truncated: false,
      folders: Array.from(folders).sort(),
      files
    };
  },

  async searchSkillFiles(skillDir, queries, subpath = '', maxResults = 8) {
    const queryList = (Array.isArray(queries) ? queries : [queries])
      .map(q => String(q || '').trim())
      .filter(Boolean);
    if (queryList.length === 0) {
      throw new Error('Search query cannot be empty.');
    }

    try {
      const raw = await invokeTauri('search_skill_files', {
        skillDir,
        queries: queryList,
        subpath: subpath && subpath.trim() ? subpath.trim() : null,
        maxResults
      });
      return JSON.parse(raw);
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw new Error(typeof e === 'string' ? e : (e?.message || String(e)));
      }
    }

    // Browser fallback
    const folderMap = loadLocalFolderFilesMap();
    const filesObj = folderMap[skillDir] || {};
    const prefix = subpath && subpath.trim() ? normalizeRelPath(subpath) + '/' : '';
    const terms = queryList.map(q => q.toLowerCase());
    const results = [];

    for (const [p, body] of Object.entries(filesObj)) {
      if (prefix && !p.startsWith(prefix)) continue;
      const pLower = p.toLowerCase();
      const bLower = body.toLowerCase();
      let score = 0;
      const matchedTerms = [];
      for (const t of terms) {
        if (pLower.includes(t)) { score += 20; matchedTerms.push(t); }
        if (bLower.includes(t)) { score += 10; if (!matchedTerms.includes(t)) matchedTerms.push(t); }
      }
      if (score > 0) {
        const lines = body.split('\n');
        const snippets = [];
        for (let i = 0; i < lines.length && snippets.length < 3; i++) {
          if (terms.some(t => lines[i].toLowerCase().includes(t))) {
            snippets.push({ line: i + 1, section: null, text: lines[i].trim().slice(0, 220) });
          }
        }
        results.push({
          path: p,
          score,
          title: (body.match(/^#\s+(.+)$/m) || [])[1] || null,
          aliases: [],
          matched_terms: matchedTerms,
          snippets
        });
      }
    }

    results.sort((a, b) => b.score - a.score);
    return {
      skill: skillDir,
      queries: queryList,
      total_files_searched: Object.keys(filesObj).length,
      total_matches: results.length,
      results: results.slice(0, maxResults)
    };
  },

  async readSkillFile(skillDir, relPath, { section = null, startLine = null, endLine = null } = {}) {
    try {
      const raw = await invokeTauri('read_skill_file', {
        skillDir,
        relPath,
        section: section || null,
        startLine: startLine != null ? Number(startLine) : null,
        endLine: endLine != null ? Number(endLine) : null
      });
      return JSON.parse(raw);
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw new Error(typeof e === 'string' ? e : (e?.message || String(e)));
      }
    }

    // Browser fallback
    const norm = normalizeRelPath(relPath);
    const folderMap = loadLocalFolderFilesMap();
    const content = folderMap[skillDir]?.[norm];
    if (content === undefined) {
      throw new Error(`File "${norm}" not found in skill "${skillDir}".`);
    }
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const headings = extractHeadingsJS(content);
    let s = 1;
    let e = lines.length;
    if (section) {
      const r = findSectionRangeJS(lines, section);
      if (!r) throw new Error(`Section "${section}" not found in "${norm}".`);
      [s, e] = r;
    } else if (startLine != null || endLine != null) {
      s = Math.max(1, Number(startLine || 1));
      e = Math.min(lines.length, Number(endLine || lines.length));
    }
    const sliced = lines.slice(s - 1, e).join('\n');
    const truncated = sliced.length > 12000;
    return {
      skill: skillDir,
      path: norm,
      title: (content.match(/^#\s+(.+)$/m) || [])[1] || null,
      aliases: [],
      total_lines: lines.length,
      returned_start_line: s,
      returned_end_line: e,
      truncated,
      headings,
      content: truncated ? sliced.slice(0, 12000) : sliced
    };
  },

  async writeSkillFile(skillDir, relPath, content, mode = 'overwrite') {
    try {
      const raw = await invokeTauri('write_skill_file', {
        skillDir,
        relPath,
        content: String(content ?? ''),
        mode: mode || 'overwrite'
      });
      const res = JSON.parse(raw);
      await this.getSkills();
      emitSkillsUpdated();
      return res;
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw new Error(typeof e === 'string' ? e : (e?.message || String(e)));
      }
    }

    // Browser fallback
    const norm = normalizeRelPath(relPath);
    const folderMap = loadLocalFolderFilesMap();
    if (!folderMap[skillDir]) folderMap[skillDir] = {};
    const existed = folderMap[skillDir][norm] !== undefined;
    if (mode === 'create_only' && existed) {
      throw new Error(`File "${norm}" already exists in skill "${skillDir}".`);
    }
    const body = (mode === 'append' && existed)
      ? `${folderMap[skillDir][norm]}\n\n${content}`
      : String(content ?? '');
    folderMap[skillDir][norm] = body;
    saveLocalFolderFilesMap(folderMap);
    await this.getSkills();
    emitSkillsUpdated();
    return {
      success: true,
      skill: skillDir,
      path: norm,
      mode,
      created: !existed,
      bytes: body.length,
      lines: body.split('\n').length
    };
  },

  async editSkillFile(skillDir, relPath, { oldText = null, newText = '', replaceAll = false, section = null, startLine = null, endLine = null } = {}) {
    try {
      const raw = await invokeTauri('edit_skill_file', {
        skillDir,
        relPath,
        oldText: oldText || null,
        newText: newText != null ? String(newText) : '',
        replaceAll: !!replaceAll,
        section: section || null,
        startLine: startLine != null ? Number(startLine) : null,
        endLine: endLine != null ? Number(endLine) : null
      });
      const res = JSON.parse(raw);
      await this.getSkills();
      emitSkillsUpdated();
      return res;
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw new Error(typeof e === 'string' ? e : (e?.message || String(e)));
      }
    }

    // Browser fallback
    const norm = normalizeRelPath(relPath);
    const folderMap = loadLocalFolderFilesMap();
    const rawContent = folderMap[skillDir]?.[norm];
    if (rawContent === undefined) {
      throw new Error(`File "${norm}" does not exist in skill "${skillDir}".`);
    }
    const normRaw = rawContent.replace(/\r\n/g, '\n');
    const linesBefore = normRaw.split('\n').length;
    let updated = normRaw;
    if (oldText) {
      if (!normRaw.includes(oldText)) throw new Error(`Could not find old_text in "${norm}".`);
      updated = replaceAll ? normRaw.split(oldText).join(newText) : normRaw.replace(oldText, newText);
    } else if (section) {
      const lines = normRaw.split('\n');
      const r = findSectionRangeJS(lines, section);
      if (!r) throw new Error(`Section "${section}" not found in "${norm}".`);
      const head = lines.slice(0, r[0] - 1);
      if (!String(newText).trimStart().startsWith('#')) head.push(lines[r[0] - 1]);
      updated = [...head, String(newText), ...lines.slice(r[1])].join('\n');
    } else if (startLine != null) {
      const lines = normRaw.split('\n');
      const s = Math.max(1, Number(startLine));
      const e = Math.min(lines.length, Number(endLine || s));
      updated = [...lines.slice(0, s - 1), ...String(newText).split('\n'), ...lines.slice(e)].join('\n');
    } else {
      throw new Error('Provide old_text, section, or start_line for edit.');
    }
    folderMap[skillDir][norm] = updated;
    saveLocalFolderFilesMap(folderMap);
    await this.getSkills();
    emitSkillsUpdated();
    return {
      success: true,
      skill: skillDir,
      path: norm,
      lines_before: linesBefore,
      lines_after: updated.split('\n').length
    };
  },

  async deleteSkillFile(skillDir, relPath) {
    try {
      const raw = await invokeTauri('delete_skill_file', { skillDir, relPath });
      const res = JSON.parse(raw);
      await this.getSkills();
      emitSkillsUpdated();
      return res;
    } catch (e) {
      if (window.__TAURI_INTERNALS__) {
        throw new Error(typeof e === 'string' ? e : (e?.message || String(e)));
      }
    }

    // Browser fallback
    const norm = normalizeRelPath(relPath);
    if (norm.toLowerCase() === 'skill.md') {
      throw new Error('Cannot delete SKILL.md via deleteSkillFile.');
    }
    const folderMap = loadLocalFolderFilesMap();
    if (!folderMap[skillDir] || folderMap[skillDir][norm] === undefined) {
      throw new Error(`File "${norm}" not found in skill "${skillDir}".`);
    }
    delete folderMap[skillDir][norm];
    saveLocalFolderFilesMap(folderMap);
    await this.getSkills();
    emitSkillsUpdated();
    return { success: true, skill: skillDir, deleted_path: norm };
  },

  /**
   * Build a compact, KV-cache-friendly manifest block for an active Folder Skill.
   * Lists exact files when small (<= 45 files), or folder summary when large.
   */
  async buildFolderSkillManifest(skill) {
    if (!skill?.is_folder) return '';
    try {
      const listing = await this.listSkillFiles(skill.filename);
      const refFiles = (listing.files || []).filter(f => !f.is_entry);
      const folders = listing.folders || skill.folders || [];
      const lines = [];
      lines.push(`[Knowledge Folder: "${skill.filename}" | ${refFiles.length} reference file(s)${folders.length ? ` | folders: ${folders.join(', ')}` : ''}]`);

      if (refFiles.length > 0 && refFiles.length <= 45) {
        lines.push('Files inside this skill folder:');
        for (const f of refFiles) {
          const metaParts = [];
          if (f.title) metaParts.push(f.title);
          if (f.aliases && f.aliases.length > 0) metaParts.push(`aliases: ${f.aliases.slice(0, 5).join(', ')}`);
          lines.push(`- ${f.path}${metaParts.length ? ` (${metaParts.join(' — ')})` : ''}`);
        }
      } else if (refFiles.length > 45) {
        lines.push(`Subfolders: ${folders.length ? folders.join(', ') : '(root)'} — ${refFiles.length} total files. Use knowledge.list or knowledge.search to locate specific files.`);
      } else {
        lines.push('No reference files yet. You can create new files inside this folder using knowledge.write (e.g. path: "students/name.md").');
      }
      return lines.join('\n');
    } catch (e) {
      console.warn('Failed to build folder skill manifest:', e);
      return `[Knowledge Folder: "${skill.filename}" | ${skill.file_count || 0} reference file(s)]`;
    }
  }
};
