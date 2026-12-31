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
   * zsh-autosuggestions' default "history" strategy: the rest of the most recent command that starts
   * with exactly what is typed (case-sensitive), or '' when there is none.
   */
  function findInlineSuggestion(entries, buffer) {
    if (!Array.isArray(entries) || typeof buffer !== 'string' || buffer.length === 0) {
      return '';
    }
    const match = entries.find((entry) => entry.startsWith(buffer));
    return match ? match.slice(buffer.length) : '';
  }

  /**
   * The part of an inline suggestion that zsh's forward-word (Option+Right) accepts: the rest of the
   * current word plus the separators after it. Punctuation follows zsh's default WORDCHARS.
   */
  function takeNextSuggestionWord(suggestion) {
    return /^[\p{L}\p{M}\p{N}*?_\-.[\]~=/&;!#$%^(){}<>]*[^\p{L}\p{M}\p{N}*?_\-.[\]~=/&;!#$%^(){}<>]*/u.exec(suggestion)[0];
  }

  /**
   * Extracts the shell token immediately preceding `cursorPos` for path completion.
   * Respects double/single-quoted segments containing spaces and, with `backslashEscapes` (zsh),
   * escaped characters such as `My\\ Folder`.
   */
  function extractPathTokenAtCursor(text, cursorPos, options = {}) {
    const backslashEscapes = Boolean(options.backslashEscapes);
    const str = typeof text === 'string' ? text : '';
    const pos = Math.max(0, Math.min(typeof cursorPos === 'number' ? cursorPos : str.length, str.length));
    const lineStart = str.lastIndexOf('\n', pos - 1) + 1;
    const lineBeforeCursor = str.slice(lineStart, pos);

    let inQuote = '';
    let tokenStartInLine = 0;
    let hasPrecedingNonSpace = false;

    for (let i = 0; i < lineBeforeCursor.length; i += 1) {
      const ch = lineBeforeCursor[i];
      if (backslashEscapes && ch === '\\' && inQuote !== "'") {
        i += 1;
        continue;
      }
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

  // Commands that change the shell itself (folder, variables, options, control flow), so whatever
  // follows them has to run in the same shell.
  const SAME_SHELL_WORDS = new Set(
    (
      'cd chdir pushd popd export source . alias unalias eval set unset setopt unsetopt emulate typeset declare ' +
      'local integer float readonly let read vared getopts shift trap umask ulimit autoload zmodload hash rehash ' +
      'enable disable unfunction exec exit return logout wait fg bg disown ' +
      'if for foreach while until case select repeat function coproc {'
    ).split(' '),
  );
  const COMMAND_PREFIX_WORDS = new Set(['!', '-', 'builtin', 'command', 'noglob', 'nocorrect', 'time']);
  const ASSIGNMENT_WORD = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;
  // $?, $!, $$, $_ and $match refer to the previous command or to the shell process.
  const CROSS_STEP_PARAMETER = /\$\{?(?:[?!$]|_(?!\w)|status\b|pipestatus\b|match\b|MATCH\b)/;
  const ASSIGNING_EXPANSION = /\$\{\w+:?:?=/;

  /**
   * Splits a pasted zsh script into commands that can run one after another in separate shells.
   * Comments and blank lines are not commands; quotes, (…), trailing \ and trailing | && || keep
   * lines together. Splitting must not change what the script does, so from the first line that later
   * lines may depend on (cd, variables, loops, heredocs, background jobs…) the rest stays one step.
   *
   * Returns [{ command, comment, source }]: `command` has no top-level comments, `source` is the
   * original text.
   */
  function splitShellSteps(script) {
    const text = typeof script === 'string' ? script.replace(/\r\n?/g, '\n') : '';
    const steps = [];
    let start = 0;
    let command = '';
    let comments = [];
    let word = '';
    let expectsCommand = true;
    let onlyAssignments = false;
    let endsWithOperator = false;
    let sameShell = false;
    let nesting = []; // closing characters of the open quotes and brackets

    const cleanComment = (line) => line.trim().replace(/^#+\s*/, '');
    const endWord = () => {
      if (!word) {
        return;
      }
      if (expectsCommand && ASSIGNMENT_WORD.test(word)) {
        onlyAssignments = true;
      } else {
        if (expectsCommand && SAME_SHELL_WORDS.has(word)) {
          sameShell = true;
        }
        expectsCommand = expectsCommand && COMMAND_PREFIX_WORDS.has(word);
        onlyAssignments = false;
      }
      endsWithOperator = false;
      word = '';
    };
    const endSimpleCommand = () => {
      endWord();
      sameShell = sameShell || onlyAssignments;
      expectsCommand = true;
      onlyAssignments = false;
    };
    const pushStep = (stepCommand, end) => {
      if (stepCommand.trim()) {
        steps.push({
          command: stepCommand.trim(),
          comment: comments.filter(Boolean).join(' '),
          source: text.slice(start, end).trim(),
        });
        comments = [];
      }
    };
    const pushRest = () => {
      // Comments inside the rest stay in the script; only those above it become its label.
      const lead = /^(?:[ \t]*(?:#.*)?\n)*/.exec(text.slice(start))[0];
      comments = lead.split('\n').map(cleanComment);
      pushStep(text.slice(start + lead.length), text.length);
      return steps;
    };

    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      const closer = nesting[nesting.length - 1];
      let taken = 1;

      if (closer === "'" || closer === "$'") {
        if (closer === "$'" && ch === '\\') {
          taken = 2;
        } else if (ch === "'") {
          nesting.pop();
        }
      } else if (ch === '\\') {
        taken = 2;
        if (!closer && text[i + 1] !== '\n') {
          word += text.slice(i, i + 2);
        }
      } else if (ch === closer) {
        nesting.pop();
      } else if (ch === '"' || ch === '`') {
        nesting.push(ch);
        word += closer ? '' : ch;
      } else if (ch === '$' && (text[i + 1] === '(' || text[i + 1] === '{')) {
        nesting.push(text[i + 1] === '(' ? ')' : '}');
        word += closer ? '' : ch;
        taken = 2;
      } else if (closer === '"') {
        // Plain text inside double quotes.
      } else if (ch === "'") {
        nesting.push(text[i - 1] === '$' ? "$'" : "'");
        word += closer ? '' : ch;
      } else if (ch === '#' && closer !== '}' && (i === 0 || /[\s;&|]/.test(text[i - 1]))) {
        const lineEnd = text.indexOf('\n', i);
        const commentEnd = lineEnd === -1 ? text.length : lineEnd;
        if (!closer) {
          comments.push(cleanComment(text.slice(i, commentEnd)));
          command = command.replace(/[ \t]+$/, '');
          i = commentEnd;
          continue;
        }
        taken = commentEnd - i;
      } else if (ch === '<' && text[i + 1] === '<') {
        if (text[i + 2] !== '<') {
          return pushRest(); // heredoc
        }
        taken = 3;
      } else if (ch === '(') {
        // "name()" defines a function and "((…))" or "x=(…)" can set variables.
        if (!closer && (/^\(\s*[()]/.test(text.slice(i, i + 20)) || ASSIGNMENT_WORD.test(word))) {
          return pushRest();
        }
        nesting.push(')');
        endsWithOperator = false;
      } else if (closer) {
        // Anything else inside brackets belongs to the current command.
      } else if (ch === ' ' || ch === '\t') {
        endWord();
      } else if (ch === '&' && !/[<>&|]/.test(text[i - 1] || '') && !/[>&]/.test(text[i + 1] || '')) {
        return pushRest(); // background job
      } else if (ch === ';' || ch === '|' || (ch === '&' && text[i + 1] === '&')) {
        endSimpleCommand();
        endsWithOperator = ch !== ';';
        taken = /^(?:&&|\|\||\|&)/.test(text.slice(i, i + 2)) ? 2 : 1;
      } else if (ch === '\n') {
        endSimpleCommand();
        if (sameShell) {
          return pushRest();
        }
        if (!endsWithOperator && command.trim()) {
          pushStep(command, i);
          command = '';
          start = i + 1;
          i += 1;
          continue;
        }
      } else {
        word += ch;
      }

      command += text.slice(i, i + taken);
      i += taken;
    }

    endSimpleCommand();
    if (nesting.length > 0 || sameShell) {
      return pushRest();
    }
    pushStep(command, text.length);

    if (steps.length > 1 && (CROSS_STEP_PARAMETER.test(text) || ASSIGNING_EXPANSION.test(text))) {
      return [{ command: text.trim(), comment: '', source: text.trim() }];
    }
    return steps;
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
    findInlineSuggestion,
    takeNextSuggestionWord,
    extractPathTokenAtCursor,
    isCursorOnFirstLine,
    isCursorOnLastLine,
    splitShellSteps,
  };
});
