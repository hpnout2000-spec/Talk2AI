/* ════════════════════════════════════════════════════════════════════
   GenAI Markdown Renderer — Gemini Web Style
   Dedicated Markdown, syntax highlighting, table, and math formatter
   exclusively for GenAI chat (does not affect Character Chat RP formatting).
   ════════════════════════════════════════════════════════════════════ */

import { escapeHtml } from './helpers.js';

// ─── Language Display Names & Families ──────────────────────────────
const LANG_ALIASES = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  ts: 'typescript',
  tsx: 'tsx',
  py: 'python',
  python3: 'python',
  rb: 'ruby',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  powershell: 'powershell',
  ps1: 'powershell',
  cmd: 'batch',
  bat: 'batch',
  yml: 'yaml',
  md: 'markdown',
  cpp: 'cpp',
  'c++': 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  'c#': 'csharp',
  rs: 'rust',
  kt: 'kotlin',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  scss: 'css',
  sass: 'css',
  less: 'css',
  jsonc: 'json',
  plaintext: 'text',
  txt: 'text',
};

const LANG_DISPLAY = {
  javascript: 'JavaScript',
  jsx: 'JSX',
  typescript: 'TypeScript',
  tsx: 'TSX',
  python: 'Python',
  html: 'HTML',
  xml: 'XML',
  css: 'CSS',
  json: 'JSON',
  bash: 'Bash',
  powershell: 'PowerShell',
  batch: 'Batch',
  sql: 'SQL',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  kotlin: 'Kotlin',
  swift: 'Swift',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  php: 'PHP',
  ruby: 'Ruby',
  dart: 'Dart',
  lua: 'Lua',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI',
  markdown: 'Markdown',
  dockerfile: 'Dockerfile',
  diff: 'Diff',
  text: 'Text',
};

const COPY_SVG = `<svg class="genai-copy-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const CHECK_SVG = `<svg class="genai-check-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

// ─── Lightweight Single-Pass Syntax Highlighter ─────────────────────
const KEYWORDS_BY_FAMILY = {
  clike: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
    'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'finally', 'for',
    'from', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
    'let', 'new', 'of', 'package', 'private', 'protected', 'public', 'readonly', 'return',
    'static', 'super', 'switch', 'this', 'throw', 'try', 'type', 'typeof', 'var', 'void',
    'while', 'with', 'yield', 'fn', 'mut', 'pub', 'struct', 'trait', 'impl', 'match',
    'use', 'mod', 'crate', 'where', 'loop', 'move', 'ref', 'unsafe', 'extern', 'func',
    'defer', 'chan', 'select', 'go', 'range', 'map', 'int', 'float', 'double', 'char',
    'bool', 'boolean', 'string', 'auto', 'namespace', 'template', 'typename', 'virtual',
    'override', 'final', 'abstract', 'using', 'val', 'fun', 'when', 'object', 'sealed',
    'data', 'companion', 'init', 'self', 'Self', 'as', 'is', 'get', 'set', 'throws',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in',
    'is', 'lambda', 'match', 'case', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'try', 'while', 'with', 'yield', 'self', 'cls', 'end', 'do', 'then', 'elsif', 'unless',
    'module', 'require', 'include', 'local', 'function', 'elseif', 'repeat', 'until',
  ]),
  shell: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until',
    'case', 'esac', 'function', 'return', 'exit', 'export', 'local', 'readonly', 'set',
    'unset', 'echo', 'printf', 'cd', 'ls', 'cp', 'mv', 'rm', 'mkdir', 'cat', 'grep',
    'sed', 'awk', 'find', 'curl', 'git', 'npm', 'npx', 'node', 'python', 'pip', 'sudo',
    'chmod', 'chown', 'source', 'true', 'false', 'param', 'foreach', 'switch',
  ]),
  sql: new Set([
    'select', 'from', 'where', 'join', 'inner', 'left', 'right', 'outer', 'full', 'cross',
    'on', 'as', 'and', 'or', 'not', 'in', 'is', 'null', 'like', 'ilike', 'between',
    'order', 'by', 'group', 'having', 'limit', 'offset', 'insert', 'into', 'values',
    'update', 'set', 'delete', 'create', 'table', 'index', 'view', 'drop', 'alter',
    'add', 'column', 'primary', 'key', 'foreign', 'references', 'unique', 'default',
    'distinct', 'union', 'all', 'case', 'when', 'then', 'else', 'end', 'asc', 'desc',
    'count', 'sum', 'avg', 'min', 'max', 'exists', 'with', 'returning', 'begin', 'commit',
  ]),
};

const LITERALS = new Set([
  'true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'True', 'False', 'None', 'nil', 'nullptr',
]);

function normalizeLang(rawLang) {
  const cleaned = (rawLang || '').trim().toLowerCase().replace(/[^a-z0-9_+#-]/g, '');
  if (!cleaned) return '';
  return LANG_ALIASES[cleaned] || cleaned;
}

function getLangDisplayName(normalizedLang) {
  if (!normalizedLang) return 'Code';
  return LANG_DISPLAY[normalizedLang] || normalizedLang;
}

function getLangFamily(lang) {
  if (!lang || lang === 'text' || lang === 'markdown') return 'plain';
  if (lang === 'json') return 'json';
  if (lang === 'html' || lang === 'xml') return 'markup';
  if (lang === 'css') return 'css';
  if (lang === 'sql') return 'sql';
  if (lang === 'diff') return 'diff';
  if (lang === 'python' || lang === 'ruby' || lang === 'lua' || lang === 'yaml' || lang === 'toml' || lang === 'ini') return 'python';
  if (lang === 'bash' || lang === 'powershell' || lang === 'batch' || lang === 'dockerfile') return 'shell';
  return 'clike';
}

function highlightMarkup(code) {
  const tokenRegex = /(<!--[\s\S]*?-->)|(<\/?[a-zA-Z][\w:-]*)([\s\S]*?)(\/?>)/g;
  let out = '';
  let lastIdx = 0;
  let match;
  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIdx) {
      out += escapeHtml(code.slice(lastIdx, match.index));
    }
    if (match[1]) {
      out += `<span class="hl-comment">${escapeHtml(match[1])}</span>`;
    } else {
      const openTag = match[2];
      const attrs = match[3] || '';
      const closeTag = match[4];
      const highlightedAttrs = attrs.replace(
        /(\s+)([a-zA-Z_:][\w:.-]*)(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g,
        (_, ws, name, valPart) => {
          if (!valPart) {
            return `${ws}<span class="hl-attr">${escapeHtml(name)}</span>`;
          }
          const eqIdx = valPart.indexOf('=');
          const beforeEq = valPart.slice(0, eqIdx + 1);
          const val = valPart.slice(eqIdx + 1);
          return `${ws}<span class="hl-attr">${escapeHtml(name)}</span>${escapeHtml(beforeEq)}<span class="hl-string">${escapeHtml(val)}</span>`;
        }
      );
      out += `<span class="hl-tag">${escapeHtml(openTag)}</span>${highlightedAttrs}<span class="hl-tag">${escapeHtml(closeTag)}</span>`;
    }
    lastIdx = tokenRegex.lastIndex;
  }
  if (lastIdx < code.length) {
    out += escapeHtml(code.slice(lastIdx));
  }
  return out;
}

function highlightCss(code) {
  const tokenRegex = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[a-zA-Z-]+)|(#[0-9a-fA-F]{3,8}\b)|(\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|vmin|vmax|ch|fr|deg|rad|s|ms)?\b)|([a-zA-Z-]+(?=\s*:))/g;
  let out = '';
  let lastIdx = 0;
  let match;
  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIdx) {
      out += escapeHtml(code.slice(lastIdx, match.index));
    }
    const [full, comment, str, atRule, hexColor, num, prop] = match;
    if (comment) out += `<span class="hl-comment">${escapeHtml(comment)}</span>`;
    else if (str) out += `<span class="hl-string">${escapeHtml(str)}</span>`;
    else if (atRule) out += `<span class="hl-keyword">${escapeHtml(atRule)}</span>`;
    else if (hexColor) out += `<span class="hl-number">${escapeHtml(hexColor)}</span>`;
    else if (num) out += `<span class="hl-number">${escapeHtml(num)}</span>`;
    else if (prop) out += `<span class="hl-attr">${escapeHtml(prop)}</span>`;
    else out += escapeHtml(full);
    lastIdx = tokenRegex.lastIndex;
  }
  if (lastIdx < code.length) {
    out += escapeHtml(code.slice(lastIdx));
  }
  return out;
}

function highlightJson(code) {
  const tokenRegex = /("(?:\\.|[^"\\])*")(\s*:)?|(\b(?:true|false|null)\b)|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;
  let out = '';
  let lastIdx = 0;
  let match;
  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIdx) {
      out += escapeHtml(code.slice(lastIdx, match.index));
    }
    const [full, str, colon, lit, num] = match;
    if (str && colon) {
      out += `<span class="hl-attr">${escapeHtml(str)}</span>${escapeHtml(colon)}`;
    } else if (str) {
      out += `<span class="hl-string">${escapeHtml(str)}</span>`;
    } else if (lit) {
      out += `<span class="hl-keyword">${escapeHtml(lit)}</span>`;
    } else if (num) {
      out += `<span class="hl-number">${escapeHtml(num)}</span>`;
    } else {
      out += escapeHtml(full);
    }
    lastIdx = tokenRegex.lastIndex;
  }
  if (lastIdx < code.length) {
    out += escapeHtml(code.slice(lastIdx));
  }
  return out;
}

function highlightDiff(code) {
  return code
    .split('\n')
    .map((line) => {
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) {
        return `<span class="hl-keyword">${escapeHtml(line)}</span>`;
      }
      if (line.startsWith('+')) {
        return `<span class="hl-string">${escapeHtml(line)}</span>`;
      }
      if (line.startsWith('-')) {
        return `<span class="hl-tag">${escapeHtml(line)}</span>`;
      }
      return escapeHtml(line);
    })
    .join('\n');
}

function highlightGenericCode(code, family) {
  const kwSet = KEYWORDS_BY_FAMILY[family] || KEYWORDS_BY_FAMILY.clike;
  const isSql = family === 'sql';
  const hasHashComments = family === 'python' || family === 'shell';
  const hasSlashComments = family === 'clike';

  let tokenPattern;
  if (isSql) {
    tokenPattern = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:''|\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(\b\d+(?:\.\d+)?\b)|(\b[a-zA-Z_]\w*\b)/g;
  } else if (hasHashComments) {
    tokenPattern = /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(@[a-zA-Z_][\w.]*)|(\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[a-zA-Z_]\w*\b)(?=\s*\()|(\b[a-zA-Z_]\w*\b)/g;
  } else if (hasSlashComments) {
    tokenPattern = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[a-zA-Z_][\w.]*)|(\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[a-zA-Z_]\w*\b)(?=\s*\()|(\b[a-zA-Z_]\w*\b)/g;
  } else {
    return escapeHtml(code);
  }

  let out = '';
  let lastIdx = 0;
  let match;
  while ((match = tokenPattern.exec(code)) !== null) {
    if (match.index > lastIdx) {
      out += escapeHtml(code.slice(lastIdx, match.index));
    }

    if (isSql) {
      const [full, comment, str, num, ident] = match;
      if (comment) out += `<span class="hl-comment">${escapeHtml(comment)}</span>`;
      else if (str) out += `<span class="hl-string">${escapeHtml(str)}</span>`;
      else if (num) out += `<span class="hl-number">${escapeHtml(num)}</span>`;
      else if (ident) {
        if (kwSet.has(ident.toLowerCase())) {
          out += `<span class="hl-keyword">${escapeHtml(ident)}</span>`;
        } else {
          out += escapeHtml(ident);
        }
      } else {
        out += escapeHtml(full);
      }
    } else {
      const [full, comment, str, decorator, num, fnCall, ident] = match;
      if (comment) {
        out += `<span class="hl-comment">${escapeHtml(comment)}</span>`;
      } else if (str) {
        out += `<span class="hl-string">${escapeHtml(str)}</span>`;
      } else if (decorator) {
        out += `<span class="hl-func">${escapeHtml(decorator)}</span>`;
      } else if (num) {
        out += `<span class="hl-number">${escapeHtml(num)}</span>`;
      } else if (fnCall) {
        if (kwSet.has(fnCall)) {
          out += `<span class="hl-keyword">${escapeHtml(fnCall)}</span>`;
        } else {
          out += `<span class="hl-func">${escapeHtml(fnCall)}</span>`;
        }
      } else if (ident) {
        if (kwSet.has(ident)) {
          out += `<span class="hl-keyword">${escapeHtml(ident)}</span>`;
        } else if (LITERALS.has(ident)) {
          out += `<span class="hl-number">${escapeHtml(ident)}</span>`;
        } else if (/^[A-Z][a-zA-Z0-9_]*$/.test(ident) && /[a-z]/.test(ident)) {
          out += `<span class="hl-type">${escapeHtml(ident)}</span>`;
        } else {
          out += escapeHtml(ident);
        }
      } else {
        out += escapeHtml(full);
      }
    }
    lastIdx = tokenPattern.lastIndex;
  }

  if (lastIdx < code.length) {
    out += escapeHtml(code.slice(lastIdx));
  }
  return out;
}

export function highlightCode(rawCode, rawLang = '') {
  if (!rawCode) return '';
  const lang = normalizeLang(rawLang);
  const family = getLangFamily(lang);
  if (family === 'plain') return escapeHtml(rawCode);
  if (family === 'markup') return highlightMarkup(rawCode);
  if (family === 'css') return highlightCss(rawCode);
  if (family === 'json') return highlightJson(rawCode);
  if (family === 'diff') return highlightDiff(rawCode);
  return highlightGenericCode(rawCode, family);
}

// ─── Lightweight LaTeX / Math Formatter ─────────────────────────────
const MATH_SYMBOLS = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  approx: '≈', equiv: '≡', sim: '∼', propto: '∝',
  infty: '∞', partial: '∂', nabla: '∇',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅',
  forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
  dots: '…', ldots: '…', cdots: '⋯', degree: '°', angle: '∠', perp: '⊥', parallel: '∥',
  cdotp: '·', star: '⋆', circ: '∘', bullet: '•',
  quad: ' ', qquad: ' ',
};

function renderMathHtml(rawExpr) {
  if (!rawExpr) return '';
  let expr = escapeHtml(rawExpr.trim());

  // Strip sizing commands like \left, \right, \big, \Big
  expr = expr.replace(/\\(?:left|right|bigl?|bigr?|Bigl?|Bigr?|biggl?|biggr?)\s*/g, '');
  // Explicit spacing commands
  expr = expr.replace(/\\[,;:!]/g, ' ');
  expr = expr.replace(/\\\\/g, '<br>');

  // \text{...}, \mathrm{...}, \mathbf{...}, \textbf{...}
  expr = expr.replace(/\\(?:text|mathrm|operatorname)\{([^{}]*)\}/g, '<span class="genai-math-text">$1</span>');
  expr = expr.replace(/\\(?:mathbf|textbf|boldsymbol)\{([^{}]*)\}/g, '<strong>$1</strong>');

  // \frac{a}{b} (iteratively for simple nesting)
  for (let pass = 0; pass < 3; pass++) {
    const next = expr.replace(
      /\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g,
      '<span class="genai-math-frac"><span class="genai-math-num">$1</span><span class="genai-math-den">$2</span></span>'
    );
    if (next === expr) break;
    expr = next;
  }

  // \sqrt{x} and \sqrt[n]{x}
  expr = expr.replace(/\\sqrt\[([^\]]+)\]\{([^{}]*)\}/g, '<sup>$1</sup><span class="genai-math-sqrt">√<span class="genai-math-radicand">$2</span></span>');
  expr = expr.replace(/\\sqrt\{([^{}]*)\}/g, '<span class="genai-math-sqrt">√<span class="genai-math-radicand">$1</span></span>');

  // Named math functions
  expr = expr.replace(/\\(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|exp|lim|max|min|sup|inf|det|gcd|mod)\b/g, '<span class="genai-math-fn">$1</span>');

  // Greek letters and operators
  expr = expr.replace(/\\([a-zA-Z]+)/g, (m, name) => (MATH_SYMBOLS[name] !== undefined ? MATH_SYMBOLS[name] : m));

  // Superscripts & subscripts
  expr = expr.replace(/\^\{([^{}]+)\}/g, '<sup>$1</sup>');
  expr = expr.replace(/_\{([^{}]+)\}/g, '<sub>$1</sub>');
  expr = expr.replace(/\^([a-zA-Z0-9+-])/g, '<sup>$1</sup>');
  expr = expr.replace(/_([a-zA-Z0-9+-])/g, '<sub>$1</sub>');

  // Remove remaining grouping braces
  expr = expr.replace(/[{}]/g, '');

  return expr;
}

// ─── Image & Loader Helpers (App-Compatible) ────────────────────────
function renderImageTag(alt, url) {
  const cleanUrl = url.replace(/&amp;/g, '&').trim();
  if (/^\s*javascript:/i.test(cleanUrl)) return '';
  const safeUrl = escapeHtml(cleanUrl);
  const safeAlt = escapeHtml(alt.replace(/<[^>]+>/g, ''));

  const isNhentai = /nhentai\.net/.test(cleanUrl);
  if (isNhentai) {
    return `<div class="generated-image-container nhentai-image-container" style="margin-top: 12px; animation: fadeIn 0.4s ease; min-height: 100px; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.15); border-radius: var(--radius-md);">
      <div class="chat-image-loader genai-image-loader-spinner" style="display: flex; align-items: center; gap: 8px;">
        <div class="genai-working-dots" style="display:flex; gap:3px;"><span></span><span></span><span></span></div>
        <span class="genai-working-text" style="font-size: var(--text-xs); font-style: italic; margin-left: 4px; color: var(--text-secondary);">Loading gallery image...</span>
      </div>
      <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-nhentai-src="${safeUrl}" alt="${safeAlt}" style="display: none; max-width: 360px; width: 100%; height: auto; border-radius: var(--radius-md); box-shadow: var(--shadow-md); border: 1px solid var(--border-light); cursor: pointer;" onclick="if(window.openLightbox){window.openLightbox(this.src)}else{window.open(this.src,'_blank')}" onload="if(!this.dataset.loaded){ this.dataset.loaded='1'; if(window.loadNhentaiImage){ window.loadNhentaiImage(this); } }">
    </div>`;
  }

  return `<div class="generated-image-container" style="margin-top: 12px; animation: fadeIn 0.4s ease;"><img src="${safeUrl}" alt="${safeAlt}" style="max-width: 360px; width: 100%; height: auto; border-radius: var(--radius-md); box-shadow: var(--shadow-md); display: block; border: 1px solid var(--border-light); cursor: pointer;" onclick="if(window.openLightbox){window.openLightbox(this.src)}else{window.open(this.src,'_blank')}" onload="if(window.scrollToBottom){window.scrollToBottom()}"></div>`;
}

function renderLoaderTag(statusStr) {
  const statuses = statusStr.split('|').map((s) => escapeHtml(s.trim())).filter(Boolean);
  let loaderHeaderHtml = '';
  if (statuses.length <= 1) {
    loaderHeaderHtml = `<div style="display: flex; align-items: center; gap: 8px;">
      <div class="genai-working-dots" style="display:flex; gap:3px;"><span></span><span></span><span></span></div>
      <span class="genai-working-text" style="font-size: var(--text-xs); font-style: italic; margin-left: 4px;">${statuses[0] || 'Loading...'}</span>
    </div>`;
  } else {
    const spans = statuses.map((s, i) => `<span class="chat-image-loader-status ${i === 0 ? 'active' : ''}">${s}</span>`).join('');
    loaderHeaderHtml = `<div class="multi-status-loader" data-statuses-count="${statuses.length}" style="display: flex; align-items: center; gap: 8px;">
      <div class="genai-working-dots" style="display:flex; gap:3px;"><span></span><span></span><span></span></div>
      <div class="chat-image-loader-statuses" style="margin-left: 4px;">${spans}</div>
      <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" onload="if(!this.dataset.inited && window.initStatusRotation){this.dataset.inited='1'; window.initStatusRotation(this.parentElement);}" style="display:none;">
    </div>`;
  }

  return `<div class="chat-image-loader" style="margin-top: 12px; display: flex; flex-direction: column; gap: 8px; animation: fadeIn 0.3s ease;">
    ${loaderHeaderHtml}
    <div class="live-preview-container hidden" style="position: relative; max-width: 360px; width: 100%; border-radius: var(--radius-md); overflow: hidden; border: 1px solid var(--border-light); background: rgba(0,0,0,0.15);">
      <img class="live-preview-img" style="width: 100%; height: auto; filter: blur(8px); transition: filter 1s ease, transform 0.5s ease; display: block;">
    </div>
  </div>`;
}

// ─── Code Block Card Builder ────────────────────────────────────────
function renderCodeBlockCard(rawCode, rawLang) {
  const normalizedLang = normalizeLang(rawLang);
  const displayLang = getLangDisplayName(normalizedLang);
  const trimmedCode = rawCode.replace(/^\n/, '').replace(/\n$/, '');
  const highlighted = highlightCode(trimmedCode, normalizedLang);
  const langClass = normalizedLang ? `language-${escapeHtml(normalizedLang)}` : 'language-text';

  return `<div class="genai-code-block" data-lang="${escapeHtml(normalizedLang || 'text')}">` +
    `<div class="genai-code-header">` +
      `<span class="genai-code-lang">${escapeHtml(displayLang)}</span>` +
      `<button type="button" class="genai-code-copy-btn" title="Copy code" aria-label="Copy code">` +
        `${COPY_SVG}${CHECK_SVG}<span class="genai-copy-label">Copy</span>` +
      `</button>` +
    `</div>` +
    `<pre class="genai-code-pre"><code class="${langClass}">${highlighted}</code></pre>` +
  `</div>`;
}

// ─── Inline Emphasis Parser (CommonMark-compliant, NO RP classes) ───
function isWhitespaceChar(c) {
  return !c || /\s/.test(c);
}

function isPunctuationChar(c) {
  if (!c) return true;
  try {
    return /[\p{P}\p{S}]/u.test(c);
  } catch {
    return /[!@#$%^&*()\-_+=\[\]{};:'",.<>\/?|~`\\«»“”‘’„]/.test(c);
  }
}

function parseInlineEmphasis(html) {
  const chars = [];
  let i = 0;
  while (i < html.length) {
    if (html[i] === '<') {
      const closeIdx = html.indexOf('>', i);
      if (closeIdx !== -1) {
        i = closeIdx + 1;
        continue;
      }
    }
    if (html.startsWith('@@', i)) {
      const m = html.slice(i).match(/^@@[A-Z0-9_]+@@/);
      if (m) {
        i += m[0].length;
        continue;
      }
    }
    if (html.startsWith('__', i)) {
      const m = html.slice(i).match(/^__[A-Z0-9_]+_PLACEHOLDER_\d+__/);
      if (m) {
        i += m[0].length;
        continue;
      }
    }
    if (html.startsWith('[[', i)) {
      const m = html.slice(i).match(/^\[\[(?:GENAI_TOOL_\d+|THINKING_BLOCK(?:_\d+)?)\]\]/);
      if (m) {
        i += m[0].length;
        continue;
      }
    }
    if (html[i] === '&') {
      const semi = html.indexOf(';', i);
      if (semi !== -1 && semi - i <= 8) {
        const entity = html.slice(i, semi + 1);
        let decoded = entity;
        if (entity === '&amp;') decoded = '&';
        else if (entity === '&lt;') decoded = '<';
        else if (entity === '&gt;') decoded = '>';
        else if (entity === '&quot;') decoded = '"';
        else if (entity === '&#39;') decoded = "'";
        chars.push({ char: decoded, index: i, endIndex: semi });
        i = semi + 1;
        continue;
      }
    }
    chars.push({ char: html[i], index: i, endIndex: i });
    i++;
  }

  const delimiters = [];
  let j = 0;
  while (j < chars.length) {
    const ch = chars[j].char;
    if (ch === '*' || ch === '_') {
      const start = j;
      while (j < chars.length && chars[j].char === ch) {
        j++;
      }
      const length = j - start;
      const prevChar = start > 0 ? chars[start - 1].char : null;
      const nextChar = j < chars.length ? chars[j].char : null;

      const nextWs = isWhitespaceChar(nextChar);
      const prevWs = isWhitespaceChar(prevChar);
      const nextPunct = isPunctuationChar(nextChar);
      const prevPunct = isPunctuationChar(prevChar);

      const leftFlanking = !nextWs && (!nextPunct || prevWs || prevPunct);
      const rightFlanking = !prevWs && (!prevPunct || nextWs || nextPunct);

      // CommonMark: underscores cannot open/close intraword (e.g. foo_bar_baz)
      const canOpen = ch === '_' ? (leftFlanking && (!rightFlanking || prevPunct)) : leftFlanking;
      const canClose = ch === '_' ? (rightFlanking && (!leftFlanking || nextPunct)) : rightFlanking;

      if (length === 1) {
        delimiters.push({
          char: ch,
          type: ch,
          startIndex: chars[start].index,
          endIndex: chars[start].endIndex,
          canOpen,
          canClose,
        });
      } else if (length === 2) {
        delimiters.push({
          char: ch,
          type: ch + ch,
          startIndex: chars[start].index,
          endIndex: chars[start + 1].endIndex,
          canOpen,
          canClose,
        });
      } else if (length >= 3) {
        if (canClose) {
          delimiters.push({
            char: ch,
            type: ch,
            startIndex: chars[start].index,
            endIndex: chars[start].endIndex,
            canOpen,
            canClose,
          });
          delimiters.push({
            char: ch,
            type: ch + ch,
            startIndex: chars[start + 1].index,
            endIndex: chars[start + length - 1].endIndex,
            canOpen,
            canClose,
          });
        } else {
          delimiters.push({
            char: ch,
            type: ch + ch,
            startIndex: chars[start].index,
            endIndex: chars[start + 1].endIndex,
            canOpen,
            canClose,
          });
          delimiters.push({
            char: ch,
            type: ch,
            startIndex: chars[start + 2].index,
            endIndex: chars[start + length - 1].endIndex,
            canOpen,
            canClose,
          });
        }
      }
    } else {
      j++;
    }
  }

  const openers = [];
  const replacements = [];

  for (let dIdx = 0; dIdx < delimiters.length; dIdx++) {
    const delim = delimiters[dIdx];
    let matched = false;

    if (delim.canClose) {
      for (let oIdx = openers.length - 1; oIdx >= 0; oIdx--) {
        const opener = openers[oIdx];
        if (opener.type === delim.type) {
          const isBold = delim.type.length === 2;
          replacements.push({
            start: opener.startIndex,
            end: opener.endIndex,
            text: isBold ? '<strong>' : '<em>',
          });
          replacements.push({
            start: delim.startIndex,
            end: delim.endIndex,
            text: isBold ? '</strong>' : '</em>',
          });
          openers.splice(oIdx);
          matched = true;
          break;
        }
      }
    }

    if (!matched && delim.canOpen) {
      openers.push(delim);
    }
  }

  replacements.sort((a, b) => b.start - a.start);
  let result = html;
  for (const r of replacements) {
    result = result.slice(0, r.start) + r.text + result.slice(r.end + 1);
  }
  return result;
}

// ─── Inline Markdown Renderer ───────────────────────────────────────
function renderInline(rawText) {
  if (!rawText) return '';

  const tokens = [];
  const stash = (html) => {
    const key = `@@GMI_${tokens.length}@@`;
    tokens.push(html);
    return key;
  };

  let text = rawText;

  // 1. Protect app placeholders before escaping/parsing
  text = text.replace(/@@GENAI_INLINE_SUGGEST_PLACEHOLDER_\d+@@|__URL_BADGE_PLACEHOLDER_\d+__|\[\[(?:GENAI_TOOL_\d+|THINKING_BLOCK(?:_\d+)?)\]\]/g, (m) => stash(m));

  // 2. Protect custom image loader [[loader:...]]
  text = text.replace(/\[\[loader:(.*?)\]\]/g, (_, statusStr) => stash(renderLoaderTag(statusStr)));

  // 3. Protect inline code spans (supports single and multi-backtick spans)
  text = text.replace(/(`+)([^\n`][\s\S]*?[^`]?)\1/g, (match, ticks, code) => {
    // Avoid matching empty or malformed backticks
    let inner = code;
    if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim().length > 0) {
      inner = inner.slice(1, -1);
    }
    return stash(`<code>${escapeHtml(inner)}</code>`);
  });

  // 4. Protect Markdown images ![alt](url)
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+(?:\([^)]*\)[^)\s]*)*)\)/g, (_, alt, url) => stash(renderImageTag(alt, url)));

  // 5. Protect inline math: \(...\) and strict $...$ (avoiding currency like $100 or $5-$10)
  text = text.replace(/\\\((.+?)\\\)/g, (_, expr) => stash(`<span class="genai-math-inline">${renderMathHtml(expr)}</span>`));
  text = text.replace(/(^|[^\\$])\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\d)/g, (match, prefix, expr) => {
    // Reject obvious currency / plain numeric strings like "$100" or "$5.00"
    if (/^\d[\d,.\s]*$/.test(expr.trim())) return match;
    // Require at least one math signal (operator, command, superscript/subscript, or single letter variable)
    const looksLikeMath = /[\\^_+=<>*/()]|^[a-zA-Z]$/.test(expr.trim());
    if (!looksLikeMath) return match;
    return `${prefix}${stash(`<span class="genai-math-inline">${renderMathHtml(expr)}</span>`)}`;
  });

  // 6. Protect backslash escapes (e.g. \*, \_, \~, \$, \#, \\)
  text = text.replace(/\\([\\`*_{}\[\]()#+\-.!~|$])/g, (_, ch) => stash(escapeHtml(ch)));

  // 7. Protect Markdown links [label](url "optional title")
  text = text.replace(/\[([^\]]+)\]\(([^)]*?(?:\([^)]*?\)[^)]*?)*)\)/g, (match, label, rawTarget) => {
    let targetUrl = rawTarget.trim();
    let titleAttr = '';
    const titleMatch = targetUrl.match(/^(\S+)\s+(?:"([^"]*)"|'([^']*)')$/);
    if (titleMatch) {
      targetUrl = titleMatch[1];
      const title = titleMatch[2] || titleMatch[3] || '';
      titleAttr = ` title="${escapeHtml(title)}"`;
    }
    if (/^\s*javascript:/i.test(targetUrl)) {
      targetUrl = '#';
    }
    const renderedLabel = renderInline(label);
    return stash(`<a href="${escapeHtml(targetUrl)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${renderedLabel}</a>`);
  });

  // 8. Protect autolinks <https://...>
  text = text.replace(/<(https?:\/\/[^\s<>]+)>/gi, (_, url) => {
    let display = url;
    try {
      display = new URL(url).hostname.replace(/^www\./i, '');
    } catch { /* keep raw url */ }
    return stash(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(display)}</a>`);
  });

  // 9. Escape remaining HTML
  let html = escapeHtml(text);

  // 10. Bare URLs -> clean hostname links
  html = html.replace(/(^|[\s(])(https?:\/\/[^\s<]+)/gi, (match, lead, rawUrl) => {
    const urlMatch = rawUrl.match(/^(.*?)([.,;!?')]*)$/);
    const cleanUrl = urlMatch[1];
    const trailing = urlMatch[2];
    try {
      const decodedUrl = cleanUrl.replace(/&amp;/g, '&');
      const siteName = new URL(decodedUrl).hostname.replace(/^www\./i, '');
      return `${lead}${stash(`<a href="${escapeHtml(decodedUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(siteName)}</a>`)}${trailing}`;
    } catch {
      return match;
    }
  });

  // 11. Strikethrough ~~text~~
  html = html.replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<del>$1</del>');

  // 12. Bold & Italic (*, **, ***, _, __, ___) — pure semantic <strong> & <em>
  html = parseInlineEmphasis(html);

  // 13. Restore stashed tokens (in reverse order in case nested)
  for (let i = tokens.length - 1; i >= 0; i--) {
    html = html.split(`@@GMI_${i}@@`).join(tokens[i]);
  }

  return html;
}

// ─── Table Helpers ──────────────────────────────────────────────────
function parseTableCells(rowStr) {
  let raw = rowStr.trim();
  if (raw.startsWith('|')) raw = raw.slice(1);
  if (raw.endsWith('|') && !raw.endsWith('\\|')) raw = raw.slice(0, -1);

  const cells = [];
  let current = '';
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && !escaped) {
      escaped = true;
    } else if (ch === '|' && !escaped) {
      cells.push(current.trim());
      current = '';
    } else {
      if (escaped && ch !== '|') current += '\\';
      current += ch;
      escaped = false;
    }
  }
  if (escaped) current += '\\';
  cells.push(current.trim());
  return cells;
}

function isTableDelimiterRow(line) {
  const trimmed = line.trim();
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(trimmed) && trimmed.includes('|');
}

function isTableCandidateRow(line) {
  const trimmed = line.trim();
  return trimmed.includes('|') && !trimmed.startsWith('```') && !trimmed.startsWith('~~~');
}

function renderTableCard(headerLine, delimLine, bodyLines) {
  const delims = parseTableCells(delimLine);
  const alignments = delims.map((d) => {
    const s = d.trim();
    if (s.startsWith(':') && s.endsWith(':')) return 'center';
    if (s.endsWith(':')) return 'right';
    return 'left';
  });

  const headers = parseTableCells(headerLine);
  const colCount = Math.max(headers.length, alignments.length);

  let theadHtml = '<thead><tr>';
  for (let c = 0; c < colCount; c++) {
    const align = alignments[c] || 'left';
    theadHtml += `<th style="text-align:${align}">${renderInline(headers[c] || '')}</th>`;
  }
  theadHtml += '</tr></thead>';

  let tbodyHtml = '<tbody>';
  for (const rowLine of bodyLines) {
    const cells = parseTableCells(rowLine);
    tbodyHtml += '<tr>';
    for (let c = 0; c < colCount; c++) {
      const align = alignments[c] || 'left';
      tbodyHtml += `<td style="text-align:${align}">${renderInline(cells[c] !== undefined ? cells[c] : '')}</td>`;
    }
    tbodyHtml += '</tr>';
  }
  tbodyHtml += '</tbody>';

  return `<div class="genai-table-container">` +
    `<div class="genai-table-scroll">` +
      `<table class="genai-table">${theadHtml}${tbodyHtml}</table>` +
    `</div>` +
    `<div class="genai-table-footer">` +
      `<button type="button" class="genai-table-copy-btn" title="Copy table" aria-label="Copy table">` +
        `${COPY_SVG}${CHECK_SVG}<span class="genai-copy-label">Copy</span>` +
      `</button>` +
    `</div>` +
  `</div>`;
}

// ─── Block-Level Parser ─────────────────────────────────────────────
const HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/;
const HR_RE = /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/;
const BLOCKQUOTE_RE = /^[ \t]{0,3}> ?(.*)$/;
const LIST_ITEM_RE = /^([ \t]*)([-*+]|(\d+)\.)[ \t]+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\][ \t]+(.*)$/;
const STANDALONE_MARKER_RE = /^[ \t]*(?:\[\[(?:GENAI_TOOL_\d+|THINKING_BLOCK(?:_\d+)?|loader:.*?)\]\]|@@GENAI_INLINE_SUGGEST_PLACEHOLDER_\d+@@)[ \t]*$/;

function calcIndent(str) {
  let n = 0;
  for (const ch of str) {
    n += ch === '\t' ? 4 : 1;
  }
  return n;
}

function isBlockStart(lines, idx) {
  const line = lines[idx];
  if (line === undefined) return false;
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (FENCE_OPEN_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (BLOCKQUOTE_RE.test(line)) return true;
  if (LIST_ITEM_RE.test(line)) return true;
  if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) return true;
  if (STANDALONE_MARKER_RE.test(line)) return true;
  if (idx + 1 < lines.length && isTableCandidateRow(line) && isTableDelimiterRow(lines[idx + 1])) return true;
  return false;
}

function parseBlocks(lines) {
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Blank line
    if (!trimmed) {
      i++;
      continue;
    }

    // 2. Standalone app markers (tools, thinking blocks, loaders)
    if (STANDALONE_MARKER_RE.test(line)) {
      if (trimmed.startsWith('[[loader:')) {
        const inner = trimmed.slice(9, -2);
        out.push(renderLoaderTag(inner));
      } else {
        out.push(trimmed);
      }
      i++;
      continue;
    }

    // 3. Fenced code block (``` or ~~~), supports unclosed blocks while streaming
    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const fenceChars = fenceMatch[1];
      const fenceChar = fenceChars[0];
      const fenceLen = fenceChars.length;
      const langInfo = (fenceMatch[2] || '').trim().split(/\s+/)[0] || '';
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      const codeLines = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && closeRe.test(lines[i])) {
        i++;
      }
      out.push(renderCodeBlockCard(codeLines.join('\n'), langInfo));
      continue;
    }

    // 4. Display math block ($$ ... $$ or \[ ... \])
    if (trimmed.startsWith('$$')) {
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        const expr = trimmed.slice(2, -2);
        out.push(`<div class="genai-math-block">${renderMathHtml(expr)}</div>`);
        i++;
        continue;
      }
      const mathLines = [];
      const firstRest = trimmed.slice(2);
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (cur.endsWith('$$')) {
          const before = cur.slice(0, -2);
          if (before) mathLines.push(before);
          i++;
          break;
        }
        mathLines.push(lines[i]);
        i++;
      }
      out.push(`<div class="genai-math-block">${renderMathHtml(mathLines.join('\n'))}</div>`);
      continue;
    }

    if (trimmed.startsWith('\\[')) {
      if (trimmed.length > 4 && trimmed.endsWith('\\]')) {
        const expr = trimmed.slice(2, -2);
        out.push(`<div class="genai-math-block">${renderMathHtml(expr)}</div>`);
        i++;
        continue;
      }
      const mathLines = [];
      const firstRest = trimmed.slice(2);
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (cur.endsWith('\\]')) {
          const before = cur.slice(0, -2);
          if (before) mathLines.push(before);
          i++;
          break;
        }
        mathLines.push(lines[i]);
        i++;
      }
      out.push(`<div class="genai-math-block">${renderMathHtml(mathLines.join('\n'))}</div>`);
      continue;
    }

    // 5. ATX Heading (# to ######)
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level}>${renderInline(headingMatch[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    // 6. Horizontal Rule (---, ***, ___)
    if (HR_RE.test(line)) {
      out.push('<hr class="genai-hr">');
      i++;
      continue;
    }

    // 7. Blockquote (> ...) — groups consecutive quote lines & parses nested blocks
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i])) {
        const m = lines[i].match(BLOCKQUOTE_RE);
        quoteLines.push(m[1]);
        i++;
      }
      out.push(`<blockquote>${parseBlocks(quoteLines)}</blockquote>`);
      continue;
    }

    // 8. GFM Table
    if (i + 1 < lines.length && isTableCandidateRow(line) && isTableDelimiterRow(lines[i + 1])) {
      const headerLine = line;
      const delimLine = lines[i + 1];
      i += 2;
      const bodyLines = [];
      while (i < lines.length && lines[i].trim() !== '' && isTableCandidateRow(lines[i]) && !isTableDelimiterRow(lines[i])) {
        bodyLines.push(lines[i]);
        i++;
      }
      out.push(renderTableCard(headerLine, delimLine, bodyLines));
      continue;
    }

    // 9. Lists (nested UL / OL + Task lists + continuation lines)
    if (LIST_ITEM_RE.test(line)) {
      const listHtml = [];
      const stack = []; // { indent, type }

      while (i < lines.length) {
        const curLine = lines[i];
        const m = curLine.match(LIST_ITEM_RE);

        if (m) {
          const indent = calcIndent(m[1]);
          const marker = m[2];
          let itemContent = m[4];
          const type = (marker === '-' || marker === '*' || marker === '+') ? 'ul' : 'ol';
          const startNum = type === 'ol' ? parseInt(m[3], 10) : null;
          const startAttr = (type === 'ol' && !isNaN(startNum) && startNum !== 1) ? ` start="${startNum}"` : '';

          // Collect indented continuation lines belonging to this list item
          const contLines = [itemContent];
          let nextIdx = i + 1;
          while (nextIdx < lines.length) {
            const peek = lines[nextIdx];
            if (peek.trim() === '') break;
            if (LIST_ITEM_RE.test(peek) || FENCE_OPEN_RE.test(peek) || HEADING_RE.test(peek) || HR_RE.test(peek) || BLOCKQUOTE_RE.test(peek)) break;
            if (nextIdx + 1 < lines.length && isTableCandidateRow(peek) && isTableDelimiterRow(lines[nextIdx + 1])) break;
            if (calcIndent(peek.match(/^([ \t]*)/)[1]) >= indent + 2) {
              contLines.push(peek.trim());
              nextIdx++;
            } else {
              break;
            }
          }
          i = nextIdx;

          const joinedItem = contLines.join('\n');
          const taskMatch = joinedItem.match(TASK_PREFIX_RE);
          let liOpen = '<li>';
          let renderedItem = '';

          if (taskMatch) {
            const checked = taskMatch[1].toLowerCase() === 'x';
            liOpen = `<li class="genai-task-item${checked ? ' is-checked' : ''}">`;
            const box = `<span class="genai-task-checkbox${checked ? ' checked' : ''}" aria-hidden="true">${checked ? '✓' : ''}</span>`;
            renderedItem = `${box}<span class="genai-task-text">${taskMatch[2].split('\n').map(renderInline).join('<br>')}</span>`;
          } else {
            renderedItem = contLines.map(renderInline).join('<br>');
          }

          if (stack.length === 0) {
            stack.push({ indent, type });
            listHtml.push(`<${type}${startAttr}>${liOpen}${renderedItem}`);
          } else {
            let top = stack[stack.length - 1];
            if (indent > top.indent) {
              stack.push({ indent, type });
              listHtml.push(`<${type}${startAttr}>${liOpen}${renderedItem}`);
            } else if (indent < top.indent) {
              while (stack.length > 0 && stack[stack.length - 1].indent > indent) {
                const closed = stack.pop();
                listHtml.push(`</li></${closed.type}>`);
              }
              if (stack.length === 0) {
                stack.push({ indent, type });
                listHtml.push(`<${type}${startAttr}>${liOpen}${renderedItem}`);
              } else {
                top = stack[stack.length - 1];
                if (top.type !== type) {
                  stack.pop();
                  listHtml.push(`</li></${top.type}><${type}${startAttr}>${liOpen}${renderedItem}`);
                  stack.push({ indent, type });
                } else {
                  listHtml.push(`</li>${liOpen}${renderedItem}`);
                }
              }
            } else {
              if (top.type !== type) {
                stack.pop();
                listHtml.push(`</li></${top.type}><${type}${startAttr}>${liOpen}${renderedItem}`);
                stack.push({ indent, type });
              } else {
                listHtml.push(`</li>${liOpen}${renderedItem}`);
              }
            }
          }
        } else if (curLine.trim() === '') {
          // Allow blank lines between loose list items if the next non-empty line is also a list item
          let peekIdx = i + 1;
          while (peekIdx < lines.length && lines[peekIdx].trim() === '') peekIdx++;
          if (peekIdx < lines.length && LIST_ITEM_RE.test(lines[peekIdx])) {
            i = peekIdx;
          } else {
            break;
          }
        } else {
          break;
        }
      }

      while (stack.length > 0) {
        const closed = stack.pop();
        listHtml.push(`</li></${closed.type}>`);
      }

      out.push(listHtml.join(''));
      continue;
    }

    // 10. Paragraph (collect lines until blank line or another block element)
    const paraLines = [];
    while (i < lines.length) {
      if (lines[i].trim() === '') break;
      if (paraLines.length > 0 && isBlockStart(lines, i)) break;
      paraLines.push(lines[i]);
      i++;
    }

    if (paraLines.length > 0) {
      const renderedPara = paraLines.map((l) => renderInline(l)).join('<br>');
      // Avoid wrapping standalone image divs inside <p>
      if (/^<div class="(?:generated-image-container|chat-image-loader)/.test(renderedPara.trim()) && renderedPara.trim().endsWith('</div>')) {
        out.push(renderedPara);
      } else {
        out.push(`<p>${renderedPara}</p>`);
      }
    }
  }

  return out.join('\n');
}

// ─── Public API ─────────────────────────────────────────────────────
/**
 * Render Markdown in Gemini Web style specifically for GenAI chat.
 * Does NOT apply roleplay `.text-asterisks` dimming or `.text-quotes` blue styling.
 */
export function renderGenAIMarkdown(text) {
  if (!text) return '';

  // Hide HTML comments (<!-- ... -->) outside code fences / inline code
  let processed = String(text).replace(/\r\n?/g, '\n');
  if (processed.includes('<!--')) {
    const protectedSpans = [];
    processed = processed.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g, (m) => {
      const token = `@@GM_COMMENT_GUARD_${protectedSpans.length}@@`;
      protectedSpans.push(m);
      return token;
    });
    processed = processed.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
    protectedSpans.forEach((span, idx) => {
      processed = processed.split(`@@GM_COMMENT_GUARD_${idx}@@`).join(span);
    });
    processed = processed.replace(/^\s*\n+/, '');
  }

  return parseBlocks(processed.split('\n'));
}

/**
 * Render inline-only Gemini Markdown (useful for inline suggest tags).
 */
export function renderGenAIInlineMarkdown(text) {
  if (!text) return '';
  return renderInline(String(text));
}

/**
 * Copy helper for GenAI code blocks and tables (called via delegated click listener).
 */
export function handleGenAIMarkdownCopyClick(btn) {
  if (!btn) return false;

  let textToCopy = '';
  if (btn.classList.contains('genai-code-copy-btn')) {
    const block = btn.closest('.genai-code-block');
    const codeEl = block?.querySelector('pre code');
    if (!codeEl) return false;
    textToCopy = codeEl.textContent || '';
  } else if (btn.classList.contains('genai-table-copy-btn')) {
    const container = btn.closest('.genai-table-container');
    const table = container?.querySelector('table');
    if (!table) return false;
    const rows = Array.from(table.querySelectorAll('tr')).map((tr) =>
      Array.from(tr.querySelectorAll('th, td'))
        .map((cell) => (cell.textContent || '').replace(/\s+/g, ' ').trim())
        .join('\t')
    );
    textToCopy = rows.join('\n');
  } else {
    return false;
  }

  const markCopied = () => {
    btn.classList.add('is-copied');
    const label = btn.querySelector('.genai-copy-label');
    if (label) {
      if (!btn.dataset.origLabel) btn.dataset.origLabel = label.textContent;
      label.textContent = 'Copied';
    }
    if (btn._copyTimer) clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.classList.remove('is-copied');
      if (label && btn.dataset.origLabel) {
        label.textContent = btn.dataset.origLabel;
      }
      btn._copyTimer = null;
    }, 1800);
  };

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(textToCopy).then(markCopied).catch(() => {
      fallbackCopyText(textToCopy);
      markCopied();
    });
  } else {
    fallbackCopyText(textToCopy);
    markCopied();
  }
  return true;
}

function fallbackCopyText(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch { /* ignore */ }
  ta.remove();
}
