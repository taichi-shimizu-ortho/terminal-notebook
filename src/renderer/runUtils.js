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

  return {
    COMMAND_HEADER,
    OUTPUT_HEADER,
    formatCommandAndOutput,
    findTextMatches,
  };
});
