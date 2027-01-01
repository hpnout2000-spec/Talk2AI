/* ════════════════════════════════════════════════════════════════════
   Helpers — Utility functions
   ════════════════════════════════════════════════════════════════════ */

import { settingsStore } from '../services/settings-store.js';

/**
 * Generate a random UUID-like ID
 */
export function generateId() {
  return 'xxxx-xxxx-xxxx'.replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16)
  );
}

/**
 * Unescapes string escape sequences like \n, \r, \t entered in text inputs.
 */
export function unescapeString(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t');
}

/**
 * Format a date string to a friendly relative format (e.g. 'just now', '1m ago', '5m ago', '2h ago', 'yesterday', '3d ago', 'Aug 21')
 */
export function formatTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return '';

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSecs = Math.floor(diffMs / 1000);
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  // If clock skew or sent within the last 45 seconds:
  if (diffSecs < 45) return 'just now';
  if (diffSecs < 90) return '1m ago';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;

  const currentYear = now.getFullYear();
  if (date.getFullYear() === currentYear) {
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Format an exact localized date and time string for tooltips and inspections
 */
export function formatExactTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

/**
 * Update all rendered relative time elements across the application
 */
export function updateAllRelativeTimes() {
  const timeElements = document.querySelectorAll('[data-timestamp]');
  for (let i = 0; i < timeElements.length; i++) {
    const el = timeElements[i];
    const ts = el.dataset.timestamp;
    if (!ts) continue;

    const newTime = formatTime(ts);
    if (newTime && el.textContent !== newTime) {
      el.textContent = newTime;
    }

    const exactTime = formatExactTime(ts);
    if (exactTime && el.getAttribute('data-custom-tooltip') !== exactTime) {
      el.setAttribute('data-custom-tooltip', exactTime);
    }
  }
}

let _relativeTimeInterval = null;

/**
 * Start periodic background updater for timestamps (ticks every 15s)
 */
export function startRelativeTimeUpdater() {
  if (_relativeTimeInterval) return;
  _relativeTimeInterval = setInterval(() => {
    if (!document.hidden) {
      updateAllRelativeTimes();
    }
  }, 15000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      updateAllRelativeTimes();
    }
  });
}


/**
 * Simple Markdown to HTML converter
 * Handles: bold, italic, code blocks, inline code, links, lists, blockquotes
 */
export function renderMarkdown(text) {
  if (!text) return '';

  // Hide HTML comments (<!-- ... -->) from chat display, matching SillyTavern behavior.
  // Code blocks (``` or `) are preserved intact so code examples are not stripped.
  let processedText = text;
  if (processedText.includes('<!--')) {
    const codeBlocks = [];
    processedText = processedText.replace(/(```[\s\S]*?```|`[^`\n]+`)/g, (match) => {
      const token = `__CODE_BLOCK_${codeBlocks.length}__`;
      codeBlocks.push(match);
      return token;
    });

    processedText = processedText.replace(/<!--[\s\S]*?(?:-->|$)/g, '');

    codeBlocks.forEach((code, idx) => {
      processedText = processedText.replace(`__CODE_BLOCK_${idx}__`, code);
    });

    processedText = processedText.replace(/^\s*[\r\n]+/, '');
  }

  let html = escapeHtml(processedText);

  // Custom Image syntax: ![alt](url)
  html = html.replace(/!\[(.*?)\]\((.*?)\)/g, (match, alt, url) => {
    const cleanUrl = url.replace(/&amp;/g, '&');
    const cleanAlt = alt.replace(/<[^>]+>/g, '').replace(/"/g, '&quot;');
    
    const isNhentai = /nhentai\.net/.test(cleanUrl);
    if (isNhentai) {
      return `<div class="generated-image-container nhentai-image-container" style="margin-top: 12px; animation: fadeIn 0.4s ease; min-height: 100px; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.15); border-radius: var(--radius-md);">
        <div class="chat-image-loader genai-image-loader-spinner" style="display: flex; align-items: center; gap: 8px;">
          <div class="genai-working-dots" style="display:flex; gap:3px;"><span></span><span></span><span></span></div>
          <span class="genai-working-text" style="font-size: var(--text-xs); font-style: italic; margin-left: 4px; color: var(--text-secondary);">Loading gallery image...</span>
        </div>
        <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-nhentai-src="${cleanUrl}" alt="${cleanAlt}" style="display: none; max-width: 360px; width: 100%; height: auto; border-radius: var(--radius-md); box-shadow: var(--shadow-md); border: 1px solid var(--border-light); cursor: pointer;" onclick="if(window.openLightbox){window.openLightbox(this.src)}else{window.open(this.src,'_blank')}" onload="if(!this.dataset.loaded){ this.dataset.loaded='1'; if(window.loadNhentaiImage){ window.loadNhentaiImage(this); } }">
      </div>`;
    }

    return `<div class="generated-image-container" style="margin-top: 12px; animation: fadeIn 0.4s ease;"><img src="${cleanUrl}" alt="${cleanAlt}" style="max-width: 360px; width: 100%; height: auto; border-radius: var(--radius-md); box-shadow: var(--shadow-md); display: block; border: 1px solid var(--border-light); cursor: pointer;" onclick="if(window.openLightbox){window.openLightbox(this.src)}else{window.open(this.src,'_blank')}" onload="if(window.scrollToBottom){window.scrollToBottom()}"></div>`;
  });

  // Custom Image Loader syntax: [[loader:status1|status2|...]]
  html = html.replace(/\[\[loader:(.*?)\]\]/g, (match, statusStr) => {
    const statuses = statusStr.split('|').map(s => s.trim()).filter(Boolean);
    let loaderHeaderHtml = '';
    
    if (statuses.length === 1) {
      loaderHeaderHtml = `<div style="display: flex; align-items: center; gap: 8px;">
        <div class="genai-working-dots" style="display:flex; gap:3px;"><span></span><span></span><span></span></div>
        <span class="genai-working-text" style="font-size: var(--text-xs); font-style: italic; margin-left: 4px;">${statuses[0]}</span>
      </div>`;
    } else {
      // Multi-status loader
      const spans = statuses.map((s, i) => `<span class="chat-image-loader-status ${i === 0 ? 'active' : ''}">${s}</span>`).join('');
      loaderHeaderHtml = `<div class="multi-status-loader" data-statuses-count="${statuses.length}" style="display: flex; align-items: center; gap: 8px;">
        <div class="genai-working-dots" style="display:flex; gap:3px;"><span></span><span></span><span></span></div>
        <div class="chat-image-loader-statuses" style="margin-left: 4px;">
          ${spans}
        </div>
        <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" onload="if(!this.dataset.inited && window.initStatusRotation){this.dataset.inited='1'; window.initStatusRotation(this.parentElement);}" style="display:none;">
      </div>`;
    }

    return `<div class="chat-image-loader" style="margin-top: 12px; display: flex; flex-direction: column; gap: 8px; animation: fadeIn 0.3s ease;">
      ${loaderHeaderHtml}
      <div class="live-preview-container hidden" style="position: relative; max-width: 360px; width: 100%; border-radius: var(--radius-md); overflow: hidden; border: 1px solid var(--border-light); background: rgba(0,0,0,0.15);">
        <img class="live-preview-img" style="width: 100%; height: auto; filter: blur(8px); transition: filter 1s ease, transform 0.5s ease; display: block;">
      </div>
    </div>`;
  });

  // Code blocks (```...```)
  html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    return `<pre><code class="language-${lang}">${code.trim()}</code></pre>`;
  });

  // Extract code blocks (pre-formatted HTML) to protect them from parsing
  const codeBlocks = [];
  html = html.replace(/<pre>[\s\S]*?<\/pre>/g, (match) => {
    const placeholder = `__CODE_BLOCK_PLACEHOLDER_${codeBlocks.length}__`;
    codeBlocks.push(match);
    return placeholder;
  });

  // Extract inline code blocks to protect them from parsing
  const inlineCodeBlocks = [];
  html = html.replace(/`([^`]+)`/g, (match, code) => {
    const placeholder = `__INLINE_CODE_PLACEHOLDER_${inlineCodeBlocks.length}__`;
    inlineCodeBlocks.push(`<code>${code}</code>`);
    return placeholder;
  });

  // Headings (#, ##, ###, ####, #####, ######)
  html = html.replace(/^###### (.+)$/gm, '<h6>$1</h6>');
  html = html.replace(/^##### (.+)$/gm, '<h5>$1</h5>');
  html = html.replace(/^#### (.+)$/gm, '<h4>$1</h4>');
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');

  // Horizontal rules (***, ---, ___)
  html = html.replace(/^[ \t]*(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})\r?$/gm, '<hr>');

  // Blockquotes (> ...)
  html = html.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');

  // Table parser
  const lines = html.split('\n');
  const resultLines = [];
  let inTable = false;
  let alignments = [];
  let tableColCount = 0;

  // Helper to split a table row into cell strings respecting escaped pipes
  const parseTableCells = (rowStr) => {
    let raw = rowStr.trim();
    if (raw.startsWith('|')) raw = raw.substring(1);
    if (raw.endsWith('|')) raw = raw.substring(0, raw.length - 1);

    const cells = [];
    let current = '';
    let escaped = false;
    for (let i = 0; i < raw.length; i++) {
      const char = raw[i];
      if (char === '\\' && !escaped) {
        escaped = true;
        current += char;
      } else if (char === '|' && !escaped) {
        cells.push(current.trim());
        current = '';
      } else {
        current += char;
        escaped = false;
      }
    }
    cells.push(current.trim());
    return cells;
  };

  const isDelimiterRow = (rowStr) => {
    const trimmed = rowStr.trim();
    return /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/.test(trimmed) && trimmed.includes('-');
  };

  const isPossibleTableRow = (rowStr) => {
    const trimmed = rowStr.trim();
    return trimmed.includes('|');
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    
    if (!inTable) {
      const nextLine = lines[i + 1] ? lines[i + 1].trim() : '';
      if (isPossibleTableRow(line) && isDelimiterRow(nextLine)) {
        inTable = true;
        const delims = parseTableCells(nextLine);
        alignments = delims.map(d => {
          if (d.startsWith(':') && d.endsWith(':')) return 'center';
          if (d.endsWith(':')) return 'right';
          return 'left';
        });

        const headers = parseTableCells(line);
        tableColCount = Math.max(headers.length, alignments.length);

        let headerHtml = '<table><thead><tr>';
        for (let colIdx = 0; colIdx < tableColCount; colIdx++) {
          const align = alignments[colIdx] || 'left';
          const text = headers[colIdx] || '';
          headerHtml += `<th style="text-align:${align}">${text}</th>`;
        }
        headerHtml += '</tr></thead><tbody>';
        resultLines.push(headerHtml);
        i++; // skip delimiter row
      } else {
        resultLines.push(lines[i]);
      }
    } else {
      if (isPossibleTableRow(line) && !isDelimiterRow(line)) {
        const cells = parseTableCells(line);
        let rowHtml = '<tr>';
        for (let colIdx = 0; colIdx < tableColCount; colIdx++) {
          const align = alignments[colIdx] || 'left';
          const cellContent = cells[colIdx] !== undefined ? cells[colIdx] : '';
          rowHtml += `<td style="text-align:${align}">${cellContent}</td>`;
        }
        rowHtml += '</tr>';
        resultLines.push(rowHtml);
      } else {
        inTable = false;
        resultLines.push('</tbody></table>');
        resultLines.push(lines[i]);
      }
    }
  }

  if (inTable) {
    resultLines.push('</tbody></table>');
  }

  html = resultLines.join('\n');

  // Multi-level list parser (unordered and ordered lists)
  const listLines = html.split('\n');
  const resultListLines = [];
  const listStack = []; // stores { indent: number, type: 'ul' | 'ol' }
  const listItemRegex = /^(\s*)([-*+]|(?:\d+\.))\s+(.*)$/;

  for (let i = 0; i < listLines.length; i++) {
    const line = listLines[i];
    const match = line.match(listItemRegex);
    
    if (match) {
      const indentStr = match[1];
      const marker = match[2];
      const content = match[3];
      
      // Calculate indent level (count spaces, treat tab as 4 spaces)
      let indent = 0;
      for (let char of indentStr) {
        if (char === '\t') indent += 4;
        else if (char === ' ') indent += 1;
      }
      
      const type = (marker === '-' || marker === '*' || marker === '+') ? 'ul' : 'ol';
      const startNum = type === 'ol' ? parseInt(marker, 10) : null;
      const startAttr = (type === 'ol' && !isNaN(startNum) && startNum !== 1) ? ` start="${startNum}"` : '';
      
      if (listStack.length === 0) {
        listStack.push({ indent, type });
        resultListLines.push(`<${type}${startAttr}><li>${content}`);
      } else {
        let top = listStack[listStack.length - 1];
        if (indent > top.indent) {
          listStack.push({ indent, type });
          resultListLines.push(`<${type}${startAttr}><li>${content}`);
        } else if (indent < top.indent) {
          while (listStack.length > 0 && listStack[listStack.length - 1].indent > indent) {
            const closed = listStack.pop();
            resultListLines.push(`</li></${closed.type}>`);
          }
          
          if (listStack.length === 0) {
            listStack.push({ indent, type });
            resultListLines.push(`<${type}${startAttr}><li>${content}`);
          } else {
            top = listStack[listStack.length - 1];
            if (top.type !== type) {
              listStack.pop();
              resultListLines.push(`</li></${top.type}><${type}${startAttr}><li>${content}`);
              listStack.push({ indent, type });
            } else {
              resultListLines.push(`</li><li>${content}`);
            }
          }
        } else {
          if (top.type !== type) {
            listStack.pop();
            resultListLines.push(`</li></${top.type}><${type}${startAttr}><li>${content}`);
            listStack.push({ indent, type });
          } else {
            resultListLines.push(`</li><li>${content}`);
          }
        }
      }
    } else {
      let shouldClose = true;
      if (line.trim() === '') {
        let nextNonEmpty = null;
        for (let j = i + 1; j < listLines.length; j++) {
          if (listLines[j].trim() !== '') {
            nextNonEmpty = listLines[j];
            break;
          }
        }
        if (nextNonEmpty && listItemRegex.test(nextNonEmpty)) {
          shouldClose = false;
        }
      }

      if (shouldClose) {
        while (listStack.length > 0) {
          const closed = listStack.pop();
          resultListLines.push(`</li></${closed.type}>`);
        }
      }
      resultListLines.push(line);
    }
  }
  
  while (listStack.length > 0) {
    const closed = listStack.pop();
    resultListLines.push(`</li></${closed.type}>`);
  }
  
  html = resultListLines.join('\n');

  // Standard Markdown links: [text](url)
  // We use a regex that supports balanced parentheses in the URL: ([^)]*?(?:\([^)]*?\)[^)]*?)*)
  const linkUrls = [];
  html = html.replace(/\[(.*?)\]\(([^)]*?(?:\([^)]*?\)[^)]*?)*)\)/g, (match, text, url) => {
    let targetUrl = url.trim();
    // Support titles in quotes, including quotes already replaced by quotes span helper
    const titleMatch = targetUrl.match(/^([^\s]+)\s+(?:<span class="text-quotes">"([^"]*)"<\/span>|&quot;([^"]*)&quot;|"([^"]*)"|'([^']*)')$/);
    let titleAttr = '';
    if (titleMatch) {
      targetUrl = titleMatch[1];
      const title = titleMatch[2] || titleMatch[3] || titleMatch[4] || titleMatch[5] || '';
      titleAttr = ` title="${escapeHtml(title)}"`;
    }
    let cleanUrl = targetUrl.replace(/&amp;/g, '&');
    if (/^\s*javascript:/i.test(cleanUrl)) {
      cleanUrl = '#';
    }
    const urlPlaceholder = `__LINK_URL_PLACEHOLDER_${linkUrls.length}__`;
    linkUrls.push(cleanUrl);
    return `<a href="${urlPlaceholder}" target="_blank"${titleAttr}>${text}</a>`;
  });

  // Raw URLs formatting (converting to 🌐 hostname links)
  html = html.replace(/(<[^>]+>)|(https?:\/\/[^\s<]+)/gi, (match, tag, url) => {
    if (tag) return tag;
    const urlMatch = url.match(/^(.*?)([.,;!?')]*)$/);
    const cleanUrl = urlMatch[1];
    const trailing = urlMatch[2];
    try {
      const urlObj = new URL(cleanUrl.replace(/&amp;/g, '&'));
      const siteName = urlObj.hostname.replace(/^www\./i, '');
      const urlPlaceholder = `__LINK_URL_PLACEHOLDER_${linkUrls.length}__`;
      linkUrls.push(cleanUrl.replace(/&amp;/g, '&'));
      return `<a href="${urlPlaceholder}" target="_blank">${siteName}</a>${trailing}`;
    } catch (e) {
      return match;
    }
  });

  // Dialogue Quotes parsing (handles nested quotes, typographical quotes, and whitespace/punctuation context)
  html = formatDialogueQuotes(html);

  // Bold and Italic parsing using custom flanking rules (CommonMark compliant)
  html = (() => {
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
      if (html.startsWith('__', i)) {
        const match = html.substring(i).match(/^__[A-Z0-9_]+_PLACEHOLDER_\d+__/);
        if (match) {
          i += match[0].length;
          continue;
        }
      }
      chars.push({ char: html[i], index: i });
      i++;
    }

    const delimiters = [];
    let j = 0;
    while (j < chars.length) {
      if (chars[j].char === '*') {
        const start = j;
        while (j < chars.length && chars[j].char === '*') {
          j++;
        }
        const length = j - start;
        
        const prevChar = start > 0 ? chars[start - 1].char : null;
        const nextChar = j < chars.length ? chars[j].char : null;
        
        const isWhitespace = (c) => !c || /\s/.test(c);
        const isPunctuation = (c) => {
          if (!c) return true;
          try {
            return /[\p{P}\p{S}]/u.test(c);
          } catch (e) {
            return /[\!\@\#\$\%\^\&\*\(\)\-\_\+\=\[\]\{\}\;\:\'\"\,\.\<\>\/\?\|\~\`\\⟫⟪«»“”‘’]/.test(c);
          }
        };
        
        const nextIsWhitespace = isWhitespace(nextChar);
        const prevIsWhitespace = isWhitespace(prevChar);
        const nextIsPunctuation = isPunctuation(nextChar);
        const prevIsPunctuation = isPunctuation(prevChar);
        
        const leftFlanking = !nextIsWhitespace && (!nextIsPunctuation || (nextIsPunctuation && (prevIsWhitespace || prevIsPunctuation)));
        const rightFlanking = !prevIsWhitespace && (!prevIsPunctuation || (prevIsPunctuation && (nextIsWhitespace || nextIsPunctuation)));
        
        const canOpen = leftFlanking;
        const canClose = rightFlanking;
        
        if (length === 1) {
          delimiters.push({
            type: '*',
            startIndex: chars[start].index,
            endIndex: chars[start].index,
            canOpen,
            canClose
          });
        } else if (length === 2) {
          delimiters.push({
            type: '**',
            startIndex: chars[start].index,
            endIndex: chars[start + 1].index,
            canOpen,
            canClose
          });
        } else if (length >= 3) {
          if (canClose) {
            delimiters.push({
              type: '*',
              startIndex: chars[start].index,
              endIndex: chars[start].index,
              canOpen,
              canClose
            });
            delimiters.push({
              type: '**',
              startIndex: chars[start + 1].index,
              endIndex: chars[start + length - 1].index,
              canOpen,
              canClose
            });
          } else {
            delimiters.push({
              type: '**',
              startIndex: chars[start].index,
              endIndex: chars[start + 1].index,
              canOpen,
              canClose
            });
            delimiters.push({
              type: '*',
              startIndex: chars[start + 2].index,
              endIndex: chars[start + length - 1].index,
              canOpen,
              canClose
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
            const openTag = delim.type === '**' ? '<strong class="text-asterisks">' : '<span class="text-asterisks">';
            const closeTag = delim.type === '**' ? '</strong>' : '</span>';
            replacements.push({
              start: opener.startIndex,
              end: opener.endIndex,
              text: openTag
            });
            replacements.push({
              start: delim.startIndex,
              end: delim.endIndex,
              text: closeTag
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
      result = result.substring(0, r.start) + r.text + result.substring(r.end + 1);
    }
    
    return result;
  })();

  // Group lines into paragraphs and block elements
  const processedLines = html.split('\n');
  const finalBlocks = [];
  let inParagraph = false;
  let currentParagraph = [];

  const blockTags = /^(?:<table|<thead|<tbody|<tr|<th|<td|<\/table|<\/thead>|<\/tbody>|<\/tr>|<\/th>|<\/td>|<pre|<code|<\/pre>|<\/code>|<ul|<ol|<li|<\/ul>|<\/ol>|<\/li>|<blockquote>|<\/blockquote>|<h3>|<hr)/;

  for (let i = 0; i < processedLines.length; i++) {
    const line = processedLines[i];
    const trimmed = line.trim();

    if (trimmed === '') {
      if (inParagraph) {
        finalBlocks.push(`<p>${currentParagraph.join('<br>')}</p>`);
        currentParagraph = [];
        inParagraph = false;
      }
    } else if (blockTags.test(trimmed) || trimmed.startsWith('__CODE_BLOCK_PLACEHOLDER_')) {
      if (inParagraph) {
        finalBlocks.push(`<p>${currentParagraph.join('<br>')}</p>`);
        currentParagraph = [];
        inParagraph = false;
      }
      finalBlocks.push(line);
    } else {
      if (!inParagraph) {
        inParagraph = true;
      }
      currentParagraph.push(line);
    }
  }

  if (inParagraph) {
    finalBlocks.push(`<p>${currentParagraph.join('<br>')}</p>`);
  }

  html = finalBlocks.join('\n');

  // Clean up all newlines inside and around list/table tags to keep them compact
  html = html.replace(/(<\/?(?:ul|ol|li|table|thead|tbody|tr|th|td)>)\n+/g, '$1');
  html = html.replace(/\n+(<\/?(?:ul|ol|li|table|thead|tbody|tr|th|td)>)/g, '$1');

  // Restore link URLs
  for (let i = 0; i < linkUrls.length; i++) {
    html = html.split(`__LINK_URL_PLACEHOLDER_${i}__`).join(linkUrls[i]);
  }

  // Restore inline code blocks
  for (let i = 0; i < inlineCodeBlocks.length; i++) {
    html = html.split(`__INLINE_CODE_PLACEHOLDER_${i}__`).join(inlineCodeBlocks[i]);
  }

  // Restore code blocks
  for (let i = 0; i < codeBlocks.length; i++) {
    html = html.split(`__CODE_BLOCK_PLACEHOLDER_${i}__`).join(codeBlocks[i]);
  }

  return html;
}

/**
 * Format direct speech and dialogue quotes with proper nesting and whitespace/punctuation context.
 * Correctly pairs outer and inner quotes, preserving quote characters (", «», “”, „“).
 */
export function formatDialogueQuotes(html) {
  if (!html) return '';

  const isWhitespace = (c) => !c || /\s/.test(c);
  const isPunctuation = (c) => {
    if (!c) return true;
    try {
      return /[\p{P}\p{S}]/u.test(c);
    } catch (e) {
      return /[!@#$%^&*()\-_+=\[\]{};:'",.<>\/?|~`\\⟫⟪«»“”‘’„]/.test(c);
    }
  };

  const proseTokens = [];
  let i = 0;
  while (i < html.length) {
    if (html[i] === '<') {
      const closeIdx = html.indexOf('>', i);
      if (closeIdx !== -1) {
        i = closeIdx + 1;
        continue;
      }
    }
    if (html.startsWith('__', i)) {
      const match = html.substring(i).match(/^__[A-Z0-9_]+_PLACEHOLDER_\d+__/);
      if (match) {
        i += match[0].length;
        continue;
      }
    }

    if (html.startsWith('&quot;', i)) {
      proseTokens.push({ char: '"', isQuote: true, quoteType: 'neutral', rawChar: '"', htmlStart: i, htmlEnd: i + 6 });
      i += 6;
      continue;
    }
    if (html.startsWith('&amp;quot;', i)) {
      proseTokens.push({ char: '"', isQuote: true, quoteType: 'neutral', rawChar: '"', htmlStart: i, htmlEnd: i + 10 });
      i += 10;
      continue;
    }
    if (html[i] === '«') {
      proseTokens.push({ char: '«', isQuote: true, quoteType: 'open_guillemet', rawChar: '«', htmlStart: i, htmlEnd: i + 1 });
      i++;
      continue;
    }
    if (html[i] === '»') {
      proseTokens.push({ char: '»', isQuote: true, quoteType: 'close_guillemet', rawChar: '»', htmlStart: i, htmlEnd: i + 1 });
      i++;
      continue;
    }
    if (html[i] === '“') {
      proseTokens.push({ char: '“', isQuote: true, quoteType: 'curly_double_left', rawChar: '“', htmlStart: i, htmlEnd: i + 1 });
      i++;
      continue;
    }
    if (html[i] === '”') {
      proseTokens.push({ char: '”', isQuote: true, quoteType: 'curly_double_right', rawChar: '”', htmlStart: i, htmlEnd: i + 1 });
      i++;
      continue;
    }
    if (html[i] === '„') {
      proseTokens.push({ char: '„', isQuote: true, quoteType: 'open_low9', rawChar: '„', htmlStart: i, htmlEnd: i + 1 });
      i++;
      continue;
    }
    if (html[i] === '"') {
      proseTokens.push({ char: '"', isQuote: true, quoteType: 'neutral', rawChar: '"', htmlStart: i, htmlEnd: i + 1 });
      i++;
      continue;
    }

    if (html.startsWith('&amp;', i)) {
      proseTokens.push({ char: '&', isQuote: false, htmlStart: i, htmlEnd: i + 5 });
      i += 5;
    } else if (html.startsWith('&lt;', i)) {
      proseTokens.push({ char: '<', isQuote: false, htmlStart: i, htmlEnd: i + 4 });
      i += 4;
    } else if (html.startsWith('&gt;', i)) {
      proseTokens.push({ char: '>', isQuote: false, htmlStart: i, htmlEnd: i + 4 });
      i += 4;
    } else if (html.startsWith('&#39;', i)) {
      proseTokens.push({ char: "'", isQuote: false, htmlStart: i, htmlEnd: i + 5 });
      i += 5;
    } else if (html.startsWith('&nbsp;', i)) {
      proseTokens.push({ char: ' ', isQuote: false, htmlStart: i, htmlEnd: i + 6 });
      i += 6;
    } else {
      proseTokens.push({ char: html[i], isQuote: false, htmlStart: i, htmlEnd: i + 1 });
      i++;
    }
  }

  const openStack = [];
  const matchedPairs = [];

  for (let tIdx = 0; tIdx < proseTokens.length; tIdx++) {
    const token = proseTokens[tIdx];
    if (!token.isQuote) continue;

    const prevChar = tIdx > 0 ? proseTokens[tIdx - 1].char : null;
    const nextChar = tIdx < proseTokens.length - 1 ? proseTokens[tIdx + 1].char : null;

    const nextIsWhitespace = isWhitespace(nextChar);
    const prevIsWhitespace = isWhitespace(prevChar);
    const nextIsPunctuation = isPunctuation(nextChar);
    const prevIsPunctuation = isPunctuation(prevChar);

    const leftFlanking = !nextIsWhitespace && (!nextIsPunctuation || (nextIsPunctuation && (prevIsWhitespace || prevIsPunctuation)));
    const rightFlanking = !prevIsWhitespace && (!prevIsPunctuation || (prevIsPunctuation && (nextIsWhitespace || nextIsPunctuation)));

    let canOpen = false;
    let canClose = false;

    if (token.quoteType === 'open_guillemet' || token.quoteType === 'open_low9') {
      canOpen = true;
      canClose = false;
    } else if (token.quoteType === 'close_guillemet' || token.quoteType === 'curly_double_right') {
      canOpen = false;
      canClose = true;
    } else if (token.quoteType === 'curly_double_left') {
      // In Russian/German „...“ the “ is a closing quote, while in English “... ” it's opening.
      // We respect flanking boundaries:
      canOpen = leftFlanking;
      canClose = rightFlanking;
      if (!canOpen && !canClose) canOpen = true;
    } else {
      canOpen = leftFlanking;
      canClose = rightFlanking;
    }

    if (canClose && openStack.length > 0) {
      let matchIdx = -1;
      for (let sIdx = openStack.length - 1; sIdx >= 0; sIdx--) {
        const opener = openStack[sIdx];
        if (token.quoteType === 'close_guillemet') {
          if (opener.quoteType === 'open_guillemet' || opener.quoteType === 'neutral') {
            matchIdx = sIdx;
            break;
          }
        } else if (token.quoteType === 'curly_double_right' || token.quoteType === 'curly_double_left') {
          if (opener.quoteType === 'curly_double_left' || opener.quoteType === 'open_low9' || opener.quoteType === 'neutral') {
            matchIdx = sIdx;
            break;
          }
        } else {
          matchIdx = sIdx;
          break;
        }
      }

      if (matchIdx !== -1) {
        const opener = openStack.splice(matchIdx, 1)[0];
        matchedPairs.push({
          open: opener,
          close: token,
          level: openStack.length
        });
      } else if (canOpen) {
        openStack.push(token);
      }
    } else if (canOpen) {
      openStack.push(token);
    }
  }

  const replacements = [];
  for (const pair of matchedPairs) {
    const openQuoteChar = pair.open.rawChar;
    const closeQuoteChar = pair.close.rawChar;

    replacements.push({
      start: pair.open.htmlStart,
      end: pair.open.htmlEnd,
      text: `<span class="text-quotes">${openQuoteChar}`
    });
    replacements.push({
      start: pair.close.htmlStart,
      end: pair.close.htmlEnd,
      text: `${closeQuoteChar}</span>`
    });
  }

  replacements.sort((a, b) => b.start - a.start);

  let result = html;
  for (const r of replacements) {
    result = result.substring(0, r.start) + r.text + result.substring(r.end);
  }

  return result;
}

/**
 * Escape HTML special characters
 */
export function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalizeReasoningTag = (tag) => (typeof tag === 'string' ? unescapeString(tag).trim() : '');

const DEFAULT_THINKING_OPEN_PATTERN = '<\\|?\\s*channel\\s*\\|?>?\\s*thought|<\\|?\\s*think(?:ing)?\\s*\\|?>|<\\|?\\s*thought\\s*\\|?>|<\\|?\\s*reasoning\\s*\\|?>|\\[THINK(?:ING)?\\]|\\[REASONING\\]';
const DEFAULT_THINKING_CLOSE_PATTERN = '<\\/\\s*think(?:ing)?\\s*>|<\\/\\s*thought\\s*>|<\\/\\s*reasoning\\s*>|<\\|?\\s*\\/?\\s*channel\\s*\\|?>|<channel\\|?>|<\\|?\\s*\\/+\\s*think(?:ing)?\\s*\\|?>|<\\|?\\s*\\/+\\s*thought\\s*\\|?>|<\\|end_of_thought\\|?>|<\\|thought_end\\|?>|\\[\\/think(?:ing)?\\]|\\[\\/reasoning\\]|\\[THINKING_END\\]';

function buildThinkingPatterns(customOpen = null, customClose = null) {
  const normOpen = normalizeReasoningTag(customOpen);
  const normClose = normalizeReasoningTag(customClose);
  const openPattern = normOpen ? `${escapeRegExp(normOpen)}|${DEFAULT_THINKING_OPEN_PATTERN}` : DEFAULT_THINKING_OPEN_PATTERN;
  const closePattern = normClose ? `${escapeRegExp(normClose)}|${DEFAULT_THINKING_CLOSE_PATTERN}` : DEFAULT_THINKING_CLOSE_PATTERN;
  return { normOpen, normClose, openPattern, closePattern };
}

/**
 * Checks whether text contains any default or configured custom thinking tag.
 */
export function hasInlineThinkingTag(text, customOpen = null, customClose = null) {
  if (typeof text !== 'string' || !text) return false;
  const { openPattern, closePattern } = buildThinkingPatterns(customOpen, customClose);
  return new RegExp(`(?:${openPattern}|${closePattern})`, 'i').test(text);
}

/**
 * Parse thinking blocks from response
 * Returns { thinking: string|null, content: string }
 */
export function parseThinking(text, customOpen = null, customClose = null) {
  if (typeof text !== 'string') return { thinking: null, content: '' };

  const { openPattern, closePattern } = buildThinkingPatterns(customOpen, customClose);

  const thinkRegex = new RegExp(`(?:${openPattern})([\\s\\S]*?)(?:${closePattern})`, 'i');
  const match = text.match(thinkRegex);
  const cleanOpenRegex = new RegExp(`^(?:${openPattern})\\s*`, 'gi');
  const cleanCloseRegex = new RegExp(`^(?:${closePattern})\\s*`, 'gi');

  if (match) {
    let thinking = match[1] ? match[1].trim() : '';
    thinking = thinking.replace(cleanOpenRegex, '').trim();
    let content = text.replace(thinkRegex, '').trim();
    content = content.replace(cleanOpenRegex, '').replace(cleanCloseRegex, '').trim();
    return { thinking, content };
  }

  // If no closing tag was found, but text starts with an open tag (allowing leading whitespace):
  const startMatch = text.match(new RegExp(`^\\s*(?:${openPattern})\\s*`, 'i'));
  if (startMatch) {
    const remainder = text.substring(startMatch[0].length);
    const endMatch = remainder.match(new RegExp(closePattern, 'i'));
    if (endMatch) {
      let thinking = remainder.substring(0, endMatch.index).replace(cleanOpenRegex, '').trim();
      let content = remainder.substring(endMatch.index + endMatch[0].length).replace(cleanOpenRegex, '').replace(cleanCloseRegex, '').trim();
      return { thinking, content };
    }
    let thinking = remainder.replace(cleanOpenRegex, '').trim();
    return { thinking, content: '' };
  }

  // If text starts with a close tag (e.g. prefill was added on server):
  const closeMatch = text.match(new RegExp(`^\\s*(?:${closePattern})\\s*`, 'i'));
  if (closeMatch) {
    const content = text.substring(closeMatch[0].length).replace(cleanOpenRegex, '').replace(cleanCloseRegex, '').trim();
    return { thinking: '', content };
  }

  // If text has an orphan close tag somewhere (thinking without open tag):
  const orphanCloseMatch = text.match(new RegExp(closePattern, 'i'));
  if (orphanCloseMatch && orphanCloseMatch.index !== undefined) {
    const thinking = text.substring(0, orphanCloseMatch.index).replace(cleanOpenRegex, '').trim();
    const content = text.substring(orphanCloseMatch.index + orphanCloseMatch[0].length).replace(cleanOpenRegex, '').replace(cleanCloseRegex, '').trim();
    return { thinking, content };
  }

  return { thinking: null, content: text };
}

/**
 * Strips any unclosed leading thinking tags, channel markers, or prefills from the beginning of the response text.
 */
export function stripLeadingThinkingTags(text, customOpen = null, customClose = null) {
  if (typeof text !== 'string' || !text) return '';
  let clean = text.trimStart();

  const { normOpen, normClose, openPattern, closePattern } = buildThinkingPatterns(customOpen, customClose);

  // 1. If text starts with a full thinking block (custom or default) with close tag, strip it
  const fullBlockRegex = new RegExp(`^(?:${openPattern})[\\s\\S]*?(?:${closePattern})\\s*`, 'i');
  clean = clean.replace(fullBlockRegex, '');

  // 2. Strip custom open tag if specified (unescaped, case-insensitive)
  if (normOpen) {
    clean = clean.replace(new RegExp(`^${escapeRegExp(normOpen)}\\s*`, 'i'), '');
  }

  // 3. Strip only the opening standard thinking/channel tag at the very beginning of the text
  const openTagPattern = /^(?:<\|?\s*channel\s*\|?>?\s*thought|<\|?\s*(?:think|thought|reasoning)(?:ing)?\s*\|?>|<thought>|<reasoning>|\[THINK(?:ING)?\]|\[REASONING\])\s*/i;
  clean = clean.replace(openTagPattern, '');

  // 4. Strip known prefill sentences at the start
  clean = clean.replace(/^Okay,\s*let\s*me\s*think\s*really\s*quickly\s*from\s*a\s*first-person\s*perspective\.?\s*/i, '');

  // 5. Strip any leading custom or default closing tags / channel keywords left over at the start
  if (normClose) {
    clean = clean.replace(new RegExp(`^\\s*${escapeRegExp(normClose)}\\s*`, 'i'), '');
  }
  clean = clean.replace(/^\s*(?:<channel\|?>|<\|channel\|?>|<\|\/channel\|?>|<\/?(?:think|thought|reasoning)(?:ing)?>|<\|?\/?(?:think|thought|reasoning)\|?>|\[\/?(?:THINK(?:ING)?|REASONING)(?:_END)?\])\s*/i, '');
  clean = clean.replace(/^\s*(?:final_response|commentary|call)\b\s*/i, '');

  return clean.trimStart();
}

/**
 * Merges assistant prefill with separate delta.reasoning_content and delta.content streams
 * so an unclosed thinking prefill stays inside `thinking` instead of leaking into `content`.
 */
export function mergePrefillWithReasoning(prefill, reasoningText, modelContent, customOpen = null, customClose = null) {
  const safePrefill = typeof prefill === 'string' ? prefill : '';
  const safeReasoning = typeof reasoningText === 'string' ? reasoningText : '';
  const safeModelContent = typeof modelContent === 'string' ? modelContent : '';

  if (!safePrefill) {
    return {
      thinking: safeReasoning,
      content: stripLeadingThinkingTags(safeModelContent, customOpen, customClose)
    };
  }

  const prefillParsed = parseStreamThinking(safePrefill, customOpen, customClose);
  const cleanModelContent = stripLeadingThinkingTags(safeModelContent, customOpen, customClose);

  // Prefill opens a thinking block without closing it (e.g. "[THINK]\nLet me think...")
  if (prefillParsed.isInThinking) {
    const prefillThinking = (prefillParsed.thinking || '').replace(/^\s+/, '');
    const prefillNorm = prefillThinking.trim();
    const thinking = (prefillNorm && safeReasoning.trimStart().startsWith(prefillNorm))
      ? safeReasoning
      : (prefillThinking + safeReasoning);
    return {
      thinking,
      content: (prefillParsed.content ? prefillParsed.content.trimStart() : '') + cleanModelContent
    };
  }

  // Prefill contains a complete (closed) thinking block (e.g. "[THINK]...[/THINK]\nSure, ")
  if (prefillParsed.thinkingStartIdx !== -1) {
    const prefillThinking = (prefillParsed.thinking || '').trim();
    const thinking = (prefillThinking && !safeReasoning.trimStart().startsWith(prefillThinking))
      ? (safeReasoning ? `${prefillThinking}\n\n${safeReasoning}` : prefillThinking)
      : safeReasoning;
    const prefillAnswer = prefillParsed.rawContent ? prefillParsed.rawContent.replace(/^\s+/, '') : '';
    return {
      thinking,
      content: prefillAnswer + cleanModelContent
    };
  }

  // Plain prefill with no thinking tags
  return {
    thinking: safeReasoning,
    content: safePrefill + cleanModelContent
  };
}

/**
 * Extract clean snippets/short phrases from streaming thinking text
 */
export function extractThinkingSnippets(text) {
  if (typeof text !== 'string' || !text) return [];
  
  let cleanText = text
    .replace(/(?:<\|?\s*channel\s*\|?>?\s*thought|<\|?\s*think(?:ing)?\s*\|?>|<thought>|<reasoning>|\[THINK(?:ING)?\]|\[REASONING\])/gi, '')
    .replace(/(?:<\/s*think(?:ing)?\s*>|<\/s*thought\s*>|<\/s*reasoning\s*>|<\|?\s*\/?\s*channel\s*\|?>|<\|?\s*\/\s*think\s*\|?>|<\/thought>|<\/reasoning>|\[\/think(?:ing)?\]|\[\/reasoning\]|\[THINKING_END\])/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`]*`/g, '')
    .replace(/[*#_\[\]\(\)]/g, ' ')
    .replace(/\s+/g, ' ');
    
  const phrases = cleanText.split(/[.\n;!?]+/).map(p => p.trim()).filter(p => p.length >= 3);
  return phrases.map(p => p.length > 35 ? p.substring(0, 35) + '...' : p);
}

/**
 * Parse thinking block progress during streaming
 */
export function parseStreamThinking(text, customOpen = null, customClose = null) {
  if (typeof text !== 'string') return { thinking: '', content: '', rawContent: '', isInThinking: false, thinkingStartIdx: -1, thinkingEndIdx: -1 };

  const { openPattern, closePattern } = buildThinkingPatterns(customOpen, customClose);
  const startMatch = text.match(new RegExp(openPattern, 'i'));

  const cleanOpenRegex = new RegExp(`^(?:${openPattern})\\s*`, 'gi');
  const cleanCloseRegex = new RegExp(`^(?:${closePattern})\\s*`, 'gi');

  if (!startMatch) {
    // Check if there is an orphan close tag (prefilled on server without open tag in stream):
    const closeMatch = text.match(new RegExp(closePattern, 'i'));
    if (closeMatch) {
      const endIdx = closeMatch.index;
      const thinkEnd = closeMatch[0];
      const thinking = text.substring(0, endIdx).replace(cleanOpenRegex, '').trim();
      const rawContent = text.substring(endIdx + thinkEnd.length);
      const content = rawContent.trim().replace(cleanOpenRegex, '').replace(cleanCloseRegex, '');
      return { thinking, content, rawContent, isInThinking: false, thinkingStartIdx: 0, thinkingEndIdx: endIdx + thinkEnd.length };
    }
    return { thinking: '', content: text, rawContent: text, isInThinking: false, thinkingStartIdx: -1, thinkingEndIdx: -1 };
  }

  const startIdx = startMatch.index;
  const thinkStart = startMatch[0];
  const afterStart = startIdx + thinkStart.length;

  const endMatch = text.substring(afterStart).match(new RegExp(closePattern, 'i'));

  if (!endMatch) {
    let thinking = text.substring(afterStart);
    thinking = thinking.replace(cleanOpenRegex, '');
    let content = text.substring(0, startIdx);
    content = content.replace(cleanOpenRegex, '');
    return { thinking, content, rawContent: content, isInThinking: true, thinkingStartIdx: startIdx, thinkingEndIdx: -1 };
  } else {
    const endIdx = afterStart + endMatch.index;
    const thinkEnd = endMatch[0];
    let thinking = text.substring(afterStart, endIdx);
    thinking = thinking.replace(cleanOpenRegex, '').trim();
    const rawContent = text.substring(0, startIdx) + text.substring(endIdx + thinkEnd.length);
    let content = rawContent.trim().replace(cleanOpenRegex, '').replace(cleanCloseRegex, '');
    return { thinking, content, rawContent, isInThinking: false, thinkingStartIdx: startIdx, thinkingEndIdx: endIdx + thinkEnd.length };
  }
}

/**
 * Check if the thinking text represents a system budget exceeded message
 */
export function isBudgetExceededMessage(text) {
  if (typeof text !== 'string') return false;
  const clean = text.trim().toLowerCase();
  if (!clean) return false;

  // Exact or containing matches for known warnings
  if (clean.includes('reasoning budget exceeded') || 
      clean.includes('time to respond now.')) {
    return true;
  }

  // Prefix matching to prevent UI flicker while streaming these warnings
  // Only match prefixes of length >= 2 to avoid blocking real short thoughts like "("
  if (clean.length >= 2) {
    const patterns = [
      "(reasoning budget exceeded)",
      "(reasoning budget exceeded)\ntime to respond now.",
      "(reasoning budget exceeded) time to respond now.",
      "reasoning budget exceeded",
      "reasoning budget exceeded\ntime to respond now.",
      "reasoning budget exceeded time to respond now."
    ];
    for (const p of patterns) {
      if (p.startsWith(clean)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Generate thinking block HTML structure
 */
export function createThinkingBlockHTML(thinkingText, isActive, isGLM = false, thinkingTime = 0, reasoningEffortSetting = null, maxTokens = null, cognitiveState = '', promptProgress = null, elementId = 'genai-thinking-snippets') {
  const settings = settingsStore.get() || {};
  const effort = reasoningEffortSetting || settings.reasoning_effort || 'high';

  if (isBudgetExceededMessage(thinkingText)) {
    return '';
  }

  const { openPattern } = buildThinkingPatterns(settings.reasoning_tag_open);
  const cleanOpenRegex = new RegExp(`^(?:${openPattern})\\s*`, 'gi');

  let cleanThinking = (thinkingText || '').replace(cleanOpenRegex, '').trim();
  if (!cleanThinking && !isActive) {
    return '';
  }

  if (isGLM) {
    if (isActive) {
      const escapedThoughts = escapeHtml(cleanThinking);
      return `<div class="thinking-inline thinking-inline-active system-timeline-item"><glm-thinking-snippets thoughts="${escapedThoughts}"></glm-thinking-snippets></div>`;
    }
    const sections = parseGLMThinkingSections(cleanThinking);
    const timeText = thinkingTime > 0 ? `Thought for ${thinkingTime} seconds` : 'Thought finished';
    
    const sectionsHtml = sections.map((sec) => {
      const hasContent = sec.content.length > 0;
      const escapedTitle = escapeHtml(sec.title);
      const formattedContent = renderMarkdown(sec.content);
      
      if (hasContent) {
        return `<div class="glm-nested-item">
                  <div class="glm-nested-toggle" onclick="this.closest('.glm-nested-item').classList.toggle('glm-nested-expanded')">
                    <span class="glm-nested-title">${sec.number}. ${escapedTitle}</span>
                  </div>
                  <div class="glm-nested-content">${formattedContent}</div>
                </div>`;
      } else {
        return `<div class="glm-nested-item no-content">
                  <div class="glm-nested-toggle">
                    <span class="glm-nested-title">${sec.number}. ${escapedTitle}</span>
                  </div>
                </div>`;
      }
    }).join('\n');

    return `<div class="thinking-inline glm-thinking-expanded-container system-timeline-item">
              <div class="glm-thinking-toggle" onclick="this.closest('.glm-thinking-expanded-container').classList.toggle('glm-thinking-expanded')">
                <span class="thinking-done-text">${timeText}</span>
              </div>
              <div class="glm-thinking-content">
                <div class="glm-nested-accordion">${sectionsHtml}</div>
              </div>
            </div>`;
  }

  if (isActive) {
    const escapedThoughts = escapeHtml(cleanThinking);
    const mTokens = maxTokens || settings.max_tokens || settings.genai_max_tokens || 2048;
    const cogAttr = cognitiveState ? ` cognitive-state="${escapeHtml(cognitiveState)}"` : '';
    const progressAttr = promptProgress ? ` prompt-progress="${escapeHtml(typeof promptProgress === 'object' ? JSON.stringify(promptProgress) : String(promptProgress))}"` : '';
    const idAttr = elementId ? ` id="${escapeHtml(elementId)}"` : '';
    return `<div class="thinking-inline thinking-inline-active system-timeline-item"><div class="thinking-inline-header"><thinking-snippets${idAttr} thoughts="${escapedThoughts}" effort="${effort}" max-tokens="${mTokens}"${cogAttr}${progressAttr}></thinking-snippets></div></div>`;
  }
  let doneText = '';
  if (thinkingTime >= 5) {
    doneText = `Thought for ${thinkingTime}s`;
  } else {
    doneText = `thought for a few seconds.`;
  }
  return '<div class="thinking-inline system-timeline-item"><div class="thinking-inline-header thinking-toggle-header" onclick="event.stopPropagation(); this.closest(\'.thinking-inline\').classList.toggle(\'thinking-expanded\')"><span class="thinking-done-text">' + escapeHtml(doneText) + '</span></div><div class="thinking-inline-content">' + escapeHtml(cleanThinking).replace(/\n/g, '<br>') + '</div></div>';
}

/**
 * ThinkingSnippets Custom Element representing dynamic snippets from thinking stream
 */
class ThinkingSnippets extends HTMLElement {
  constructor() {
    super();
    this.isExpanded = false;
    this.hasThoughts = false;
    this.userHasScrolledUp = false;
    this._isScrolling = false;
    this._scrollRafId = null;
    this._lastScrollTop = 0;
    this._cognitiveState = 'none';
    this._initTime = Date.now();
    this._isPrefilling = false;
    this._latestPromptProgress = null;
    this._prefillTimer = null;
  }

  static get observedAttributes() {
    return ['thoughts', 'effort', 'max-tokens', 'cognitive-state', 'prompt-progress'];
  }

  connectedCallback() {
    if (!this.isInitialized) {
      this.isInitialized = true;
      this.buildDOM();
    }

    const initialThoughts = this.getAttribute('thoughts') || '';
    if (initialThoughts) {
      this.updateProgress(initialThoughts);
    } else {
      this.adjustBubbleWidth();
    }
    const initialCognitive = this.getAttribute('cognitive-state') || '';
    if (initialCognitive) {
      this.setCognitiveState(initialCognitive);
    }
    const initialPromptProgress = this.getAttribute('prompt-progress');
    if (initialPromptProgress) {
      try {
        const parsed = initialPromptProgress.startsWith('{') ? JSON.parse(initialPromptProgress) : initialPromptProgress;
        this.setPromptProgress(parsed);
      } catch (e) {
        this.setPromptProgress(initialPromptProgress);
      }
    }
  }

  buildDOM() {
    this.style.display = 'block';

    // Create the main header block
    this.header = document.createElement('div');
    this.header.className = this.hasThoughts 
      ? 'thinking-preview-header is-thinking' 
      : (this._isPrefilling ? 'thinking-preview-header is-prefilling' : 'thinking-preview-header is-processing');

    // Fluid text cross-fade container (exits right, enters left)
    this.textContainer = document.createElement('div');
    this.textContainer.className = 'thinking-text-container';

    this.processingSpan = document.createElement('span');
    this.processingSpan.className = 'thinking-snippet-layer thinking-label-processing';
    this.processingSpan.textContent = 'Processing...';

    this.prefillSpan = document.createElement('span');
    this.prefillSpan.className = 'thinking-snippet-layer thinking-label-prefill';
    this.prefillSpan.textContent = '';

    this.thinkingSpan = document.createElement('span');
    this.thinkingSpan.className = 'thinking-snippet-layer thinking-label-thinking';
    this.thinkingSpan.textContent = 'Thinking...';

    this.textContainer.appendChild(this.processingSpan);
    this.textContainer.appendChild(this.prefillSpan);
    this.textContainer.appendChild(this.thinkingSpan);

    this.workingSpan = document.createElement('span');
    this.workingSpan.className = 'thinking-snippet-layer thinking-label-working';
    this.workingSpan.textContent = 'Working...';

    this.recallingSpan = document.createElement('span');
    this.recallingSpan.className = 'thinking-snippet-layer thinking-label-recalling';
    this.recallingSpan.textContent = 'Searching memories...';

    this.rememberingSpan = document.createElement('span');
    this.rememberingSpan.className = 'thinking-snippet-layer thinking-label-remembering';
    this.rememberingSpan.textContent = 'Remembering...';

    this.textContainer.appendChild(this.workingSpan);
    this.textContainer.appendChild(this.recallingSpan);
    this.textContainer.appendChild(this.rememberingSpan);
    this.header.appendChild(this.textContainer);

    // Progress bar container
    this.progressContainer = document.createElement('div');
    this.progressContainer.className = 'thinking-progress-container';

    this.progressBar = document.createElement('div');
    this.progressBar.className = 'thinking-progress-bar';
    this.progressContainer.appendChild(this.progressBar);

    this.header.appendChild(this.progressContainer);

    // Expanded view container
    this.expandedView = document.createElement('div');
    this.expandedView.className = 'thinking-expanded-view';

    this.appendChild(this.header);
    this.appendChild(this.expandedView);

    this.userHasScrolledUp = false;
    this._isScrolling = false;
    this._scrollRafId = null;
    this._lastScrollTop = 0;

    const cancelProgrammatic = () => {
      this.userHasScrolledUp = true;
      this._isScrolling = false;
      if (this._scrollRafId) {
        cancelAnimationFrame(this._scrollRafId);
        this._scrollRafId = null;
      }
    };

    this.expandedView.addEventListener('wheel', (e) => {
      if (e.deltaY < 0) {
        cancelProgrammatic();
      } else if (e.deltaY > 0) {
        const dist = this.expandedView.scrollHeight - this.expandedView.scrollTop - this.expandedView.clientHeight;
        if (dist <= 8) {
          this.userHasScrolledUp = false;
        }
      }
    }, { passive: true });

    let touchStartY = 0;
    this.expandedView.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length > 0) {
        touchStartY = e.touches[0].clientY;
      }
    }, { passive: true });

    this.expandedView.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches.length > 0) {
        const currentY = e.touches[0].clientY;
        const deltaY = currentY - touchStartY;
        if (deltaY > 2) {
          cancelProgrammatic();
        } else if (deltaY < -2) {
          const dist = this.expandedView.scrollHeight - this.expandedView.scrollTop - this.expandedView.clientHeight;
          if (dist <= 8) {
            this.userHasScrolledUp = false;
          }
        }
      }
    }, { passive: true });

    this.expandedView.addEventListener('scroll', () => {
      const current = this.expandedView.scrollTop;
      const dist = this.expandedView.scrollHeight - current - this.expandedView.clientHeight;

      if (this._isScrolling) {
        this._lastScrollTop = current;
        return;
      }

      if (current < this._lastScrollTop - 0.5) {
        cancelProgrammatic();
      } else if (current > this._lastScrollTop + 0.5 && dist <= 8) {
        this.userHasScrolledUp = false;
      }

      this._lastScrollTop = current;
    }, { passive: true });

    // Interactive click: only expand if thoughts exist
    this.header.addEventListener('click', () => {
      if (!this.hasThoughts) return;
      this.isExpanded = !this.isExpanded;
      this.header.classList.toggle('expanded', this.isExpanded);
      this.expandedView.classList.toggle('expanded', this.isExpanded);

      const bubble = this.getBubble();
      if (this.isExpanded) {
        if (bubble) {
           bubble.style.width = '100%';
           bubble.style.maxWidth = '100%';
        }
        this.userHasScrolledUp = false;
        requestAnimationFrame(() => {
          if (!this.expandedView) return;
          this.expandedView.scrollTop = this.expandedView.scrollHeight;
          this._lastScrollTop = this.expandedView.scrollTop;
        });
      } else {
        if (bubble) {
           bubble.style.maxWidth = '';
           if (!bubble.classList.contains('thinking-only')) {
             bubble.style.width = '';
             bubble.style.minHeight = '';
             bubble.style.height = '';
           }
        }
        this.adjustBubbleWidth();
      }
    });
  }

  setPromptProgress(data) {
    if (!data || this.hasThoughts) return;

    let processed = 0;
    let total = 0;

    if (typeof data === 'object') {
      processed = data.processed ?? data.current ?? 0;
      total = data.total ?? data.max ?? 0;
    } else if (typeof data === 'string') {
      const parts = data.split('/');
      if (parts.length === 2) {
        processed = parseInt(parts[0].replace(/,/g, '').trim(), 10) || 0;
        total = parseInt(parts[1].replace(/,/g, '').trim(), 10) || 0;
      }
    }

    if (!total || total <= 0) return;

    this._latestPromptProgress = { processed, total };

    const elapsed = Date.now() - (this._initTime || 0);

    if (this._isPrefilling || elapsed >= 5000) {
      this._applyPromptProgress(this._latestPromptProgress);
    } else if (!this._prefillTimer) {
      const remainingDelay = Math.max(0, 5000 - elapsed);
      this._prefillTimer = setTimeout(() => {
        this._prefillTimer = null;
        if (!this.hasThoughts && this._latestPromptProgress) {
          this._applyPromptProgress(this._latestPromptProgress);
        }
      }, remainingDelay);
    }
  }

  _applyPromptProgress(progress) {
    if (!progress || this.hasThoughts) return;

    this._isPrefilling = true;

    if (this.header) {
      this.header.classList.remove('is-processing');
      this.header.classList.add('is-prefilling');
    }

    const { processed, total } = progress;
    const formatted = `${Number(processed).toLocaleString()} / ${Number(total).toLocaleString()}`;

    if (this.prefillSpan) {
      this.prefillSpan.textContent = formatted;
    }

    if (this.progressBar && total > 0) {
      const pct = Math.min(100, Math.max(0, (processed / total) * 100));
      this.progressBar.style.width = `${pct}%`;
    }

    this.adjustBubbleWidth();
  }

  setCognitiveState(state) {
    const next = state || 'none';
    this._cognitiveState = next;
    if (!this.header) return;

    this.header.classList.remove('is-recalling', 'is-remembering', 'is-working');

    if (next === 'recalling') {
      this.header.classList.add('is-recalling');
    } else if (next === 'remembering') {
      this.header.classList.add('is-remembering');
    } else if (next === 'working') {
      this.header.classList.add('is-working');
    } else if (next === 'thinking') {
      this.transformToThinking();
    } else if (next === 'processing') {
      this.hasThoughts = false;
      this._isPrefilling = false;
      if (this._prefillTimer) {
        clearTimeout(this._prefillTimer);
        this._prefillTimer = null;
      }
      this.header.classList.add('is-processing');
      this.header.classList.remove('is-thinking', 'is-prefilling');
    } else {
      if (this.hasThoughts) {
        this.header.classList.add('is-thinking');
        this.header.classList.remove('is-processing', 'is-prefilling');
      } else if (this._isPrefilling) {
        this.header.classList.add('is-prefilling');
        this.header.classList.remove('is-processing', 'is-thinking');
      } else {
        this.header.classList.add('is-processing');
        this.header.classList.remove('is-thinking', 'is-prefilling');
      }
    }
    this.adjustBubbleWidth();
  }

  transformToThinking() {
    if (this._prefillTimer) {
      clearTimeout(this._prefillTimer);
      this._prefillTimer = null;
    }
    this._isPrefilling = false;

    if (this.hasThoughts) return;
    this.hasThoughts = true;

    if (this.header) {
      this.header.classList.remove('is-processing', 'is-prefilling');
      this.header.classList.add('is-thinking');
    }
    this.adjustBubbleWidth();
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if ((name === 'thoughts' || name === 'effort' || name === 'max-tokens') && newValue !== oldValue) {
      this.updateProgress(this.getAttribute('thoughts') || '');
    }
    if (name === 'cognitive-state' && newValue !== oldValue) {
      this.setCognitiveState(newValue);
    }
    if (name === 'prompt-progress' && newValue !== oldValue && newValue) {
      try {
        const parsed = typeof newValue === 'string' && newValue.startsWith('{') ? JSON.parse(newValue) : newValue;
        this.setPromptProgress(parsed);
      } catch (e) {
        this.setPromptProgress(newValue);
      }
    }
  }

  smoothScrollToBottom() {
    if (this.userHasScrolledUp || !this.isExpanded || !this.expandedView) return;

    if (this._isScrolling) return;
    this._isScrolling = true;

    const step = () => {
      if (this.userHasScrolledUp || !this.isExpanded || !this.expandedView) {
        this._isScrolling = false;
        this._scrollRafId = null;
        return;
      }
      const target = this.expandedView.scrollHeight - this.expandedView.clientHeight;
      if (target <= 0) {
        this._isScrolling = false;
        this._scrollRafId = null;
        return;
      }
      const current = this.expandedView.scrollTop;
      const diff = target - current;

      if (diff > 1) {
        this.expandedView.scrollTop = current + Math.max(1, diff * 0.25);
        this._lastScrollTop = this.expandedView.scrollTop;
        this._scrollRafId = requestAnimationFrame(step);
      } else {
        this.expandedView.scrollTop = target;
        this._lastScrollTop = target;
        this._isScrolling = false;
        this._scrollRafId = null;
      }
    };
    this._scrollRafId = requestAnimationFrame(step);
  }

  updateProgress(thoughtsText) {
    if (!thoughtsText) return;
    
    // Morph from Working to Thinking if not done yet
    this.transformToThinking();

    // Update expanded text (unescape and format)
    if (this.expandedView) {
      this.expandedView.innerHTML = escapeHtml(thoughtsText).replace(/\n/g, '<br>');
    }

    // Calculate progress with accurate token estimation:
    // Cyrillic (Russian) in modern BPE tokenizers averages ~2.1 chars/token.
    // Latin / English / code averages ~3.4 chars/token.
    const cyrillicMatches = thoughtsText.match(/[а-яА-ЯёЁ]/g);
    const cyrillicCount = cyrillicMatches ? cyrillicMatches.length : 0;
    const isMainlyCyrillic = (cyrillicCount / thoughtsText.length) > 0.25;
    const charsPerToken = isMainlyCyrillic ? 2.1 : 3.4;
    const estimatedTokens = Math.max(1, thoughtsText.length / charsPerToken);
    
    const effortMap = { 'none': 0, 'minimal': 0.1, 'low': 0.2, 'medium': 0.5, 'high': 0.8, 'max': 1.0 };
    const rawEffort = (this.getAttribute('effort') || 'medium').toLowerCase();
    const parsedFloat = parseFloat(rawEffort);
    const effortRatio = !isNaN(parsedFloat) && parsedFloat >= 0 && parsedFloat <= 1 
      ? parsedFloat 
      : (effortMap[rawEffort] !== undefined ? effortMap[rawEffort] : 0.5);
    
    const maxTokens = parseInt(this.getAttribute('max-tokens') || '2048', 10);
    const maxReasoningTokens = maxTokens * effortRatio;

    let progress = 0;
    if (maxReasoningTokens > 0) {
      progress = (estimatedTokens / maxReasoningTokens) * 100;
      if (progress > 98) progress = 98; // Cap at 98% until finished
    }
    
    if (this.progressBar) {
      this.progressBar.style.width = `${progress}%`;
    }
    
    if (this.isExpanded) {
      this.smoothScrollToBottom();
    }
  }

  getBubble() {
    return this.closest('.genai-step-bubble') || this.closest('.genai-msg-bubble') || this.closest('.message-content');
  }

  disconnectedCallback() {
    if (this._prefillTimer) {
      clearTimeout(this._prefillTimer);
      this._prefillTimer = null;
    }
    const bubble = this.getBubble();
    if (bubble && !bubble.classList.contains('thinking-only')) {
      bubble.style.width = '';
      bubble.style.minHeight = '';
      bubble.style.height = '';
    }
  }

  adjustBubbleWidth() {
    const run = (retry) => {
      const bubble = this.getBubble();
      if (!bubble) return;
      if (!bubble.classList.contains('thinking-only')) {
        bubble.style.width = '';
        bubble.style.minHeight = '';
        bubble.style.height = '';
        return;
      }
      if (this.isExpanded) return;
      
      const isCog = this._cognitiveState === 'recalling' || this._cognitiveState === 'remembering' || this._cognitiveState === 'working';
      const isPrefill = this._isPrefilling && !this.hasThoughts && !isCog;
      const activeLayer = (this._cognitiveState === 'recalling')
        ? (this.recallingSpan || this.querySelector('.thinking-label-recalling'))
        : (this._cognitiveState === 'remembering')
        ? (this.rememberingSpan || this.querySelector('.thinking-label-remembering'))
        : (this._cognitiveState === 'working')
        ? (this.workingSpan || this.querySelector('.thinking-label-working'))
        : (this.hasThoughts 
            ? (this.thinkingSpan || this.querySelector('.thinking-label-thinking'))
            : (isPrefill
                ? (this.prefillSpan || this.querySelector('.thinking-label-prefill'))
                : (this.processingSpan || this.querySelector('.thinking-label-processing'))));

      if (!activeLayer) return;

      const layerWidth = activeLayer.offsetWidth || (isCog ? (this._cognitiveState === 'working' ? 95 : 135) : (this.hasThoughts ? 85 : (isPrefill ? 105 : 80)));
      if (layerWidth === 0 && !this.hasThoughts && !isCog) {
        if (retry < 4) requestAnimationFrame(() => run(retry + 1));
        return;
      }

      const style = window.getComputedStyle(bubble);
      const padH = (parseFloat(style.paddingLeft) || 14) + (parseFloat(style.paddingRight) || 14);
      const borderH = (parseFloat(style.borderLeftWidth) || 1) + (parseFloat(style.borderRightWidth) || 1);
      
      // Ensure there's a min-width to accommodate text cleanly
      const minW = isCog 
        ? (this._cognitiveState === 'recalling' ? 180 : (this._cognitiveState === 'remembering' ? 155 : 140))
        : (this.hasThoughts ? 140 : (isPrefill ? 120 : 110));
      const targetWidth = Math.max(layerWidth + padH + borderH + (isCog ? (this._cognitiveState === 'working' ? 20 : 24) : (this.hasThoughts ? 20 : (isPrefill ? 20 : 10))), minW);
      
      bubble.style.width = targetWidth + 'px';
    };
    requestAnimationFrame(() => run(0));
  }
}

if (!customElements.get('thinking-snippets')) {
  customElements.define('thinking-snippets', ThinkingSnippets);
}

/**
 * Auto-resize a textarea to fit content
 */
export function autoResizeTextarea(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = Math.min(textarea.scrollHeight, 150) + 'px';
}

/**
 * Debounce a function
 */
export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/**
 * Read file as base64 data URL
 */
export function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/**
 * Wraps words in text nodes with span.word-blur or span.word-reveal for streaming animations
 */
export function wrapWordsInSpans(htmlString, useNewAnimation = false, revealedWordsCount = 0, streamingSpeed = 45) {
  if (!htmlString) return '';
  const parts = htmlString.split(/(<[^>]+>)/g);
  let wordIndex = 0;
  let charIndex = 0;
  let inSkipTag = false;
  let inTableTag = false;
  let inSkipBlock = false;
  let skipBlockTag = '';
  let skipBlockDepth = 0;
  const limit = useNewAnimation ? (revealedWordsCount + 10) : Infinity;
  const tagStack = [];

  const processedParts = parts.map(part => {
    if (part.startsWith('<')) { 
      const lower = part.toLowerCase();
      const isClosing = lower.startsWith('</');
      const tagMatch = lower.match(/^<\/?([a-z0-9]+)/i);
      const tagName = tagMatch ? tagMatch[1] : '';

      // If we are beyond the limit, only allow closing tags for tags that were actually opened
      if (useNewAnimation && charIndex >= limit) {
        if (isClosing && tagStack.length > 0 && tagStack[tagStack.length - 1] === tagName) {
          tagStack.pop();
          return part;
        }
        return '';
      }

      if (!isClosing && !lower.endsWith('/>') && tagName && !['br', 'hr', 'img', 'input', 'meta', 'link'].includes(tagName)) {
        tagStack.push(tagName);
      } else if (isClosing && tagStack.length > 0 && tagStack[tagStack.length - 1] === tagName) {
        tagStack.pop();
      }
      
      if (lower.startsWith('<pre') || lower.startsWith('<code')) inSkipTag = true;
      if (lower.startsWith('</pre') || lower.startsWith('</code')) inSkipTag = false;
      if (lower.startsWith('<table')) inTableTag = true;
      if (lower.startsWith('</table')) inTableTag = false;
      
      const isSkipContainer = (
        lower.includes('genai-master-workflow') ||
        lower.includes('genai-workflow-') ||
        lower.includes('genai-collapsible-step') ||
        lower.includes('genai-tool-step') ||
        lower.includes('genai-step-') ||
        lower.includes('thinking-inline') ||
        lower.includes('thinking-snippets') ||
        lower.includes('glm-thinking-snippets') ||
        lower.includes('genai-tool-capsule') ||
        lower.includes('genai-inline-tool') ||
        lower.includes('genai-system-group') ||
        lower.includes('system-timeline-item') ||
        lower.includes('genai-tool-slot') ||
        lower.includes('genai-action-badge') ||
        lower.includes('imagered-milestone-msg') ||
        lower.includes('generated-image-container') ||
        lower.includes('chat-image-loader') ||
        lower.includes('inline-suggestion-btn-container') ||
        lower.includes('inline-suggestion-buttons-row') ||
        lower.includes('genai-breathing-spacer') ||
        lower.includes('live-preview-container') ||
        lower.includes('continuation-option-btn') ||
        lower.includes('genai-code-block') ||
        lower.includes('genai-table-container') ||
        lower.includes('genai-math-block') ||
        lower.includes('genai-math-inline') ||
        lower.includes('genai-task-checkbox')
      );

      if (!inSkipBlock && !isClosing && isSkipContainer && tagName) {
        inSkipBlock = true;
        skipBlockTag = tagName;
        skipBlockDepth = 1;
      } else if (inSkipBlock) {
        if (lower.startsWith('<' + skipBlockTag)) {
          skipBlockDepth++;
        } else if (lower.startsWith('</' + skipBlockTag)) {
          skipBlockDepth--;
          if (skipBlockDepth <= 0) {
            inSkipBlock = false;
          }
        }
      }
      return part;
    }
    if (inSkipTag || inTableTag || inSkipBlock) return part;
    
    if (!part.trim()) {
      charIndex += part.length;
      return part;
    }
    
    return part.split(/(\s+)/).map(w => {
      if (!w) return '';
      if (/^\s+$/.test(w)) {
        charIndex += w.length;
        return w;
      }
      
      const charStart = charIndex;
      const charLen = w.length;
      charIndex += charLen;
      
      // If the word starts beyond the limit, don't render it
      if (useNewAnimation && charStart >= limit) {
        return '';
      }
      
      if (useNewAnimation) {
        // Here, revealedWordsCount represents the revealed characters count
        const isRevealed = charStart < revealedWordsCount;
        const clazz = isRevealed ? 'word-reveal revealed' : 'word-reveal';
        return `<span class="${clazz}" data-word-index="${wordIndex++}" style="--char-start: ${charStart}ch; --char-len: ${charLen}ch;">${w}</span>`;
      } else {
        const isRevealed = wordIndex < revealedWordsCount;
        const duration = Math.round(w.length * (1000 / (streamingSpeed || 45)));
        const clazz = isRevealed ? 'word-blur revealed' : 'word-blur';
        return `<span class="${clazz}" data-word-index="${wordIndex++}" style="--dur: ${duration}ms">${w}</span>`;
      }
    }).join('');
  });

  // Safely close any tags left open before the limit
  if (useNewAnimation && charIndex >= limit) {
    while (tagStack.length > 0) {
      const unclosed = tagStack.pop();
      processedParts.push(`</${unclosed}>`);
    }
  }

  wrapWordsInSpans.lastTotalChars = charIndex;
  return processedParts.join('');
}

/**
 * Injects a streaming cursor span safely before the last closing HTML tag
 */
export function injectCursor(html) {
  const cursorHtml = '<span class="streaming-cursor"></span>';
  if (html.includes('</')) {
    // Replaces the continuous sequence of closing tags at the very end of the string.
    // The cursor is inserted BEFORE all these closing tags.
    return html.replace(/(<\/[a-z0-9]+>\s*)+$/i, (match) => cursorHtml + match);
  }
  return html + cursorHtml;
}


export function extractGLMThinkingSnippets(text) {
  if (typeof text !== 'string' || !text) return [];
  const lines = text.split('\n');
  const snippets = [];
  for (let line of lines) {
    line = line.trim();
    const match = line.match(/^\d+\.\s*(.*)/);
    if (match) {
      let snippetText = match[1].replace(/[*_~`]/g, '').trim();
      if (snippetText.endsWith(':')) {
        snippetText = snippetText.slice(0, -1) + '.';
      }
      if (snippetText) snippets.push(snippetText);
    }
  }
  return snippets;
}

export function parseGLMThinkingSections(thinkingText) {
  if (!thinkingText) return [];
  
  const lines = thinkingText.split('\n');
  const sections = [];
  let currentSection = null;
  
  for (let line of lines) {
    const trimmed = line.trim();
    const match = trimmed.match(/^(\d+)\.\s*(.*)/);
    
    if (match) {
      if (currentSection) {
        sections.push(currentSection);
      }
      
      let rawTitle = match[2];
      let initialContent = '';
      const colonIdx = rawTitle.indexOf(': ');
      if (colonIdx !== -1) {
        initialContent = rawTitle.substring(colonIdx + 2).trim();
        rawTitle = rawTitle.substring(0, colonIdx).trim();
      }
      
      let title = rawTitle.replace(/[*_~`]/g, '').trim();
      if (title.endsWith(':')) {
        title = title.slice(0, -1) + '.';
      }
      
      currentSection = {
        number: match[1],
        title: title,
        contentLines: []
      };
      
      if (initialContent) {
        currentSection.contentLines.push(initialContent);
      }
    } else {
      if (currentSection) {
        currentSection.contentLines.push(line);
      }
    }
  }
  
  if (currentSection) {
    sections.push(currentSection);
  }
  
  return sections.map(sec => {
    let rawContent = sec.contentLines.join('\n').trim();
    return {
      number: sec.number,
      title: sec.title,
      content: rawContent
    };
  });
}

export function parseGLMThinking(text) {
  if (typeof text !== 'string' || !text) {
    return { thinking: '', content: '', isInThinking: false };
  }
  
  const lines = text.split('\n');
  const thinkingLines = [];
  const contentLines = [];
  let inContent = false;
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    
    if (inContent) {
      contentLines.push(line);
      continue;
    }
    
    const isNumbered = /^\d+\.\s/.test(trimmed);
    
    if (isNumbered) {
      thinkingLines.push(line);
    } else if (trimmed === '') {
      let hasMoreNumberedAhead = false;
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() !== '') {
          if (/^\d+\.\s/.test(lines[j].trim())) {
            hasMoreNumberedAhead = true;
          }
          break;
        }
      }
      if (hasMoreNumberedAhead) {
        thinkingLines.push(line);
      } else {
        if (i === lines.length - 1) {
          thinkingLines.push(line);
        } else {
          inContent = true;
          contentLines.push(line);
        }
      }
    } else {
      inContent = true;
      contentLines.push(line);
    }
  }
  
  const thinking = thinkingLines.join('\n');
  const content = contentLines.join('\n');
  const isInThinking = !inContent;
  
  return { thinking, content, isInThinking };
}

class GLMThinkingSnippets extends HTMLElement {
  constructor() {
    super();
    this.extractedSnippets = [];
  }

  static get observedAttributes() {
    return ['thoughts'];
  }

  connectedCallback() {
    this.innerHTML = '';
    const initialThoughts = this.getAttribute('thoughts') || '';
    this.updateThoughts(initialThoughts);
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (name === 'thoughts' && newValue !== oldValue) {
      this.updateThoughts(newValue);
    }
  }

  updateThoughts(thoughtsText) {
    if (!thoughtsText) return;
    const newSnippets = extractGLMThinkingSnippets(thoughtsText);
    
    let addedNew = false;
    for (const snip of newSnippets) {
      if (!this.extractedSnippets.includes(snip)) {
        this.extractedSnippets.push(snip);
        addedNew = true;
      }
    }

    this.render();
  }

  render() {
    if (this.extractedSnippets.length === 0) {
      this.innerHTML = '<span class="glm-snippet active">Thinking...</span>';
      return;
    }

    const html = this.extractedSnippets.map((snip, index) => {
      const isActive = index === this.extractedSnippets.length - 1;
      const activeClass = isActive ? 'active' : '';
      return `<span class="glm-snippet ${activeClass}">${index + 1}. ${escapeHtml(snip)}</span>`;
    }).join('\n');

    this.innerHTML = html;
  }
}

if (!customElements.get('glm-thinking-snippets')) {
  customElements.define('glm-thinking-snippets', GLMThinkingSnippets);
}

export function smoothResize(el, updateFn, options = {}) {
  if (!el) return updateFn();

  const { fromRect = null, durationMs = null } = options || {};

  // Cancel any in-flight step entrance or previous resize cleanup so listeners never collide
  if (typeof el._cancelStepEnter === 'function') {
    el._cancelStepEnter();
  }
  if (typeof el._smoothResizeCleanup === 'function') {
    el._smoothResizeCleanup(false);
  }

  const innerText = el.querySelector('.message-text, .genai-msg-text-container');
  if (innerText) {
    innerText.style.width = '';
    innerText.style.minWidth = '';
    innerText.style.maxWidth = '';
  }

  const startRect = fromRect || el.getBoundingClientRect();
  const startWidth = startRect.width;
  const startHeight = startRect.height;
  const wasThinkingOnly = el.classList.contains('thinking-only');

  el.style.transition = 'none';
  el.style.width = 'fit-content';
  el.style.height = 'auto';
  el.style.minHeight = '0';

  updateFn();

  const isNowThinkingOnly = el.classList.contains('thinking-only');
  const endRect = el.getBoundingClientRect();
  const endWidth = endRect.width;
  const endHeight = endRect.height;

  const dw = Math.abs(startWidth - endWidth);
  const dh = Math.abs(startHeight - endHeight);

  if (startWidth < 1 && startHeight < 1) {
    el.style.width = '';
    el.style.height = '';
    el.style.minHeight = '';
    el.style.transition = '';
    return;
  }

  if (dw < 1 && dh < 1) {
    el.style.width = '';
    el.style.height = '';
    el.style.minHeight = '';
    el.style.transition = '';
    return;
  }

  const latestInnerText = el.querySelector('.message-text, .genai-msg-text-container');
  if (latestInnerText && !isNowThinkingOnly) {
    const computed = window.getComputedStyle(el);
    const padL = parseFloat(computed.paddingLeft) || 0;
    const padR = parseFloat(computed.paddingRight) || 0;
    const borderL = parseFloat(computed.borderLeftWidth) || 0;
    const borderR = parseFloat(computed.borderRightWidth) || 0;
    const targetW = Math.max(0, Math.ceil(endWidth - padL - padR - borderL - borderR + 2));
    latestInnerText.style.minWidth = targetW + 'px';
    latestInnerText.style.maxWidth = 'none';
  }

  const isMorphTransition = wasThinkingOnly !== isNowThinkingOnly || !!fromRect;
  const resolvedDuration = durationMs ?? (isMorphTransition ? 340 : (dh > 28 || dw > 60 ? 250 : 200));
  const curve = 'cubic-bezier(0.22, 1, 0.36, 1)';

  el.style.overflow = 'hidden';
  el.style.width = startWidth + 'px';
  el.style.height = startHeight + 'px';
  void el.offsetHeight; // commit starting geometry

  el.style.transition = [
    `width ${resolvedDuration}ms ${curve}`,
    `height ${resolvedDuration}ms ${curve}`,
    `padding ${resolvedDuration}ms ${curve}`,
    `border-radius ${resolvedDuration}ms ${curve}`,
    `background-color ${resolvedDuration}ms ease`,
    `border-color ${resolvedDuration}ms ease`,
  ].join(', ');
  el.style.width = endWidth + 'px';
  el.style.height = endHeight + 'px';

  const token = (el._smoothResizeToken || 0) + 1;
  el._smoothResizeToken = token;

  let timer = null;
  const cleanup = (restoreStyles = true) => {
    if (el._smoothResizeToken !== token && restoreStyles) return;
    el.removeEventListener('transitionend', onEnd);
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (el._smoothResizeCleanup === cleanup) {
      el._smoothResizeCleanup = null;
    }
    if (restoreStyles) {
      el.style.width = '';
      el.style.height = '';
      el.style.minHeight = '';
      el.style.overflow = '';
      el.style.transition = '';
      const activeInner = el.querySelector('.message-text, .genai-msg-text-container');
      if (activeInner) {
        activeInner.style.width = '';
        activeInner.style.minWidth = '';
        activeInner.style.maxWidth = '';
      }
    }
  };

  let endedProps = 0;
  const expectedProps = (dw >= 1 ? 1 : 0) + (dh >= 1 ? 1 : 0);
  const onEnd = (e) => {
    if (e.target !== el) return;
    if (e.propertyName === 'width' || e.propertyName === 'height') {
      endedProps++;
      if (endedProps >= expectedProps) {
        cleanup(true);
      }
    }
  };

  el._smoothResizeCleanup = cleanup;
  el.addEventListener('transitionend', onEnd);
  timer = setTimeout(() => cleanup(true), resolvedDuration + 60);
}

/**
 * Smoothly animates a chat message element out (canceling any forwards entry
 * animation, fading, slightly lifting, and collapsing height + flex gap to 0)
 * before removing it from the DOM.
 * Returns false if the element is already deleting or disconnected.
 */
export function animateRemoveMessage(el, onRemoved) {
  if (!el || !el.isConnected) {
    if (typeof onRemoved === 'function') onRemoved();
    return false;
  }
  if (el.classList.contains('is-deleting')) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.height <= 0) {
    el.classList.add('is-deleting');
    el.remove();
    if (typeof onRemoved === 'function') onRemoved();
    return true;
  }

  const computed = window.getComputedStyle(el);
  const parent = el.parentElement;
  const parentStyle = parent ? window.getComputedStyle(parent) : null;
  const rowGap = parentStyle ? (parseFloat(parentStyle.rowGap) || 0) : 0;

  let hasPrevSibling = false;
  let hasNextSibling = false;
  if (parent && rowGap > 0) {
    let seenSelf = false;
    for (const child of parent.children) {
      if (child === el) {
        seenSelf = true;
        continue;
      }
      if (
        child.classList.contains('is-deleting') ||
        child.classList.contains('hidden')
      ) {
        continue;
      }
      if (!seenSelf) hasPrevSibling = true;
      else hasNextSibling = true;
    }
  }

  el.classList.add('is-deleting');
  el.style.animation = 'none';
  el.style.pointerEvents = 'none';
  el.style.overflow = 'hidden';
  el.style.boxSizing = 'border-box';
  el.style.flexShrink = '0';
  el.style.transition = 'none';
  el.style.height = `${rect.height}px`;
  el.style.minHeight = '0px';
  el.style.marginTop = computed.marginTop;
  el.style.marginBottom = computed.marginBottom;
  el.style.paddingTop = computed.paddingTop;
  el.style.paddingBottom = computed.paddingBottom;
  el.style.opacity = '1';
  el.style.transform = 'translateY(0) scale(1) translateZ(0)';

  // Force reflow so the starting state is committed before transitioning
  void el.offsetHeight;

  const durationMs = 240;
  el.style.transition = [
    'opacity 0.17s ease-out',
    'transform 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
    `height ${durationMs}ms cubic-bezier(0.16, 1, 0.3, 1)`,
    `margin-top ${durationMs}ms cubic-bezier(0.16, 1, 0.3, 1)`,
    `margin-bottom ${durationMs}ms cubic-bezier(0.16, 1, 0.3, 1)`,
    `padding-top ${durationMs}ms cubic-bezier(0.16, 1, 0.3, 1)`,
    `padding-bottom ${durationMs}ms cubic-bezier(0.16, 1, 0.3, 1)`,
  ].join(', ');

  el.style.opacity = '0';
  el.style.transform = 'translateY(-6px) scale(0.98) translateZ(0)';
  el.style.height = '0px';
  el.style.paddingTop = '0px';
  el.style.paddingBottom = '0px';
  el.style.marginTop = hasPrevSibling ? `${-rowGap}px` : '0px';
  el.style.marginBottom = (!hasPrevSibling && hasNextSibling) ? `${-rowGap}px` : '0px';

  let finished = false;
  const finalize = () => {
    if (finished) return;
    finished = true;
    el.remove();
    if (typeof onRemoved === 'function') onRemoved();
  };

  el.addEventListener('transitionend', (e) => {
    if (e.target === el && e.propertyName === 'height') {
      requestAnimationFrame(finalize);
    }
  });
  setTimeout(finalize, durationMs + 80);

  return true;
}
