/* ════════════════════════════════════════════════════════════════════
   GenAI Domain Tools: `app`, `image`, `web`, `gelbooru`, `nhentai`,
   `creator`, `skill_editor`, `control`
   Dynamic context-gated tools for settings, skills, ComfyUI/ImageRed,
   web search, booru/nhentai, and editor modes.
   ════════════════════════════════════════════════════════════════════ */

import { settingsStore, SETTING_META } from '../settings-store.js';
import { skillsStore } from '../skills-store.js';
import { chatStore } from '../chat-store.js';
import { generateImageComfyUI, buildAutoPromptFromContext } from '../comfyui-service.js';
import { imageSessionStore } from '../image-session-store.js';
import { gelbooruApi } from '../gelbooru-api.js';
import { nhentaiApi } from '../nhentai-api.js';
import { appState } from '../../state.js';
import { renderMarkdown, escapeHtml } from '../../utils/helpers.js';
import { buildDoneBadgeHtml, buildDetailsHtml } from './registry.js';

// ─── 1. APP (Settings, Skills, NameGen) ─────────────────────────────
export const appTool = {
  name: 'app',
  label: 'App',
  description: 'Inspect or modify VibeChatting settings and manage background skills. Only list/read/toggle skills when the user explicitly asks about them.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode,
  actions: {
    get_settings: {
      summary: 'Search or inspect VibeChatting settings keys, types, allowed values, and current values. Pass `query` to filter (e.g. "font", "blur", "safe", "thinking").',
      preamble: 'required_short',
      params: {
        query: { type: 'string', description: 'Optional keyword to filter settings by key or label.' }
      },
      example: { tool: 'app', action: 'get_settings', query: 'font' }
    },
    set_setting: {
      summary: 'Update a VibeChatting setting by key. Call `app.get_settings` first if you are not 100% sure of the exact key or type.',
      preamble: 'required_short',
      params: {
        key: { type: 'string', required: true, description: 'Exact setting key (e.g. "font_size", "ai_comments_enabled").' },
        value: { type: 'string', required: true, description: 'New value (boolean, number, or string matching setting type).' }
      },
      example: { tool: 'app', action: 'set_setting', key: 'font_size', value: 18 }
    },
    list_skills: {
      summary: 'List all available skills/guides. ONLY call when user directly asks about skills.',
      preamble: 'required_short',
      params: {},
      example: { tool: 'app', action: 'list_skills' }
    },
    read_skill: {
      summary: 'Read the full contents of a skill file by exact filename.',
      preamble: 'required_short',
      params: {
        filename: { type: 'string', required: true, description: 'Exact skill filename (e.g. "VibeChatting Guide.txt").' }
      },
      example: { tool: 'app', action: 'read_skill', filename: 'VibeChatting Guide.txt' }
    },
    toggle_skill: {
      summary: 'Activate or deactivate a skill (file or folder skill) for the current GenAI session.',
      preamble: 'required_short',
      params: {
        filename: { type: 'string', required: true, description: 'Skill filename, folder skill name, or "nhentai" / "gelbooru".' },
        active: { type: 'boolean', required: true, description: 'true to activate, false to deactivate.' }
      },
      example: { tool: 'app', action: 'toggle_skill', filename: 'Blue Archive', active: true }
    },
    create_folder_skill: {
      summary: 'Create a new Folder Skill (Knowledge Pack) with an entry SKILL.md overview file, and optionally activate it immediately so you can populate reference files with `knowledge.write`.',
      preamble: 'required_short',
      params: {
        name: { type: 'string', required: true, description: 'Folder skill name (e.g. "Blue Archive").' },
        content: { type: 'string', description: 'Optional initial SKILL.md overview content.' },
        activate: { type: 'boolean', description: 'Activate immediately in the current session (default true).' }
      },
      example: { tool: 'app', action: 'create_folder_skill', name: 'Blue Archive', activate: true }
    },
    generate_name: {
      summary: 'Generate a random character name via API Ninjas.',
      preamble: 'required_short',
      isEnabled: (ctx) => (ctx.activeSkills || []).includes('namegen'),
      params: {
        gender: { type: 'string', enum: ['boy', 'girl', 'neutral'], description: 'Name gender.' },
        popular_only: { type: 'boolean', description: 'Popular names only (default true).' }
      },
      example: { tool: 'app', action: 'generate_name', gender: 'girl', popular_only: true }
    }
  },

  async execute(call, ctx = {}) {
    const act = call.action;

    if (act === 'get_settings') {
      const settings = settingsStore.get();
      const q = String(call.query || '').trim().toLowerCase();
      const terms = q ? q.split(/\s+/).filter(Boolean) : [];

      let items = Object.entries(SETTING_META).map(([key, meta]) => ({
        key,
        label: meta.label,
        type: meta.type,
        values: meta.values || undefined,
        value: settings[key]
      }));

      if (terms.length > 0) {
        items = items.filter(it => {
          const hay = `${it.key} ${it.label || ''}`.toLowerCase();
          return terms.some(t => hay.includes(t));
        });
      }

      return {
        query: q || null,
        count: items.length,
        settings: items.slice(0, 40),
        ...(items.length > 40 ? { hint: 'More than 40 settings matched. Pass a narrower "query" to filter.' } : {})
      };
    }

    if (act === 'set_setting') {
      const { key, value } = call;
      if (!SETTING_META[key]) {
        return {
          error: `Unknown setting key "${key}". Call {"tool":"app","action":"get_settings","query":"..."} to find the exact key.`
        };
      }
      const current = settingsStore.get();
      await settingsStore.save({ ...current, [key]: value });
      if (key === 'italic_asterisks') document.body.classList.toggle('settings-italic-asterisks', !!value);
      if (key === 'ai_comments_enabled') document.body.classList.toggle('ai-comments-enabled', !!value);
      if (key === 'font_size') document.documentElement.style.setProperty('--text-base', `${value / 16}rem`);
      return { success: true, key, new_value: value };
    }

    if (act === 'list_skills') {
      const list = await skillsStore.getSkills();
      return {
        count: list.length,
        skills: list.map(s => ({
          name: s.name,
          filename: s.filename,
          is_default: s.is_default,
          is_folder: !!s.is_folder,
          ...(s.is_folder ? { entry_file: s.entry_file || 'SKILL.md', file_count: s.file_count || 0, folders: s.folders || [] } : {})
        }))
      };
    }

    if (act === 'read_skill') {
      if (!call.filename) return { error: 'Missing "filename" parameter.' };
      const skill = await skillsStore.getSkill(call.filename);
      if (!skill) return { error: `Skill "${call.filename}" not found. Call app.list_skills to see exact filenames.` };
      return {
        filename: skill.filename,
        is_folder: !!skill.is_folder,
        ...(skill.is_folder ? { entry_file: skill.entry_file || 'SKILL.md', file_count: skill.file_count || 0, folders: skill.folders || [] } : {}),
        content: skill.content
      };
    }

    if (act === 'toggle_skill') {
      if (!call.filename) return { error: 'Missing "filename" parameter.' };
      if (!ctx.toggleSkill) return { error: 'Skill toggle handler unavailable.' };
      return await ctx.toggleSkill(call.filename, !!call.active);
    }

    if (act === 'create_folder_skill') {
      if (!call.name || !String(call.name).trim()) {
        return { error: 'Missing "name" parameter for create_folder_skill.' };
      }
      const created = await skillsStore.createFolderSkill(String(call.name).trim(), call.content || '');
      let activated = false;
      if (call.activate !== false && ctx.toggleSkill) {
        const tRes = await ctx.toggleSkill(created.filename, true);
        activated = !!tRes?.active;
      }
      return {
        success: true,
        skill: created.filename,
        entry_file: created.entry_file || 'SKILL.md',
        activated,
        note: 'Folder skill created. You can now add nested reference files using {"tool":"knowledge","action":"write","skill":"' + created.filename + '","path":"...","content":"..."}.'
      };
    }

    if (act === 'generate_name') {
      const key = settingsStore.get().apininjas_key;
      if (!key) return { error: 'API Ninjas key is not set. The user must configure it in Settings.' };
      const gender = call.gender || 'neutral';
      ctx.onStatus?.('Fetching name...');
      const url = `https://api.api-ninjas.com/v1/babynames?gender=${encodeURIComponent(gender)}&popular_only=${call.popular_only !== false}`;
      const res = await fetch(url, { method: 'GET', headers: { 'X-Api-Key': key } });
      if (!res.ok) return { error: `API request failed with status: ${res.status}` };
      const data = await res.json();
      if (!Array.isArray(data) || data.length === 0) return { error: 'API returned an empty list of names.' };
      let randomName = data[Math.floor(Math.random() * data.length)];
      if (randomName && typeof randomName === 'object' && randomName.name) randomName = randomName.name;
      return { success: true, generated_name: randomName, gender };
    }

    return { error: `Unknown action "${act}" for tool "app". Valid actions: get_settings, set_setting, list_skills, read_skill, toggle_skill.` };
  },

  getContinuationHint(call) {
    if (call.action === 'list_skills') {
      return '\n\nCRITICAL REMINDER: You just retrieved the list of available skills. If you find a suitable skill, ask the user if they want to activate it. A skill is NOT active until you call {"tool":"app","action":"toggle_skill","filename":"...","active":true}.';
    }
    if (call.action === 'read_skill') {
      return `\n\nCRITICAL REMINDER: You just read the skill "${call.filename}". If the user wants to apply these rules in the session, ask if they want to activate it via {"tool":"app","action":"toggle_skill","filename":"${call.filename}","active":true}.`;
    }
    return '';
  },

  formatWorking(call) {
    if (call.action === 'get_settings') return 'Settings · Inspecting...';
    if (call.action === 'set_setting') return `Setting · Updating ${call.key || ''}...`;
    if (call.action === 'list_skills') return 'Skills · Loading...';
    if (call.action === 'read_skill') return `Skill · Reading ${call.filename || ''}...`;
    if (call.action === 'toggle_skill') return `Skill · Updating ${call.filename || ''}...`;
    if (call.action === 'create_folder_skill') return `Skill · Creating folder "${call.name || ''}"...`;
    if (call.action === 'generate_name') return 'NameGen · Generating...';
    return 'App · Working...';
  },

  formatBadge(call, result) {
    if (call.action === 'get_settings') {
      return buildDoneBadgeHtml(call.query ? `Settings · Checked "${call.query}" (${result?.count || 0})` : `Settings · Loaded ${result?.count || 0} settings`);
    }
    if (call.action === 'set_setting') {
      const meta = SETTING_META[result?.key];
      const label = meta ? meta.label : (result?.key || call.key);
      const val = typeof result?.new_value === 'boolean' ? (result.new_value ? 'ON' : 'OFF') : String(result?.new_value);
      return buildDoneBadgeHtml(`Setting · ${label} → ${val}`);
    }
    if (call.action === 'list_skills') return buildDoneBadgeHtml(`Skills · Loaded ${result?.count || 0} skills`);
    if (call.action === 'read_skill') return buildDoneBadgeHtml(`Skill · Read ${call.filename}`);
    if (call.action === 'toggle_skill') {
      return buildDoneBadgeHtml(result?.active ? `Skill · Activated ${result?.filename}` : `Skill · Deactivated ${result?.filename}`);
    }
    if (call.action === 'create_folder_skill') {
      return buildDoneBadgeHtml(`Skill · Created folder "${result?.skill || call.name}"${result?.activated ? ' (Active)' : ''}`);
    }
    if (call.action === 'generate_name') return buildDoneBadgeHtml(`NameGen · Generated "${result?.generated_name || ''}"`);
    return buildDoneBadgeHtml(`App · ${call.action}`);
  }
};

// ─── 2. IMAGE (ComfyUI Generate, ImageRed Sub-Agent, ViewImage) ─────
export const imageTool = {
  name: 'image',
  label: 'Image',
  description: 'Generate images with ComfyUI, edit/composite images with the ImageRed sub-agent, or visually inspect an existing chat image.',
  isEnabled: (ctx) => {
    if (ctx.isCharacterCreationMode) return false;
    const s = ctx.settings || {};
    return !!(s.comfyui_enabled_genai || s.genai_viewimage_enabled);
  },
  actions: {
    generate: {
      summary: 'Generate an illustration/image via ComfyUI. Use detailed English prompt (no generic cliché buzzwords).',
      preamble: 'required_short',
      fasterAction: true,
      isEnabled: (ctx) => !!ctx.settings?.comfyui_enabled_genai,
      params: {
        prompt: { type: 'string', required: true, description: 'Detailed English prompt describing subjects, style, lighting, composition.' },
        loading_message: { type: 'string', required: true, description: 'Short contextual loading status in user language.' },
        width: { type: 'number', description: 'Optional when Auto Scale is on (only 1024/896/832/768/640 paired with valid height).' },
        height: { type: 'number', description: 'Optional when Auto Scale is on (only 1024/1152/1216/1344/1536 paired with valid width).' }
      },
      example: (ctx) => ({
        tool: 'image',
        action: 'generate',
        prompt: 'fantasy lake at twilight, glowing lanterns on wooden pier, painterly atmosphere',
        loading_message: 'Painting twilight lake...',
        ...(ctx.settings?.comfyui_auto_scale ? { width: 832, height: 1216 } : {})
      })
    },
    edit: {
      summary: 'Delegate complex image editing (adding text, removing background, compositing layers, filters) to the ImageRed Vision Agent.',
      preamble: 'required_short',
      isEnabled: (ctx) => !!(ctx.settings?.comfyui_enabled_genai && ctx.settings?.genai_imagered_enabled !== false),
      params: {
        task: { type: 'string', required: true, description: 'Detailed editing instruction. MUST include exact image ID (e.g. img_001) when editing an existing photo.' }
      },
      example: { tool: 'image', action: 'edit', task: 'Take img_001, remove background, place on sunny beach and add text "Summer"' }
    },
    view: {
      summary: 'Visually inspect and analyze an existing generated or uploaded image in the chat by its ID.',
      preamble: 'required_short',
      isEnabled: (ctx) => !!ctx.settings?.genai_viewimage_enabled,
      params: {
        image_id: { type: 'string', required: true, description: 'Image ID (e.g. "img_001").' }
      },
      example: { tool: 'image', action: 'view', image_id: 'img_001' }
    }
  },
  extraPromptRules: (ctx) => {
    const s = ctx.settings || {};
    if (s.comfyui_enabled_genai && s.comfyui_auto_scale) {
      return '  * Auto Scale allowed width x height pairs ONLY: 1024x1024 [1:1], 896x1152 [3:4], 832x1216 [5:8], 768x1344 [9:16], 640x1536 [9:21].';
    }
    return '';
  },

  async execute(call, ctx = {}) {
    if (call.action === 'generate') {
      let session = chatStore.getCurrentSession();
      if (!session && ctx.ensureActiveGenaiSession) {
        session = ctx.ensureActiveGenaiSession();
      }

      ctx.setGeneratingState?.(true);
      const abortCtrl = new AbortController();
      appState.abortController = abortCtrl;

      let prompt = call.prompt || buildAutoPromptFromContext({
        characterName: appState.currentCharacter?.name || '',
        characterDescription: appState.currentCharacter?.description || appState.currentCharacter?.personality || '',
        sceneSummary: (session?.messages || []).slice(-5).map(m => `${m.role}: ${m.original_text || m.content}`).join('\n')
      });

      if (appState.currentCharacter?.image_tags?.trim()) {
        const tags = appState.currentCharacter.image_tags.trim();
        if (!prompt.toLowerCase().includes(tags.toLowerCase())) {
          prompt = `${tags}, ${prompt}`;
        }
      }

      try {
        const settings = settingsStore.get();
        let overrideSettings = null;
        if (settings.comfyui_auto_scale) {
          overrideSettings = {};
          if (call.width) overrideSettings.comfyui_width = parseInt(call.width, 10);
          if (call.height) overrideSettings.comfyui_height = parseInt(call.height, 10);
          overrideSettings = Object.keys(overrideSettings).length > 0 ? { ...settings, ...overrideSettings } : null;
        }
        const blobUrl = await generateImageComfyUI(prompt, overrideSettings, abortCtrl.signal, ctx.onStatus, ctx.onPreview);
        if (ctx.onComplete) await ctx.onComplete(blobUrl);

        let entryId = '';
        try {
          const { fetchAsBase64 } = await import('../image-tools.js');
          const dataUrl = await fetchAsBase64(blobUrl);
          const w = overrideSettings?.comfyui_width || settings.comfyui_width || 832;
          const h = overrideSettings?.comfyui_height || settings.comfyui_height || 1216;
          const entry = imageSessionStore.add(dataUrl, 'chat_generated', prompt, w, h);
          entryId = entry.id;
        } catch (err) {
          console.warn('Failed to add image to session store:', err);
        }

        ctx.setGeneratingState?.(false);
        appState.abortController = null;
        return { success: true, image_url: blobUrl, prompt, image_id: entryId };
      } catch (err) {
        ctx.setGeneratingState?.(false);
        appState.abortController = null;
        return { error: err.message };
      }
    }

    if (call.action === 'view') {
      const viewImageId = call.image_id;
      if (!viewImageId) return { error: 'Missing "image_id" (e.g. "img_001").' };
      const cached = imageSessionStore.get ? imageSessionStore.get(viewImageId) : null;
      const foundBase64 = cached ? (cached.dataUrl || cached.base64) : null;
      if (foundBase64) {
        return { _type: 'vision_image', image_id: viewImageId, base64: foundBase64, success: true };
      }
      return { error: `Image "${viewImageId}" not found in session history.` };
    }

    return { error: `Action "${call.action}" is handled by the image editor pipeline or unknown.` };
  },

  formatWorking(call) {
    if (call.action === 'generate') return call.loading_message || 'Image · Generating...';
    if (call.action === 'edit') return 'Image Editor · Working...';
    if (call.action === 'view') return `Vision · Inspecting ${call.image_id || 'image'}...`;
    return 'Image · Working...';
  },

  formatBadge(call, result) {
    if (call.action === 'generate') {
      if (result?.success && result.image_url) {
        return renderMarkdown(`![${result.prompt || 'Generated image'}](${result.image_url})`);
      }
      return buildDoneBadgeHtml('Image · Generated');
    }
    if (call.action === 'view') {
      return buildDoneBadgeHtml(`Vision · Analyzed ${call.image_id || 'image'}`);
    }
    if (call.action === 'edit') {
      const isVision = call._legacy_name === 'analyze_image';
      let content = buildDoneBadgeHtml(isVision ? 'Vision · Analysis completed' : 'Image Editor · Session completed');
      if (result?.messages?.length > 0) {
        const logRows = result.messages.map(m => `<div style="margin-bottom:4px;">- ${escapeHtml(m)}</div>`).join('');
        content += buildDetailsHtml('Show execution log', logRows);
      }
      if (result?.base64) {
        const src = result.base64.startsWith('data:') ? result.base64 : `data:image/jpeg;base64,${result.base64}`;
        content += `<div class="generated-image-container" style="margin-top:10px;animation:fadeIn 0.4s ease">
          <img src="${src}" style="max-width:360px;width:100%;height:auto;border-radius:var(--radius-md);box-shadow:var(--shadow-md);display:block;border:1px solid var(--border-light);cursor:pointer;" onclick="if(window.openLightbox){window.openLightbox(this.src)}else{window.open(this.src,'_blank')}">
        </div>`;
      }
      return `<div style="display:flex;flex-direction:column;align-items:flex-start;width:100%;">${content}</div>`;
    }
    return buildDoneBadgeHtml(`Image · ${call.action}`);
  }
};

// ─── 3. WEB (Web Search & Fetch — dynamic when skill active) ────────
export const webTool = {
  name: 'web',
  label: 'Web',
  description: 'Search the live internet for up-to-date information or fetch and read a specific webpage.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && (ctx.activeSkills || []).includes('Internet Browser.json'),
  actions: {
    search: {
      summary: 'Search the web for current events, facts, news, weather, or documentation.',
      preamble: 'required_short',
      permission: 'ask',
      params: {
        query: { type: 'string', required: true, description: 'Clear search query.' }
      },
      example: { tool: 'web', action: 'search', query: 'latest Vite release notes' }
    },
    fetch: {
      summary: 'Fetch and read text content of a specific URL.',
      preamble: 'required_short',
      permission: 'ask',
      params: {
        url: { type: 'string', required: true, description: 'Full https:// URL.' }
      },
      example: { tool: 'web', action: 'fetch', url: 'https://example.com/article' }
    }
  },

  async execute(call, ctx = {}) {
    const invokeTauri = ctx.invokeTauri;
    if (!invokeTauri) return { error: 'Tauri backend unavailable for web tools.' };

    if (call.action === 'search') {
      const { query } = call;
      if (!query) return { error: 'Search "query" is empty.' };
      let results = '';
      let isError = false;
      let errorDetail = '';

      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) await new Promise(r => setTimeout(r, 1000));
        try {
          results = await invokeTauri('web_search', { query });
          if (!results || results.trim() === 'No results found.') {
            isError = true;
            errorDetail = results || 'No results found.';
          } else {
            isError = false;
            break;
          }
        } catch (err) {
          isError = true;
          errorDetail = err.message || String(err);
        }
      }

      if (!isError) return { success: true, query, results };
      const displayError = `Web search failed: ${errorDetail}`;
      ctx.showToast?.(displayError, 'error');
      return { error: displayError };
    }

    if (call.action === 'fetch') {
      const { url } = call;
      if (!url) return { error: 'URL is empty.' };
      const content = await invokeTauri('web_fetch', { url });
      return { success: true, url, content };
    }

    return { error: `Unknown action "${call.action}" for tool "web". Valid actions: search, fetch.` };
  },

  formatWorking(call) {
    return call.action === 'fetch' ? 'Web Fetch · Reading...' : 'Web Search · Searching...';
  },

  formatBadge(call) {
    if (call.action === 'fetch') return buildDoneBadgeHtml(`Web Fetch · completed for "${call.url || ''}"`);
    return buildDoneBadgeHtml(`Web Search · completed for "${call.query || ''}"`);
  }
};

// ─── 4. GELBOORU (Dynamic when `gelbooru` active) ───────────────────
export const gelbooruTool = {
  name: 'gelbooru',
  label: 'Gelbooru',
  description: 'Search and browse Gelbooru posts, images, tags, and comments. Never fake results or expose API keys/raw external URLs.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && (ctx.activeSkills || []).includes('gelbooru'),
  actions: {
    search: {
      summary: 'Search posts by space-separated booru tags (translate user queries to English booru tags like "cat_ears").',
      preamble: 'required_short',
      params: {
        tags: { type: 'string', description: 'Space-separated tags (e.g. "1girl solo cat_ears").' },
        page: { type: 'number', description: '0-based page index (default 0).' },
        limit: { type: 'number', description: 'Max results (default 20).' }
      },
      example: { tool: 'gelbooru', action: 'search', tags: 'highres solo cat_ears' }
    },
    post: {
      summary: 'Get a single post details by ID.',
      preamble: 'required_short',
      params: { post_id: { type: 'string', required: true } },
      example: { tool: 'gelbooru', action: 'post', post_id: '123456' }
    },
    image: {
      summary: 'Fetch and display a post image directly in chat. Always emit this when showing an image.',
      preamble: 'required_short',
      params: { post_id: { type: 'string', required: true } },
      example: { tool: 'gelbooru', action: 'image', post_id: '123456' }
    },
    tags: {
      summary: 'Search tags matching a query pattern (supports % wildcard).',
      preamble: 'required_short',
      params: {
        query: { type: 'string', required: true },
        limit: { type: 'number', description: 'Default 10.' }
      },
      example: { tool: 'gelbooru', action: 'tags', query: 'maid' }
    },
    comments: {
      summary: 'Fetch comments on a post.',
      preamble: 'required_short',
      params: { post_id: { type: 'string', required: true } },
      example: { tool: 'gelbooru', action: 'comments', post_id: '123456' }
    },
    random: {
      summary: 'Fetch a random post matching optional tags.',
      preamble: 'required_short',
      params: { tags: { type: 'string' } },
      example: { tool: 'gelbooru', action: 'random', tags: 'cat_ears' }
    }
  },

  async execute(call) {
    const cleanPost = (p) => p ? {
      id: p.id, tags: p.tags, rating: p.rating, score: p.score, owner: p.owner, width: p.width, height: p.height
    } : null;

    if (call.action === 'search') {
      const res = await gelbooruApi.searchPosts(call.tags, call.page, call.limit);
      if (res && Array.isArray(res.posts)) res.posts = res.posts.map(cleanPost);
      return res;
    }
    if (call.action === 'post') return cleanPost(await gelbooruApi.getPost(call.post_id));
    if (call.action === 'tags') return await gelbooruApi.searchTags(call.query, call.limit);
    if (call.action === 'comments') return await gelbooruApi.getComments(call.post_id);
    if (call.action === 'random') return cleanPost(await gelbooruApi.getRandomPost(call.tags));
    if (call.action === 'image') {
      const base64DataUrl = await gelbooruApi.getPostImageBase64(call.post_id);
      return { _type: 'image', base64: base64DataUrl?.replace(/^data:image\/\w+;base64,/, ''), label: `Gelbooru — Post #${call.post_id}` };
    }
    return { error: `Unknown gelbooru action "${call.action}". Valid: search, post, image, tags, comments, random.` };
  },

  formatBadge(call, result) {
    if (call.action === 'image') {
      return renderFetchedImageBadge(result, 'Post image loaded');
    }
    if (call.action === 'search') return buildDoneBadgeHtml(`Gelbooru · Searched "${call.tags || ''}"`);
    if (call.action === 'post') return buildDoneBadgeHtml(`Gelbooru · Loaded post #${call.post_id}`);
    if (call.action === 'tags') return buildDoneBadgeHtml(`Gelbooru · Searched tags "${call.query || ''}"`);
    if (call.action === 'comments') return buildDoneBadgeHtml(`Gelbooru · Loaded comments for #${call.post_id}`);
    if (call.action === 'random') return buildDoneBadgeHtml('Gelbooru · Loaded random post');
    return buildDoneBadgeHtml(`Gelbooru · ${call.action}`);
  }
};

// ─── 5. NHENTAI (Dynamic when `nhentai` active) ─────────────────────
export const nhentaiTool = {
  name: 'nhentai',
  label: 'nhentai',
  description: 'Search and browse nhentai galleries, covers, pages, tags, popular/random/related works. Never write raw markdown image URLs — use `cover` or `page` actions.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && (ctx.activeSkills || []).includes('nhentai'),
  actions: {
    search: {
      summary: 'Search galleries by query or tag.',
      preamble: 'required_short',
      params: { query: { type: 'string', required: true }, page: { type: 'number' }, per_page: { type: 'number' } },
      example: { tool: 'nhentai', action: 'search', query: 'parody' }
    },
    gallery: {
      summary: 'Get full gallery details by ID.',
      preamble: 'required_short',
      params: { gallery_id: { type: 'string', required: true }, include: { type: 'array', items: { type: 'string' } } },
      example: { tool: 'nhentai', action: 'gallery', gallery_id: '12345' }
    },
    cover: {
      summary: 'Fetch and display a gallery cover image in chat.',
      preamble: 'required_short',
      params: { gallery_id: { type: 'string', required: true } },
      example: { tool: 'nhentai', action: 'cover', gallery_id: '12345' }
    },
    page: {
      summary: 'Fetch and display a specific gallery page image (1-based) in chat.',
      preamble: 'required_short',
      params: { gallery_id: { type: 'string', required: true }, page_num: { type: 'number', required: true } },
      example: { tool: 'nhentai', action: 'page', gallery_id: '12345', page_num: 1 }
    },
    search_tags: {
      summary: 'Search tags by name prefix.',
      preamble: 'required_short',
      params: { query: { type: 'string', required: true }, type: { type: 'string' }, limit: { type: 'number' } },
      example: { tool: 'nhentai', action: 'search_tags', query: 'gothic' }
    },
    tags_by_ids: {
      summary: 'Lookup multiple tags by IDs.',
      preamble: 'required_short',
      params: { ids: { type: 'array', items: { type: 'number' }, required: true } },
      example: { tool: 'nhentai', action: 'tags_by_ids', ids: [1, 2] }
    },
    tags_by_type: {
      summary: 'List tags of a given type (tag, artist, character, parody, etc.).',
      preamble: 'required_short',
      params: { tag_type: { type: 'string', required: true }, sort: { type: 'string' }, page: { type: 'number' } },
      example: { tool: 'nhentai', action: 'tags_by_type', tag_type: 'artist', sort: 'popular' }
    },
    tag_by_slug: {
      summary: 'Lookup a tag by type and slug.',
      preamble: 'required_short',
      params: { tag_type: { type: 'string', required: true }, slug: { type: 'string', required: true } },
      example: { tool: 'nhentai', action: 'tag_by_slug', tag_type: 'tag', slug: 'swimsuit' }
    },
    popular: { summary: 'Get today’s popular galleries.', preamble: 'required_short', params: {}, example: { tool: 'nhentai', action: 'popular' } },
    random: { summary: 'Get a random gallery.', preamble: 'required_short', params: {}, example: { tool: 'nhentai', action: 'random' } },
    related: { summary: 'Get related galleries for an ID.', preamble: 'required_short', params: { gallery_id: { type: 'string', required: true } }, example: { tool: 'nhentai', action: 'related', gallery_id: '12345' } },
    download: { summary: 'Get archival download link for a gallery.', preamble: 'required_short', params: { gallery_id: { type: 'string', required: true } }, example: { tool: 'nhentai', action: 'download', gallery_id: '12345' } }
  },

  async execute(call) {
    const a = call.action;
    if (a === 'search') return await nhentaiApi.searchGalleries(call.query, call.page);
    if (a === 'gallery') return await nhentaiApi.getGallery(call.gallery_id);
    if (a === 'search_tags') return await nhentaiApi.searchTags(call.query);
    if (a === 'tags_by_ids') return await nhentaiApi.getTagsByIds(call.ids);
    if (a === 'tags_by_type') return await nhentaiApi.getTagsByType(call.tag_type, call.page);
    if (a === 'tag_by_slug') return await nhentaiApi.getTagBySlug(call.slug);
    if (a === 'popular') return await nhentaiApi.getPopularGalleries();
    if (a === 'random') return await nhentaiApi.getRandomGallery();
    if (a === 'related') return await nhentaiApi.getRelatedGalleries(call.gallery_id);
    if (a === 'download') return await nhentaiApi.getDownloadLink(call.gallery_id);
    if (a === 'debug_gallery') {
      const gallery = await nhentaiApi.getGallery(call.gallery_id);
      return {
        top_level_keys: Object.keys(gallery || {}),
        media_id: gallery?.media_id,
        id: gallery?.id,
        raw_snippet: JSON.stringify(gallery).slice(0, 800)
      };
    }
    if (a === 'cover') {
      const base64DataUrl = await nhentaiApi.getCoverImageBase64(call.gallery_id);
      return { _type: 'image', base64: base64DataUrl?.replace(/^data:image\/\w+;base64,/, ''), label: `Cover — Gallery #${call.gallery_id}` };
    }
    if (a === 'page') {
      const base64DataUrl = await nhentaiApi.getPageImageBase64(call.gallery_id, call.page_num || 1);
      return { _type: 'image', base64: base64DataUrl?.replace(/^data:image\/\w+;base64,/, ''), label: `Gallery #${call.gallery_id} — Page ${call.page_num || 1}` };
    }
    return { error: `Unknown nhentai action "${a}".` };
  },

  formatBadge(call, result) {
    if (call.action === 'cover' || call.action === 'page') {
      return renderFetchedImageBadge(result, 'Gallery image loaded');
    }
    if (call.action === 'search') return buildDoneBadgeHtml(`nhentai · Searched "${call.query || ''}"`);
    if (call.action === 'gallery') return buildDoneBadgeHtml(`nhentai · Loaded gallery #${call.gallery_id}`);
    if (call.action === 'search_tags') return buildDoneBadgeHtml(`nhentai · Searched tags "${call.query || ''}"`);
    if (call.action === 'tags_by_ids') return buildDoneBadgeHtml(`nhentai · Looked up ${call.ids?.length || 0} tags`);
    if (call.action === 'tags_by_type') return buildDoneBadgeHtml(`nhentai · Loaded "${call.tag_type}" tags`);
    if (call.action === 'tag_by_slug') return buildDoneBadgeHtml(`nhentai · Loaded tag "${call.slug}"`);
    if (call.action === 'popular') return buildDoneBadgeHtml('nhentai · Loaded popular galleries');
    if (call.action === 'random') return buildDoneBadgeHtml('nhentai · Loaded random gallery');
    if (call.action === 'related') return buildDoneBadgeHtml(`nhentai · Related galleries for #${call.gallery_id}`);
    if (call.action === 'download') return buildDoneBadgeHtml(`nhentai · Download link for #${call.gallery_id}`);
    return buildDoneBadgeHtml(`nhentai · ${call.action}`);
  }
};

function renderFetchedImageBadge(result, defaultLabel) {
  const label = result?._type === 'image' ? (result.label || defaultLabel) : (result?.error ? `Error · ${result.error}` : 'Image · Unavailable');
  const badge = buildDoneBadgeHtml(label);
  if (result?._type === 'image' && result.base64) {
    const src = result.base64.startsWith('data:') ? result.base64 : `data:image/jpeg;base64,${result.base64}`;
    const imgHtml = `<div class="generated-image-container" style="margin-top:10px;animation:fadeIn 0.4s ease">
      <img src="${src}" alt="${escapeHtml(result.label || 'Fetched image')}" style="max-width:360px;width:100%;height:auto;border-radius:var(--radius-md);box-shadow:var(--shadow-md);display:block;border:1px solid var(--border-light);cursor:pointer;" onclick="if(window.openLightbox){window.openLightbox(this.src)}else{window.open(this.src,'_blank')}">
    </div>`;
    return `<div style="display:flex;flex-direction:column;align-items:flex-start;width:100%;">${badge}${imgHtml}</div>`;
  }
  return badge;
}

// ─── 6. CHARACTER CREATOR (ONLY in Character Creation Mode!) ─────────
const CREATOR_TABS = ['Name', 'Description', 'Personality', 'Scenario', 'System Prompt', 'First Message', 'Alternate Greetings'];

export const creatorTool = {
  name: 'creator',
  label: 'Creator',
  description: 'Record facts, assemble final text, and switch tabs in the Character Creator workbench.',
  isEnabled: (ctx) => !!ctx.isCharacterCreationMode,
  actions: {
    add_fact: {
      summary: 'Add a detail-rich fact to a character creation tab.',
      preamble: 'monolithic',
      fasterAction: true,
      params: {
        tab: { type: 'string', enum: CREATOR_TABS, required: true },
        fact: { type: 'string', required: true }
      },
      example: { tool: 'creator', action: 'add_fact', tab: 'Description', fact: 'Tall figure with silver eyes and weathered cloak' }
    },
    remove_fact: {
      summary: 'Remove a fact by its 1-based index from a tab.',
      preamble: 'monolithic',
      fasterAction: true,
      params: {
        tab: { type: 'string', enum: CREATOR_TABS, required: true },
        index: { type: 'number', required: true }
      },
      example: { tool: 'creator', action: 'remove_fact', tab: 'Description', index: 1 }
    },
    set_text: {
      summary: 'Save the assembled final text for a tab.',
      preamble: 'monolithic',
      fasterAction: true,
      params: {
        tab: { type: 'string', enum: CREATOR_TABS, required: true },
        text: { type: 'string', required: true }
      },
      example: { tool: 'creator', action: 'set_text', tab: 'Description', text: 'A tall wanderer with piercing silver eyes...' }
    },
    show_tab: {
      summary: 'Switch the UI focus to a specific character creation tab.',
      preamble: 'monolithic',
      params: {
        tab: { type: 'string', enum: CREATOR_TABS, required: true }
      },
      example: { tool: 'creator', action: 'show_tab', tab: 'Personality' }
    }
  },

  async execute(call, ctx = {}) {
    if (!ctx.creatorHandlers) return { error: 'Character Creator handlers not initialized.' };
    const { addFact, removeFact, setText, showTab } = ctx.creatorHandlers;
    if (call.action === 'add_fact') return addFact(call.tab, call.fact);
    if (call.action === 'remove_fact') return removeFact(call.tab, call.index);
    if (call.action === 'set_text') return setText(call.tab, call.text);
    if (call.action === 'show_tab') return showTab(call.tab);
    return { error: `Unknown creator action "${call.action}". Valid: add_fact, remove_fact, set_text, show_tab.` };
  },

  formatBadge(call, result) {
    if (call.action === 'add_fact') return buildDoneBadgeHtml(`Creator · Added fact to ${call.tab}`);
    if (call.action === 'remove_fact') return buildDoneBadgeHtml(`Creator · Removed fact #${call.index} from ${call.tab}`);
    if (call.action === 'set_text') return buildDoneBadgeHtml(`Creator · Updated ${call.tab} text`);
    if (call.action === 'show_tab') return buildDoneBadgeHtml(`Creator · Opened ${call.tab} tab`);
    return buildDoneBadgeHtml(result?.info || 'Creator · Done');
  }
};

// ─── 7. SKILL EDITOR (Active whenever Skill Studio is open) ─────────
export const skillEditorTool = {
  name: 'skill_editor',
  label: 'Skill Studio',
  description: 'Draft, rewrite, surgically edit, delete lines, or rename the custom skill currently open in Skill Studio.',
  isEnabled: (ctx) => !!ctx.isSkillCreatorMode,
  actions: {
    set_document: {
      summary: 'Write or replace the entire skill document in one atomic call (ideal for drafting a new skill, distilling from chat, or major restructuring).',
      preamble: 'monolithic',
      params: {
        content: { type: 'string', required: true, description: 'Full multi-line skill content (newline-separated text/Markdown, or valid JSON string for format="json").' },
        name: { type: 'string', description: 'Optional skill title (without file extension).' },
        format: { type: 'string', enum: ['txt', 'json'], description: 'Optional file format ("txt" or "json").' }
      },
      example: { tool: 'skill_editor', action: 'set_document', name: 'Pacing & Tone Rules', format: 'txt', content: '# Pacing & Tone Rules\n\n## Core Directives\n- Keep scenes grounded and sensory.\n- Never rush emotional beats.' }
    },
    replace_range: {
      summary: 'Replace a contiguous inclusive range of 1-based lines (`start_line`..`end_line`) with new lines (can expand, shrink, or rewrite a section).',
      preamble: 'monolithic',
      params: {
        start_line: { type: 'number', required: true, description: '1-based first line to replace.' },
        end_line: { type: 'number', required: true, description: '1-based last line to replace (inclusive).' },
        lines: { type: 'array', items: { type: 'string' }, required: true, description: 'Replacement lines.' }
      },
      example: { tool: 'skill_editor', action: 'replace_range', start_line: 4, end_line: 7, lines: ['## Style', '- Use crisp active verbs.', '- Avoid filler metaphors.'] }
    },
    edit_line: {
      summary: 'Replace a single numbered line (1-based) in the skill document.',
      preamble: 'monolithic',
      params: {
        line: { type: 'number', required: true, description: '1-based line number.' },
        text: { type: 'string', required: true, description: 'New content for this line.' }
      },
      example: { tool: 'skill_editor', action: 'edit_line', line: 3, text: '- Always keep descriptions vivid and concise.' }
    },
    add_lines: {
      summary: 'Insert new lines after a 1-based line number (`0` inserts at the very start; `-1` appends to the end).',
      preamble: 'monolithic',
      params: {
        after: { type: 'number', required: true, description: 'Line number to insert after (0 = top, -1 = end).' },
        lines: { type: 'array', items: { type: 'string' }, required: true, description: 'Lines to insert.' }
      },
      example: { tool: 'skill_editor', action: 'add_lines', after: 2, lines: ['- Rule 1', '- Rule 2'] }
    },
    delete_lines: {
      summary: 'Delete a single line or an inclusive range of 1-based lines (`start_line`..`end_line`).',
      preamble: 'monolithic',
      params: {
        start_line: { type: 'number', required: true, description: '1-based first line to remove.' },
        end_line: { type: 'number', description: 'Optional 1-based last line to remove (defaults to start_line).' }
      },
      example: { tool: 'skill_editor', action: 'delete_lines', start_line: 5, end_line: 6 }
    },
    set_name: {
      summary: 'Set or rename the skill document title (and optionally switch format between txt and json).',
      preamble: 'monolithic',
      params: {
        name: { type: 'string', required: true, description: 'New skill name (without extension).' },
        format: { type: 'string', enum: ['txt', 'json'], description: 'Optional format ("txt" or "json").' }
      },
      example: { tool: 'skill_editor', action: 'set_name', name: 'RP Combat Rules' }
    }
  },

  async execute(call, ctx = {}) {
    if (!ctx.isSkillCreatorMode) return { error: 'Skill Studio is not open right now.' };

    if (call.action === 'set_document') {
      const content = typeof call.content === 'string'
        ? call.content
        : (Array.isArray(call.lines) ? call.lines.join('\n') : '');
      if (!content.trim()) return { error: 'Missing non-empty "content" for set_document.' };
      if (!window.aiSetSkillDocument) return { error: 'Skill Studio handler unavailable.' };
      const res = window.aiSetSkillDocument(content, call.name || null, call.format || null);
      ctx.saveHistory?.({ defer: true });
      return { success: true, ...res };
    }

    if (call.action === 'replace_range') {
      const startLine = parseInt(call.start_line ?? call.start ?? call.from, 10);
      const endLine = parseInt(call.end_line ?? call.end ?? call.to ?? startLine, 10);
      const lines = Array.isArray(call.lines)
        ? call.lines
        : (typeof call.text === 'string' ? call.text.split(/\r?\n/) : null);
      if (!Number.isFinite(startLine) || startLine < 1) return { error: 'Invalid "start_line" (must be >= 1).' };
      if (!Array.isArray(lines)) return { error: 'Missing "lines" array for replace_range.' };
      if (!window.aiReplaceSkillRange) return { error: 'Skill Studio handler unavailable.' };
      const res = window.aiReplaceSkillRange(startLine, endLine, lines);
      if (res?.error) return res;
      ctx.saveHistory?.({ defer: true });
      return { success: true, ...res };
    }

    if (call.action === 'edit_line') {
      const lineNum = parseInt(call.line, 10);
      if (!Number.isFinite(lineNum) || lineNum < 1) return { error: 'Invalid "line" number (1-based).' };
      const res = window.aiEditSkillLine ? window.aiEditSkillLine(lineNum, call.text ?? '') : { error: 'Skill Studio handler unavailable.' };
      if (res?.error) return res;
      ctx.saveHistory?.({ defer: true });
      return { success: true, info: `Updated line ${lineNum}.`, ...(res || {}) };
    }

    if (call.action === 'add_lines') {
      const afterRaw = call.after !== undefined ? parseInt(call.after, 10) : -1;
      const lines = Array.isArray(call.lines) ? call.lines : (typeof call.text === 'string' ? call.text.split(/\r?\n/) : []);
      if (lines.length === 0) return { error: 'No lines provided.' };
      const res = window.aiAddSkillLines ? window.aiAddSkillLines(afterRaw, lines) : { error: 'Skill Studio handler unavailable.' };
      if (res?.error) return res;
      ctx.saveHistory?.({ defer: true });
      return { success: true, info: `Added ${lines.length} line(s).`, ...(res || {}) };
    }

    if (call.action === 'delete_lines') {
      const startLine = parseInt(call.start_line ?? call.line ?? call.start, 10);
      const endLine = parseInt(call.end_line ?? call.end ?? startLine, 10);
      if (!Number.isFinite(startLine) || startLine < 1) return { error: 'Invalid "start_line" (must be >= 1).' };
      if (!window.aiDeleteSkillLines) return { error: 'Skill Studio handler unavailable.' };
      const res = window.aiDeleteSkillLines(startLine, endLine);
      if (res?.error) return res;
      ctx.saveHistory?.({ defer: true });
      return { success: true, ...res };
    }

    if (call.action === 'set_name') {
      const skillName = String(call.name || '').trim();
      if (!skillName) return { error: 'Missing "name" parameter.' };
      if (window.aiSetSkillName) window.aiSetSkillName(skillName, call.format || null);
      ctx.saveHistory?.({ defer: true });
      return { success: true, info: `Skill name set to "${skillName}".` };
    }

    return { error: `Unknown skill_editor action "${call.action}". Valid: set_document, replace_range, edit_line, add_lines, delete_lines, set_name.` };
  },

  formatWorking(call) {
    if (call.action === 'set_document') return 'Skill Studio · Drafting skill...';
    if (call.action === 'replace_range') return `Skill Studio · Rewriting lines ${call.start_line || '?'}–${call.end_line || '?'}...`;
    if (call.action === 'edit_line') return `Skill Studio · Editing line ${call.line || '?'}...`;
    if (call.action === 'add_lines') return 'Skill Studio · Inserting lines...';
    if (call.action === 'delete_lines') return `Skill Studio · Removing lines...`;
    if (call.action === 'set_name') return `Skill Studio · Renaming...`;
    return 'Skill Studio · Updating...';
  },

  formatBadge(call, result) {
    if (call.action === 'set_document') {
      const count = result?.total_lines || (typeof call.content === 'string' ? call.content.split(/\r?\n/).length : 0);
      const namePart = call.name ? `"${call.name}" · ` : '';
      return buildDoneBadgeHtml(`Skill Studio · Drafted ${namePart}${count} lines`);
    }
    if (call.action === 'replace_range') {
      return buildDoneBadgeHtml(`Skill Studio · Updated lines ${call.start_line}–${call.end_line}`);
    }
    if (call.action === 'edit_line') return buildDoneBadgeHtml(`Skill Studio · Edited line ${call.line}`);
    if (call.action === 'add_lines') {
      const count = Array.isArray(call.lines) ? call.lines.length : 1;
      const where = call.after === 0 ? 'at top' : (call.after === -1 || call.after === undefined ? 'at end' : `after line ${call.after}`);
      return buildDoneBadgeHtml(`Skill Studio · Added ${count} line${count === 1 ? '' : 's'} ${where}`);
    }
    if (call.action === 'delete_lines') {
      const s = call.start_line ?? call.line;
      const e = call.end_line ?? s;
      return buildDoneBadgeHtml(s === e ? `Skill Studio · Removed line ${s}` : `Skill Studio · Removed lines ${s}–${e}`);
    }
    if (call.action === 'set_name') return buildDoneBadgeHtml(`Skill Studio · Renamed to "${call.name || ''}"`);
    return buildDoneBadgeHtml(result?.info || 'Skill Studio · Updated');
  }
};

// ─── 8. CONTROL (silent stop) ───────────────────────────────────────
export const controlTool = {
  name: 'control',
  label: 'Control',
  description: 'Internal control actions.',
  isEnabled: () => true,
  actions: {
    silent: {
      summary: 'Stop generating with no further output.',
      preamble: 'forbidden',
      params: {},
      example: { tool: 'control', action: 'silent' }
    }
  },
  async execute() {
    return { silent: true };
  },
  formatBadge() {
    return '';
  }
};
