/* ════════════════════════════════════════════════════════════════════
   Slash Command Menu — floating suggestion list above a text input
   ════════════════════════════════════════════════════════════════════ */

/**
 * Attaches a slash-command suggestion menu to a textarea.
 *
 * @param {HTMLTextAreaElement} input
 * @param {() => Array<{command: string, label?: string, description?: string}>} getCommands
 * @param {{ onSelect?: (cmd: object, ctx: { input: HTMLTextAreaElement, close: () => void }) => boolean }} [options]
 * @returns {{ refresh: () => void, close: () => void, destroy: () => void }}
 */
export function attachSlashCommandMenu(input, getCommands, options = {}) {
  if (!input) {
    return { refresh() {}, close() {}, destroy() {} };
  }

  const menu = document.createElement('div');
  menu.className = 'slash-command-menu hidden';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Slash commands');
  document.body.appendChild(menu);

  let isOpen = false;
  let selectedIndex = 0;
  let visibleCommands = [];

  const getQuery = () => {
    const value = input.value || '';
    const caret = input.selectionStart ?? value.length;

    if (caret !== value.length) return null;
    if (!value.startsWith('/')) return null;
    if (value.indexOf('\n') !== -1) return null;

    const query = value.slice(1);
    if (/\s/.test(query)) return null;
    return query;
  };

  const positionMenu = () => {
    if (!isOpen) return;
    const rect = input.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      close();
      return;
    }

    const viewportPad = 8;
    menu.style.minWidth = `${Math.min(Math.max(rect.width, 230), 360)}px`;
    menu.style.maxWidth = `${Math.min(window.innerWidth - viewportPad * 2, 360)}px`;

    const menuWidth = menu.offsetWidth || 260;
    let left = rect.left;
    if (left + menuWidth > window.innerWidth - viewportPad) {
      left = window.innerWidth - menuWidth - viewportPad;
    }
    if (left < viewportPad) left = viewportPad;
    menu.style.left = `${left}px`;

    const menuHeight = menu.offsetHeight || 64;
    const spaceAbove = rect.top - viewportPad;
    if (spaceAbove >= menuHeight + 8) {
      menu.style.top = 'auto';
      menu.style.bottom = `${window.innerHeight - rect.top + 8}px`;
    } else {
      menu.style.bottom = 'auto';
      menu.style.top = `${rect.bottom + 8}px`;
    }
  };

  const render = () => {
    menu.innerHTML = '';
    visibleCommands.forEach((cmd, index) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `slash-command-item${index === selectedIndex ? ' is-selected' : ''}`;
      item.dataset.index = String(index);
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', index === selectedIndex ? 'true' : 'false');

      const icon = document.createElement('span');
      icon.className = 'slash-command-icon';
      icon.innerHTML = cmd.icon || '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>';

      const textWrap = document.createElement('span');
      textWrap.className = 'slash-command-text';

      const label = document.createElement('span');
      label.className = 'slash-command-label';
      label.textContent = cmd.label || cmd.command;

      const description = document.createElement('span');
      description.className = 'slash-command-description';
      description.textContent = cmd.description || '';

      textWrap.appendChild(label);
      textWrap.appendChild(description);
      item.appendChild(icon);
      item.appendChild(textWrap);

      item.addEventListener('mousedown', (e) => {
        // Keep focus inside the textarea so blur doesn't close the menu first.
        e.preventDefault();
      });
      item.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectCommand(index);
      });

      menu.appendChild(item);
    });
  };

  const close = () => {
    if (!isOpen) return;
    isOpen = false;
    selectedIndex = 0;
    visibleCommands = [];
    menu.classList.add('hidden');
  };

  const openWith = (commands) => {
    visibleCommands = commands;
    if (commands.length === 0) {
      close();
      return;
    }
    if (selectedIndex >= commands.length) selectedIndex = 0;
    isOpen = true;
    menu.classList.remove('hidden');
    render();
    positionMenu();
  };

  const refresh = () => {
    const query = getQuery();
    if (query === null) {
      close();
      return;
    }

    const all = typeof getCommands === 'function' ? getCommands() : [];
    const needle = query.toLowerCase();
    const filtered = (all || []).filter((cmd) => {
      const name = String(cmd.command || '').slice(1).toLowerCase();
      return name.startsWith(needle);
    });

    if (filtered.length === 0) {
      close();
      return;
    }

    if (!isOpen) selectedIndex = 0;
    openWith(filtered);
  };

  const selectCommand = (index) => {
    const cmd = visibleCommands[index];
    if (!cmd) return;

    if (typeof options?.onSelect === 'function' && options.onSelect(cmd, { input, close }) === true) {
      close();
      input.focus();
      return;
    }

    input.value = `${cmd.command} `;
    const end = input.value.length;
    try {
      input.setSelectionRange(end, end);
    } catch (_) { /* noop */ }

    close();
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const handleKeydown = (e) => {
    if (!isOpen) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      selectedIndex = (selectedIndex + delta + visibleCommands.length) % visibleCommands.length;
      render();
      positionMenu();
      return;
    }

    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      e.stopImmediatePropagation();
      selectCommand(selectedIndex);
    }
  };

  const handleBlur = () => {
    // Menu item mousedown calls preventDefault, so a click keeps focus.
    setTimeout(() => {
      if (document.activeElement !== input && !menu.contains(document.activeElement)) {
        close();
      }
    }, 0);
  };

  const handleReposition = (e) => {
    if (!isOpen) return;
    if (e && e.target && menu.contains(e.target)) return;
    positionMenu();
  };

  input.addEventListener('input', refresh);
  input.addEventListener('keydown', handleKeydown, true);
  input.addEventListener('blur', handleBlur);
  window.addEventListener('resize', handleReposition);
  document.addEventListener('scroll', handleReposition, true);

  return {
    refresh,
    close,
    destroy() {
      close();
      input.removeEventListener('input', refresh);
      input.removeEventListener('keydown', handleKeydown, true);
      input.removeEventListener('blur', handleBlur);
      window.removeEventListener('resize', handleReposition);
      document.removeEventListener('scroll', handleReposition, true);
      menu.remove();
    }
  };
}
