'use strict';

(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exportsObj;
  } else {
    root.TerminalNotebookUtils = Object.freeze(exportsObj);
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  const COMMAND_HEADER = '=== COMMAND ===';
  const OUTPUT_HEADER = '=== OUTPUT ===';

  /**
   * Formats a run's command and captured output with explicit plain-text boundaries.
   * Keeps the original command and output intact without injecting UI labels or metadata.
   */
  function formatCommandAndOutput(run) {
    const command = typeof run?.command === 'string' ? run.command : '';
    const output = typeof run?.output === 'string' ? run.output : '';
    const cmdSuffix = command.endsWith('\n') ? '' : '\n';
    return `${COMMAND_HEADER}\n${command}${cmdSuffix}${OUTPUT_HEADER}\n${output}`;
  }

  /**
   * Performs literal substring search (safe for DOIs, punctuation, regex metacharacters).
   * Returns an array of { start, end } indices in text.
   */
  function findTextMatches(text, query, options = {}) {
    if (typeof text !== 'string' || typeof query !== 'string' || query.length === 0) {
      return [];
    }
    const caseSensitive = Boolean(options.caseSensitive);
    const haystack = caseSensitive ? text : text.toLowerCase();
    const needle = caseSensitive ? query : query.toLowerCase();
    const maxMatches =
      typeof options.maxMatches === 'number' && options.maxMatches > 0 ? options.maxMatches : 10000;

    const matches = [];
    let fromIndex = 0;
    while (fromIndex <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, fromIndex);
      if (idx === -1) {
        break;
      }
      matches.push({ start: idx, end: idx + needle.length });
      if (matches.length >= maxMatches) {
        break;
      }
      fromIndex = idx + needle.length;
    }
    return matches;
  }

  /**
   * Determines whether a keydown event in the command editor should trigger Run.
   * Plain Enter runs; Shift+Enter inserts a newline; modifier combos and IME
   * composition confirmation do not run.
   */
  function shouldRunOnComposerKeydown(event) {
    if (!event || event.key !== 'Enter') {
      return false;
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }
    if (event.isComposing || event.keyCode === 229) {
      return false;
    }
    return true;
  }

  /**
   * Determines whether a keydown event in the interactive stdin text box should
   * confirm and send the edited input. Plain Enter sends; modifier combos and
   * IME composition confirmation do not send.
   */
  function shouldSendStdinOnKeydown(event) {
    return shouldRunOnComposerKeydown(event);
  }

  /**
   * Merges two newest-first command lists into one deduplicated newest-first list.
   */
  function mergeCommandHistory(primaryList, secondaryList, maxEntries = 5000) {
    const seen = new Set();
    const merged = [];
    const lists = [primaryList, secondaryList];
    for (const list of lists) {
      if (!Array.isArray(list)) {
        continue;
      }
      for (const item of list) {
        if (typeof item !== 'string') {
          continue;
        }
        const normalized = item.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
        if (normalized.trim().length === 0 || seen.has(normalized)) {
          continue;
        }
        seen.add(normalized);
        merged.push(normalized);
        if (merged.length >= maxEntries) {
          return merged;
        }
      }
    }
    return merged;
  }

  /**
   * Finds history suggestions for either inline typing prediction ('predict') or
   * reverse history search ('search', e.g. Ctrl+R).
   * Entries are expected newest-first.
   */
  function findHistorySuggestions(entries, query, options = {}) {
    const mode = options.mode === 'search' ? 'search' : 'predict';
    const limit = typeof options.limit === 'number' && options.limit > 0 ? Math.floor(options.limit) : 8;
    if (!Array.isArray(entries) || entries.length === 0) {
      return { items: [], total: 0 };
    }

    const rawQuery = typeof query === 'string' ? query : '';
    const trimmedQuery = rawQuery.trim();

    if (mode === 'search') {
      if (trimmedQuery.length === 0) {
        const items = entries.slice(0, limit).map((text) => ({
          text,
          matchStart: -1,
          matchEnd: -1,
          matchType: 'recent',
        }));
        return { items, total: entries.length };
      }

      const needle = rawQuery.toLowerCase();
      const matched = [];
      for (let i = 0; i < entries.length; i += 1) {
        const text = entries[i];
        const idx = text.toLowerCase().indexOf(needle);
        if (idx !== -1) {
          matched.push({
            text,
            matchStart: idx,
            matchEnd: idx + rawQuery.length,
            matchType: idx === 0 ? 'prefix' : 'substring',
          });
        }
      }
      return {
        items: matched.slice(0, limit),
        total: matched.length,
      };
    }

    // Predict mode
    if (trimmedQuery.length === 0) {
      return { items: [], total: 0 };
    }

    const needle = rawQuery.toLowerCase();
    const prefixMatches = [];
    const substringMatches = [];

    for (let i = 0; i < entries.length; i += 1) {
      const text = entries[i];
      if (text === rawQuery) {
        continue;
      }
      const lower = text.toLowerCase();
      const idx = lower.indexOf(needle);
      if (idx === 0) {
        prefixMatches.push({
          text,
          matchStart: 0,
          matchEnd: rawQuery.length,
          matchType: 'prefix',
        });
      } else if (idx > 0) {
        substringMatches.push({
          text,
          matchStart: idx,
          matchEnd: idx + rawQuery.length,
          matchType: 'substring',
        });
      }
    }

    const all = prefixMatches.concat(substringMatches);
    return {
      items: all.slice(0, limit),
      total: all.length,
    };
  }

  /**
   * Extracts the shell token immediately preceding `cursorPos` for path completion.
   * Respects double/single-quoted segments containing spaces.
   */
  function extractPathTokenAtCursor(text, cursorPos) {
    const str = typeof text === 'string' ? text : '';
    const pos = Math.max(0, Math.min(typeof cursorPos === 'number' ? cursorPos : str.length, str.length));
    const lineStart = str.lastIndexOf('\n', pos - 1) + 1;
    const lineBeforeCursor = str.slice(lineStart, pos);

    let inQuote = '';
    let tokenStartInLine = 0;
    let hasPrecedingNonSpace = false;

    for (let i = 0; i < lineBeforeCursor.length; i += 1) {
      const ch = lineBeforeCursor[i];
      if (inQuote) {
        if (ch === inQuote) {
          inQuote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        continue;
      }
      if (ch === ' ' || ch === '\t' || ch === ';' || ch === '|' || ch === '&') {
        if (i > tokenStartInLine || lineBeforeCursor.slice(0, i).trim().length > 0) {
          hasPrecedingNonSpace = true;
        }
        tokenStartInLine = i + 1;
      }
    }

    const start = lineStart + tokenStartInLine;
    const token = str.slice(start, pos);
    const isFirstWord = !hasPrecedingNonSpace;
    const looksLikePath =
      token.includes('/') ||
      token.includes('\\') ||
      token.startsWith('.') ||
      token.startsWith('~') ||
      token.startsWith('"') ||
      token.startsWith("'") ||
      /^[A-Za-z]:/.test(token);

    return {
      token,
      start,
      end: pos,
      isFirstWord,
      looksLikePath,
    };
  }

  function isCursorOnFirstLine(text, cursorPos) {
    if (typeof text !== 'string' || typeof cursorPos !== 'number' || cursorPos <= 0) {
      return true;
    }
    return text.lastIndexOf('\n', cursorPos - 1) === -1;
  }

  function isCursorOnLastLine(text, cursorPos) {
    if (typeof text !== 'string' || typeof cursorPos !== 'number') {
      return true;
    }
    return text.indexOf('\n', cursorPos) === -1;
  }

  return {
    COMMAND_HEADER,
    OUTPUT_HEADER,
    formatCommandAndOutput,
    findTextMatches,
    shouldRunOnComposerKeydown,
    shouldSendStdinOnKeydown,
    mergeCommandHistory,
    findHistorySuggestions,
    extractPathTokenAtCursor,
    isCursorOnFirstLine,
    isCursorOnLastLine,
  };
});
