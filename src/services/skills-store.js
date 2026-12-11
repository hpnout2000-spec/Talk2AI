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
    "Interface Controls: Search and update app settings on request via 'app' (get_settings, set_setting, list_skills, read_skill, toggle_skill).",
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

let userSkillsLocal = [];

export const skillsStore = {
  async getSkills() {
    // 1. Try Tauri
    try {
      const result = await invokeTauri('load_skills');
      if (result) {
        let skills = JSON.parse(result);
        skills = skills.map(s => {
          if (s.filename === 'App Settings.json') {
            s.content = getAppSettingsContent();
          }
          return s;
        });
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
        content: DEFAULT_GUIDE_CONTENT
      },
      {
        name: 'nhentai',
        filename: 'nhentai',
        is_default: true,
        content: `nhentai Skill: Tag Search Assistant\nPurpose: Help user search and browse galleries, tags, and related content from the nhentai API v2.\nUsage: Activate this skill for the current chat to enable nhentai-specific tool calls (search_galleries, get_gallery, get_cover, get_page, search_tags, etc.). Do NOT expose API keys in chat text.`
      },
      {
        name: 'Gelbooru',
        filename: 'gelbooru',
        is_default: true,
        content: `Gelbooru Skill: Image Search Assistant\nPurpose: Help user search and browse posts, tags, and related comments from the Gelbooru API.\nUsage: Activate this skill for the current chat to enable Gelbooru-specific tool calls (gelbooru_search_posts, gelbooru_get_post, gelbooru_get_image, gelbooru_search_tags, gelbooru_get_comments, etc.). Do NOT expose API keys in chat text.`
      },
      {
        name: 'GenAI Features',
        filename: 'GenAI Features.json',
        is_default: true,
        content: DEFAULT_FEATURES_CONTENT
      },
      {
        name: 'Web Search',
        filename: 'Internet Browser.json',
        is_default: true,
        content: DEFAULT_INTERNET_CONTENT
      },
      {
        name: 'App Settings',
        filename: 'App Settings.json',
        is_default: true,
        content: getAppSettingsContent()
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

    return [...defaults, ...userSkillsLocal];
  },

  async getSkill(filename) {
    const list = await this.getSkills();
    return list.find(s => s.filename === filename) || null;
  },

  async saveSkill(filename, content) {
    const name = filename.replace(/\.(txt|json)$/i, '');
    
    // Check if default
    if (filename === 'VibeChatting Guide.txt' || filename === 'GenAI Features.json' || filename === 'Internet Browser.json' || filename === 'App Settings.json') {
      throw new Error('Cannot overwrite default skills');
    }

    // 1. Always update local cache & localStorage
    try {
      const list = await this.getSkills();
      const userList = list.filter(s => !s.is_default);
      
      const existingIdx = userList.findIndex(s => s.filename === filename);
      const newSkill = {
        name,
        filename,
        is_default: false,
        content
      };

      if (existingIdx >= 0) {
        userList[existingIdx] = newSkill;
      } else {
        userList.push(newSkill);
      }

      userSkillsLocal = userList;
      localStorage.setItem('vibechat_user_skills', JSON.stringify(userSkillsLocal));
    } catch (e) {
      console.error('LocalStorage save skill failed:', e);
    }

    // 2. Try Tauri
    try {
      await invokeTauri('save_skill', { filename, content });
    } catch (e) {
      console.warn('Tauri save skill failed:', e);
    }
  },

  async deleteSkill(filename) {
    if (filename === 'VibeChatting Guide.txt' || filename === 'GenAI Features.json' || filename === 'Internet Browser.json' || filename === 'App Settings.json') {
      throw new Error('Cannot delete default skills');
    }

    // 1. Always update local cache & localStorage
    try {
      const list = await this.getSkills();
      userSkillsLocal = list.filter(s => !s.is_default && s.filename !== filename);
      localStorage.setItem('vibechat_user_skills', JSON.stringify(userSkillsLocal));
    } catch (e) {
      console.error('LocalStorage delete skill failed:', e);
    }

    // 2. Try Tauri
    try {
      await invokeTauri('delete_skill', { filename });
    } catch (e) {
      console.warn('Tauri delete skill failed:', e);
    }
  }
};
