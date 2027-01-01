/* ════════════════════════════════════════════════════════════════════
   Shared Domain Tool: `knowledge` (Agentic Folder-Skill RAG)
   Used by BOTH GenAI and Character Chat:
   - Search by filename, YAML frontmatter (name/aliases/tags), headings & text
   - Browse folder structure (`list`)
   - Read full files, specific Markdown `## sections`, or line ranges
   - Create/overwrite/append files (`write`), surgically patch (`edit`), remove (`delete`)
   ════════════════════════════════════════════════════════════════════ */

import { skillsStore } from '../skills-store.js';
import { escapeHtml } from '../../utils/helpers.js';
import { buildDoneBadgeHtml, buildDetailsHtml, normalizeToolCall } from './registry.js';

function getActiveFolderSkillsFromCtx(ctx = {}) {
  if (Array.isArray(ctx.activeFolderSkills)) {
    return ctx.activeFolderSkills.filter(Boolean);
  }
  const activeIds = Array.isArray(ctx.activeSkills) ? ctx.activeSkills : [];
  if (activeIds.length === 0) return [];
  const cached = skillsStore.getSkillsCached() || [];
  return cached.filter(s => s.is_folder && activeIds.includes(s.filename));
}

async function resolveFolderSkills(ctx = {}) {
  let list = getActiveFolderSkillsFromCtx(ctx);
  if (list.length > 0) return list;

  const activeIds = Array.isArray(ctx.activeSkills) ? ctx.activeSkills : [];
  const all = await skillsStore.getSkills();
  if (activeIds.length > 0) {
    return all.filter(s => s.is_folder && activeIds.includes(s.filename));
  }
  return [];
}

async function resolveSingleTargetSkill(requestedSkill, ctx = {}) {
  const activeFolders = await resolveFolderSkills(ctx);
  const req = String(requestedSkill || '').trim();

  if (req) {
    const exactActive = activeFolders.find(s => s.filename === req || s.name === req);
    if (exactActive) return { skill: exactActive.filename };
    const lowerReq = req.toLowerCase();
    const ciActive = activeFolders.find(
      s => s.filename.toLowerCase() === lowerReq || s.name.toLowerCase() === lowerReq
    );
    if (ciActive) return { skill: ciActive.filename };

    // Also check all folder skills in case user explicitly asked by exact name
    const all = await skillsStore.getSkills();
    const anyMatch = all.find(
      s => s.is_folder && (s.filename.toLowerCase() === lowerReq || s.name.toLowerCase() === lowerReq)
    );
    if (anyMatch) return { skill: anyMatch.filename };

    const activeNames = activeFolders.map(s => s.filename);
    return {
      error: `Folder skill "${req}" not found. Active folder skills: [${activeNames.join(', ')}].`
    };
  }

  if (activeFolders.length === 1) {
    return { skill: activeFolders[0].filename };
  }
  if (activeFolders.length === 0) {
    return {
      error: 'No active folder skills in this session. Activate a folder skill first or specify `skill`.'
    };
  }
  return {
    error: `Multiple folder skills are active (${activeFolders.map(s => `"${s.filename}"`).join(', ')}). Specify the "skill" parameter.`
  };
}

function ensureTextExtension(pathStr) {
  const clean = String(pathStr || '').trim().replace(/\\/g, '/');
  if (!clean) return clean;
  const lastSlash = clean.lastIndexOf('/');
  const base = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
  if (!base.includes('.')) {
    return `${clean}.md`;
  }
  return clean;
}

export const knowledgeTool = {
  name: 'knowledge',
  label: 'Knowledge',
  description:
    'Agentic RAG over active Folder Skills (Knowledge Packs): list files, search by names/aliases/tags/headings/text, read files or specific Markdown sections, and create, edit, or delete reference files inside skill folders.',
  isEnabled: (ctx = {}) => {
    if (ctx.isCharacterCreationMode) return false;
    if (ctx.forceKnowledgeTool) return true;
    return getActiveFolderSkillsFromCtx(ctx).length > 0;
  },

  actions: {
    search: {
      summary:
        'Search inside active folder skill(s) by filename, YAML frontmatter aliases/tags, Markdown headings, and content. Pass `queries` array with localized + English aliases for best recall (e.g. ["Хосино", "Hoshino"]).',
      preamble: 'required_short',
      params: {
        query: { type: 'string', description: 'Single search term or phrase.' },
        queries: {
          type: 'array',
          items: { type: 'string' },
          description: 'Multiple search terms/aliases (e.g. ["Хосино", "Hoshino", "Abydos"]). Preferred for bilingual lore.'
        },
        skill: { type: 'string', description: 'Optional folder skill name. Omit to search across all active folder skills.' },
        path: { type: 'string', description: 'Optional subfolder to narrow search (e.g. "students").' },
        max_results: { type: 'number', description: 'Max matched files to return (default 8, max 20).' }
      },
      example: { tool: 'knowledge', action: 'search', queries: ['Hoshino', 'Хосино'], max_results: 6 }
    },
    list: {
      summary: 'List subfolders and files (with titles, aliases, and line counts) inside an active folder skill.',
      preamble: 'required_short',
      params: {
        skill: { type: 'string', description: 'Folder skill name (optional if only one folder skill is active).' },
        path: { type: 'string', description: 'Optional subfolder path (e.g. "students/abydos").' }
      },
      example: { tool: 'knowledge', action: 'list', path: 'students' }
    },
    read: {
      summary: 'Read a reference file inside a folder skill (full file, specific Markdown `section`, or 1-based line range).',
      preamble: 'required_short',
      params: {
        path: { type: 'string', required: true, description: 'Relative file path inside the skill folder (e.g. "students/hoshino.md").' },
        skill: { type: 'string', description: 'Folder skill name (optional if only one folder skill is active).' },
        section: { type: 'string', description: 'Optional Markdown heading title to read only that section.' },
        start_line: { type: 'number', description: 'Optional 1-based start line.' },
        end_line: { type: 'number', description: 'Optional 1-based end line (inclusive).' }
      },
      example: { tool: 'knowledge', action: 'read', path: 'students/hoshino.md' }
    },
    write: {
      summary: 'Create a new file or overwrite/append an existing file inside a folder skill (automatically creates subfolders). Defaults to `.md` if no extension is given.',
      preamble: 'required_short',
      params: {
        path: { type: 'string', required: true, description: 'Relative file path (e.g. "students/abydos/hoshino.md").' },
        content: { type: 'string', required: true, description: 'Full text/Markdown content to write.' },
        skill: { type: 'string', description: 'Folder skill name (optional if only one folder skill is active).' },
        mode: { type: 'string', enum: ['overwrite', 'create_only', 'append'], description: 'Write mode (default "overwrite").' }
      },
      example: {
        tool: 'knowledge',
        action: 'write',
        path: 'students/hoshino.md',
        mode: 'create_only',
        content: '---\nname: Takanashi Hoshino\naliases: [Hoshino, Хосино]\nacademy: Abydos\n---\n\n# Takanashi Hoshino\n'
      }
    },
    edit: {
      summary: 'Surgically edit an existing file inside a folder skill via exact `old_text`→`new_text`, Markdown `section` replacement, or 1-based `start_line`..`end_line` replacement.',
      preamble: 'required_short',
      params: {
        path: { type: 'string', required: true, description: 'Relative file path inside the skill folder.' },
        skill: { type: 'string', description: 'Folder skill name (optional if only one folder skill is active).' },
        old_text: { type: 'string', description: 'Exact existing text to replace (pair with `new_text`).' },
        new_text: { type: 'string', description: 'Replacement text (used with `old_text`, `section`, or `start_line`).' },
        replace_all: { type: 'boolean', description: 'Replace all occurrences of `old_text` (default false).' },
        section: { type: 'string', description: 'Markdown heading title whose section body should be replaced with `new_text`.' },
        start_line: { type: 'number', description: '1-based start line for range replacement.' },
        end_line: { type: 'number', description: '1-based inclusive end line for range replacement.' }
      },
      example: {
        tool: 'knowledge',
        action: 'edit',
        path: 'students/hoshino.md',
        section: 'Relationships',
        new_text: '- Close mentor figure to Shiroko and the rest of the Foreclosure Task Force.'
      }
    },
    delete: {
      summary: 'Delete a reference file inside a folder skill (cannot delete root SKILL.md).',
      preamble: 'required_short',
      params: {
        path: { type: 'string', required: true, description: 'Relative file path to remove.' },
        skill: { type: 'string', description: 'Folder skill name (optional if only one folder skill is active).' }
      },
      example: { tool: 'knowledge', action: 'delete', path: 'drafts/old_note.md' }
    }
  },

  extraPromptRules: (ctx = {}) => {
    const folders = getActiveFolderSkillsFromCtx(ctx);
    if (folders.length === 0) return '';
    const names = folders.map(f => `"${f.filename}" (${f.file_count || 0} files)`).join(', ');
    return `  * Active Knowledge Folders: ${names}. When answering detailed lore/character/entity questions, search with bilingual aliases (e.g. Russian + English names) and read the matching file before replying.`;
  },

  async execute(call, ctx = {}) {
    const act = call.action;

    if (act === 'search') {
      const queries = [];
      if (Array.isArray(call.queries)) {
        call.queries.forEach(q => {
          const s = String(q || '').trim();
          if (s) queries.push(s);
        });
      }
      if (call.query) {
        const s = String(call.query).trim();
        if (s && !queries.includes(s)) queries.push(s);
      }
      if (queries.length === 0) {
        return { error: 'Missing "query" or "queries" parameter for knowledge.search.' };
      }

      const maxResults = Math.min(20, Math.max(1, Number(call.max_results) || 8));

      // Search specific skill OR across all active folder skills
      if (call.skill) {
        const resolved = await resolveSingleTargetSkill(call.skill, ctx);
        if (resolved.error) return { error: resolved.error };
        return await skillsStore.searchSkillFiles(resolved.skill, queries, call.path || '', maxResults);
      }

      const activeFolders = await resolveFolderSkills(ctx);
      if (activeFolders.length === 0) {
        return { error: 'No active folder skills to search. Activate a folder skill first or pass `skill`.' };
      }
      if (activeFolders.length === 1) {
        return await skillsStore.searchSkillFiles(activeFolders[0].filename, queries, call.path || '', maxResults);
      }

      // Multi-folder merged search
      const merged = [];
      let totalSearched = 0;
      let totalMatches = 0;
      for (const f of activeFolders) {
        try {
          const res = await skillsStore.searchSkillFiles(f.filename, queries, call.path || '', maxResults);
          totalSearched += res.total_files_searched || 0;
          totalMatches += res.total_matches || 0;
          for (const item of (res.results || [])) {
            merged.push({ skill: f.filename, ...item });
          }
        } catch (err) {
          console.warn(`Knowledge search failed for "${f.filename}":`, err);
        }
      }
      merged.sort((a, b) => (b.score || 0) - (a.score || 0));
      return {
        skills_searched: activeFolders.map(f => f.filename),
        queries,
        total_files_searched: totalSearched,
        total_matches: totalMatches,
        results: merged.slice(0, maxResults)
      };
    }

    if (act === 'list') {
      const resolved = await resolveSingleTargetSkill(call.skill, ctx);
      if (resolved.error) return { error: resolved.error };
      return await skillsStore.listSkillFiles(resolved.skill, call.path || '');
    }

    if (act === 'read') {
      if (!call.path) return { error: 'Missing "path" parameter for knowledge.read.' };
      const resolved = await resolveSingleTargetSkill(call.skill, ctx);
      if (resolved.error) return { error: resolved.error };
      return await skillsStore.readSkillFile(resolved.skill, call.path, {
        section: call.section || null,
        startLine: call.start_line ?? null,
        endLine: call.end_line ?? null
      });
    }

    if (act === 'write') {
      if (!call.path) return { error: 'Missing "path" parameter for knowledge.write.' };
      if (call.content === undefined || call.content === null) {
        return { error: 'Missing "content" parameter for knowledge.write.' };
      }
      const resolved = await resolveSingleTargetSkill(call.skill, ctx);
      if (resolved.error) return { error: resolved.error };
      const safePath = ensureTextExtension(call.path);
      return await skillsStore.writeSkillFile(
        resolved.skill,
        safePath,
        String(call.content),
        call.mode || 'overwrite'
      );
    }

    if (act === 'edit') {
      if (!call.path) return { error: 'Missing "path" parameter for knowledge.edit.' };
      const resolved = await resolveSingleTargetSkill(call.skill, ctx);
      if (resolved.error) return { error: resolved.error };
      return await skillsStore.editSkillFile(resolved.skill, call.path, {
        oldText: call.old_text ?? null,
        newText: call.new_text ?? call.content ?? '',
        replaceAll: !!call.replace_all,
        section: call.section ?? null,
        startLine: call.start_line ?? null,
        endLine: call.end_line ?? null
      });
    }

    if (act === 'delete') {
      if (!call.path) return { error: 'Missing "path" parameter for knowledge.delete.' };
      const resolved = await resolveSingleTargetSkill(call.skill, ctx);
      if (resolved.error) return { error: resolved.error };
      return await skillsStore.deleteSkillFile(resolved.skill, call.path);
    }

    return {
      error: `Unknown action "${act}" for tool "knowledge". Valid actions: search, list, read, write, edit, delete.`
    };
  },

  formatWorking(call) {
    const q = Array.isArray(call.queries) ? call.queries.join(', ') : (call.query || '');
    if (call.action === 'search') return q ? `Knowledge · Searching "${q.slice(0, 48)}"...` : 'Knowledge · Searching...';
    if (call.action === 'list') return call.path ? `Knowledge · Listing ${call.path}...` : 'Knowledge · Listing files...';
    if (call.action === 'read') return `Knowledge · Reading ${call.path || 'file'}...`;
    if (call.action === 'write') return `Knowledge · Writing ${call.path || 'file'}...`;
    if (call.action === 'edit') return `Knowledge · Editing ${call.path || 'file'}...`;
    if (call.action === 'delete') return `Knowledge · Deleting ${call.path || 'file'}...`;
    return 'Knowledge · Working...';
  },

  formatBadge(call, result) {
    if (call.action === 'search') {
      const q = Array.isArray(call.queries) ? call.queries.join(', ') : (call.query || '');
      const count = result?.results?.length ?? 0;
      let extra = '';
      if (count > 0) {
        const rows = result.results.slice(0, 6).map(r => {
          const prefix = r.skill ? `${r.skill}/` : '';
          const titlePart = r.title ? ` — ${r.title}` : '';
          return `• ${prefix}${r.path}${titlePart}`;
        }).join('\n');
        extra = buildDetailsHtml(`Matches (${count})`, escapeHtml(rows));
      }
      return buildDoneBadgeHtml(`Knowledge · Searched "${q.slice(0, 40)}" (${count} hit${count === 1 ? '' : 's'})`, extra);
    }

    if (call.action === 'list') {
      const count = result?.total_files ?? 0;
      const where = call.path ? ` in ${call.path}` : '';
      return buildDoneBadgeHtml(`Knowledge · Listed ${count} file${count === 1 ? '' : 's'}${where}`);
    }

    if (call.action === 'read') {
      const target = result?.path || call.path || 'file';
      const sec = call.section ? ` § ${call.section}` : '';
      const range = result?.total_lines ? ` (${result.returned_start_line}–${result.returned_end_line}/${result.total_lines} lines)` : '';
      return buildDoneBadgeHtml(`Knowledge · Read ${target}${sec}${range}`);
    }

    if (call.action === 'write') {
      const target = result?.path || call.path || 'file';
      const verb = result?.created ? 'Created' : (result?.mode === 'append' ? 'Appended to' : 'Wrote');
      return buildDoneBadgeHtml(`Knowledge · ${verb} ${target}`);
    }

    if (call.action === 'edit') {
      const target = result?.path || call.path || 'file';
      const sec = call.section ? ` § ${call.section}` : '';
      return buildDoneBadgeHtml(`Knowledge · Edited ${target}${sec}`);
    }

    if (call.action === 'delete') {
      const target = result?.deleted_path || call.path || 'file';
      return buildDoneBadgeHtml(`Knowledge · Deleted ${target}`);
    }

    return buildDoneBadgeHtml(`Knowledge · ${call.action || 'done'}`);
  }
};

// ─── Character Chat Helpers ─────────────────────────────────────────

/**
 * Build OpenAI-compatible `tools` array containing ONLY the `knowledge` tool
 * for Character Chat sessions with active Folder Skills.
 */
export function buildChatKnowledgeOpenAITools(activeFolderSkills = []) {
  if (!Array.isArray(activeFolderSkills) || activeFolderSkills.length === 0) return [];
  const names = activeFolderSkills.map(s => `"${s.filename}"`).join(', ');
  return [
    {
      type: 'function',
      function: {
        name: 'knowledge',
        description: `Search, list, read, create, edit, or delete reference files inside active Knowledge Folders (${names}). Use search/read whenever canon details about listed characters, factions, locations, or events are needed before replying.`,
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['search', 'list', 'read', 'write', 'edit', 'delete'],
              description: 'Operation: search (find files/snippets), list (browse folder), read (read file or section), write (create/overwrite/append file), edit (patch existing file), delete (remove file).'
            },
            skill: {
              type: 'string',
              description: `Folder skill name (${names}). Optional if only one folder skill is active.`
            },
            query: { type: 'string', description: 'Single search query (for search).' },
            queries: {
              type: 'array',
              items: { type: 'string' },
              description: 'Multiple search aliases/terms e.g. ["Хосино", "Hoshino"] (for search).'
            },
            path: {
              type: 'string',
              description: 'Relative path inside the folder skill (file path for read/write/edit/delete, or optional subfolder for list/search).'
            },
            section: { type: 'string', description: 'Optional Markdown heading title (for read/edit).' },
            start_line: { type: 'number', description: 'Optional 1-based start line (for read/edit).' },
            end_line: { type: 'number', description: 'Optional 1-based inclusive end line (for read/edit).' },
            content: { type: 'string', description: 'Full text content to write (for write).' },
            mode: { type: 'string', enum: ['overwrite', 'create_only', 'append'], description: 'Write mode (for write, default overwrite).' },
            old_text: { type: 'string', description: 'Exact existing text to replace (for edit).' },
            new_text: { type: 'string', description: 'Replacement text (for edit).' },
            replace_all: { type: 'boolean', description: 'Replace all occurrences of old_text (for edit).' },
            max_results: { type: 'number', description: 'Max search hits (default 8).' }
          },
          required: ['action']
        }
      }
    }
  ];
}

/**
 * Build the compact system prompt directive for Character Chat when Knowledge Skills are enabled.
 */
export function buildChatKnowledgeToolDirective(activeFolderSkills = [], { useNativeTools = false } = {}) {
  if (!Array.isArray(activeFolderSkills) || activeFolderSkills.length === 0) return '';
  const names = activeFolderSkills.map(s => `"${s.filename}"`).join(', ');
  if (useNativeTools) {
    return `[KNOWLEDGE RAG TOOL ACTIVE]
Active Knowledge Folders: ${names}.
You have the native \`knowledge\` tool (\`search\`, \`list\`, \`read\`, \`write\`, \`edit\`, \`delete\`).
- **Retrieval (search / list / read)**: Whenever the conversation mentions a character, academy, faction, location, item, or event covered by an active Knowledge Folder and you need accurate canon details, call \`knowledge\` (\`search\` with localized + English aliases, then \`read\`) BEFORE writing your in-character reply.
- **Creating & Editing (write / edit / delete)**: Create, edit, or delete files ONLY when the user asks you to save/update/add/remove information OR when the active skill's instructions explicitly tell you to record/update files.
- Never print raw JSON tool blocks when invoking native tools, and never break immersion in your final reply unless the user is speaking OOC.`;
  }

  return `[KNOWLEDGE RAG TOOL ACTIVE]
Active Knowledge Folders: ${names}.
To inspect, search, read, create, or edit files in these folders, output ONLY a single-line JSON object on its own line and STOP immediately (do not write your reply yet — the tool result will be returned to you next):
- Search: {"tool":"knowledge","action":"search","queries":["Term1","Alias2"]}
- List: {"tool":"knowledge","action":"list","path":"optional_subfolder"}
- Read: {"tool":"knowledge","action":"read","path":"folder/file.md","section":"optional heading"}
- Write/Create: {"tool":"knowledge","action":"write","path":"folder/file.md","mode":"overwrite|create_only|append","content":"..."}
- Edit: {"tool":"knowledge","action":"edit","path":"folder/file.md","old_text":"...","new_text":"..."} (or pass "section"+"new_text")
- Delete: {"tool":"knowledge","action":"delete","path":"folder/file.md"}
Rules:
1. Use \`search\` / \`read\` whenever a character, faction, place, or lore topic from the active Knowledge Folder comes up and you need accurate details.
2. Use \`write\` / \`edit\` / \`delete\` ONLY when the user asks to save/create/update/remove notes or when the active skill explicitly instructs you to update files.
3. After receiving the tool result, answer naturally in character (or OOC if the user asked OOC) using the retrieved facts without mentioning the tool.`;
}

/**
 * Extract a complete Prompt-JSON `knowledge` tool call from Character Chat model output.
 * Supports standard `{"tool":"knowledge",...}`, legacy `{"genai_action":"knowledge...",...}`,
 * and Gemma 4 `call:knowledge{...}` syntax.
 */
export function extractChatKnowledgeToolCall(text) {
  if (!text || typeof text !== 'string') return null;

  // 1. Gemma 4 call:knowledge{...}
  if (text.includes('call:knowledge') && text.includes('{')) {
    const normalized = text.replace(/<\|"\|?>/g, '"');
    const m = normalized.match(/(?:<\|tool_call\|?>)?call:knowledge\s*(\{[\s\S]*\})/);
    if (m) {
      const startBrace = normalized.indexOf('{', normalized.indexOf('call:knowledge'));
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = startBrace; i < normalized.length; i++) {
        const ch = normalized[i];
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') { inStr = !inStr; continue; }
        if (!inStr) {
          if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              const rawObj = normalized.slice(startBrace, i + 1);
              try {
                const parsed = JSON.parse(rawObj);
                return normalizeToolCall({ tool: 'knowledge', ...parsed });
              } catch {
                try {
                  const healed = rawObj
                    .replace(/'([^']*)'/g, '"$1"')
                    .replace(/,[\s\n]*\}/g, '}')
                    .replace(/,[\s\n]*\]/g, ']')
                    .replace(/([{,])\s*([a-zA-Z0-9_]+)\s*:/g, '$1"$2":');
                  const parsed = JSON.parse(healed);
                  return normalizeToolCall({ tool: 'knowledge', ...parsed });
                } catch {
                  // fallback below
                }
              }
              break;
            }
          }
        }
      }
    }
  }

  // 2. Standard JSON object containing "tool":"knowledge"
  const match = text.match(/\{[\s\n]*(?:"tool"|'tool'|tool)\s*:\s*(?:"knowledge"|'knowledge')/);
  if (!match) return null;

  const startIdx = match.index;
  let depth = 0;
  let inStr = false;
  let strChar = null;
  let esc = false;

  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (inStr) {
      if (ch === strChar) { inStr = false; strChar = null; }
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = true; strChar = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const rawJson = text.slice(startIdx, i + 1);
        try {
          const parsed = JSON.parse(rawJson);
          if (parsed && parsed.tool === 'knowledge') {
            return normalizeToolCall(parsed);
          }
        } catch {
          try {
            const healed = rawJson
              .replace(/'([^']*)'/g, '"$1"')
              .replace(/,[\s\n]*\}/g, '}')
              .replace(/,[\s\n]*\]/g, ']')
              .replace(/([{,])\s*([a-zA-Z0-9_]+)\s*:/g, '$1"$2":');
            const parsed = JSON.parse(healed);
            if (parsed && parsed.tool === 'knowledge') {
              return normalizeToolCall(parsed);
            }
          } catch {
            return null;
          }
        }
        return null;
      }
    }
  }

  return null;
}
