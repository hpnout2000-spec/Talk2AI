/* ════════════════════════════════════════════════════════════════════
   GenAI Tools Entrypoint — Registers all domain tool groups
   ════════════════════════════════════════════════════════════════════ */

import { toolRegistry } from './registry.js';
import { characterTool } from './character-tool.js';
import { chatTool } from './chat-tool.js';
import { lorebookTool } from './lorebook-tool.js';
import { memoryTool } from './memory-tool.js';
import { knowledgeTool } from './knowledge-tool.js';
import { groupTool, gameTool } from './group-game-tools.js';
import {
  appTool,
  imageTool,
  webTool,
  gelbooruTool,
  nhentaiTool,
  creatorTool,
  skillEditorTool,
  controlTool,
} from './app-media-skill-tools.js';

toolRegistry.register(characterTool);
toolRegistry.register(chatTool);
toolRegistry.register(lorebookTool);
toolRegistry.register(memoryTool);
toolRegistry.register(knowledgeTool);
toolRegistry.register(groupTool);
toolRegistry.register(gameTool);
toolRegistry.register(appTool);
toolRegistry.register(imageTool);
toolRegistry.register(webTool);
toolRegistry.register(gelbooruTool);
toolRegistry.register(nhentaiTool);
toolRegistry.register(creatorTool);
toolRegistry.register(skillEditorTool);
toolRegistry.register(controlTool);

export {
  toolRegistry,
  normalizeToolCall,
  truncateToolResult,
  buildDoneBadgeHtml,
  buildDetailsHtml,
  WRENCH_SVG,
  DONE_TEXT_STYLE,
  LEGACY_ACTION_MAP,
} from './registry.js';
