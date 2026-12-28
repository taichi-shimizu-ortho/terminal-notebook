'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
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
} = require('../src/renderer/runUtils');

test('formatCommandAndOutput creates clear boundaries without mutating command or output', () => {
  const formatted = formatCommandAndOutput({
    command: 'echo "hello"\necho "world"',
    output: 'hello\nworld\n',
  });
  assert.equal(
    formatted,
    `${COMMAND_HEADER}\necho "hello"\necho "world"\n${OUTPUT_HEADER}\nhello\nworld\n`,
  );

  const withTrailingNewline = formatCommandAndOutput({
    command: 'pwd\n',
    output: '/tmp\n',
  });
  assert.equal(withTrailingNewline, `${COMMAND_HEADER}\npwd\n${OUTPUT_HEADER}\n/tmp\n`);

  const emptyOutput = formatCommandAndOutput({
    command: 'true',
    output: '',
  });
  assert.equal(emptyOutput, `${COMMAND_HEADER}\ntrue\n${OUTPUT_HEADER}\n`);
});

test('findTextMatches performs literal search for DOIs, punctuation, and case sensitivity options', () => {
  const text = [
    'Line 1: DOI 10.1038/s41586-020-2649-2 found.',
    'Line 2: doi 10.1038/S41586-020-2649-2 duplicate.',
    'Line 3: regex chars [a-z]+ (test) $100.',
  ].join('\n');

  const doiInsensitive = findTextMatches(text, '10.1038/s41586-020-2649-2', { caseSensitive: false });
  assert.equal(doiInsensitive.length, 2);

  const doiSensitive = findTextMatches(text, '10.1038/s41586-020-2649-2', { caseSensitive: true });
  assert.equal(doiSensitive.length, 1);
  assert.equal(text.slice(doiSensitive[0].start, doiSensitive[0].end), '10.1038/s41586-020-2649-2');

  const regexChars = findTextMatches(text, '[a-z]+ (test) $100');
  assert.equal(regexChars.length, 1);
  assert.equal(text.slice(regexChars[0].start, regexChars[0].end), '[a-z]+ (test) $100');

  assert.deepEqual(findTextMatches(text, ''), []);
  assert.deepEqual(findTextMatches(text, 'not-present'), []);
});

test('shouldRunOnComposerKeydown triggers only on plain non-composing Enter', () => {
  assert.equal(shouldRunOnComposerKeydown({ key: 'Enter' }), true);
  assert.equal(
    shouldRunOnComposerKeydown({
      key: 'Enter',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
    }),
    true,
  );

  // Shift+Enter inserts a newline instead of running
  assert.equal(shouldRunOnComposerKeydown({ key: 'Enter', shiftKey: true }), false);

  // Modifier combinations do not trigger plain Enter run
  assert.equal(shouldRunOnComposerKeydown({ key: 'Enter', ctrlKey: true }), false);
  assert.equal(shouldRunOnComposerKeydown({ key: 'Enter', metaKey: true }), false);
  assert.equal(shouldRunOnComposerKeydown({ key: 'Enter', altKey: true }), false);

  // IME composition confirmation must not run
  assert.equal(shouldRunOnComposerKeydown({ key: 'Enter', isComposing: true }), false);
  assert.equal(shouldRunOnComposerKeydown({ key: 'Enter', keyCode: 229 }), false);

  // Non-Enter keys (including Ctrl+V paste) never trigger run
  assert.equal(shouldRunOnComposerKeydown({ key: 'v', ctrlKey: true }), false);
  assert.equal(shouldRunOnComposerKeydown({ key: 'a' }), false);
  assert.equal(shouldRunOnComposerKeydown(null), false);
});

test('shouldSendStdinOnKeydown sends only on plain non-composing Enter', () => {
  assert.equal(shouldSendStdinOnKeydown({ key: 'Enter' }), true);
  assert.equal(
    shouldSendStdinOnKeydown({
      key: 'Enter',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
    }),
    true,
  );
  assert.equal(shouldSendStdinOnKeydown({ key: 'Enter', isComposing: true }), false);
  assert.equal(shouldSendStdinOnKeydown({ key: 'Enter', keyCode: 229 }), false);
  assert.equal(shouldSendStdinOnKeydown({ key: 'Enter', shiftKey: true }), false);
  assert.equal(shouldSendStdinOnKeydown({ key: 'Enter', ctrlKey: true }), false);
  assert.equal(shouldSendStdinOnKeydown({ key: 'Backspace' }), false);
  assert.equal(shouldSendStdinOnKeydown({ key: 'a' }), false);
  assert.equal(shouldSendStdinOnKeydown(null), false);
});

test('mergeCommandHistory and findHistorySuggestions rank prefix before substring and support search mode', () => {
  const merged = mergeCommandHistory(['npm test\n', 'git status'], ['git status', 'uv run main.py', 'echo npm test']);
  assert.deepEqual(merged, ['npm test', 'git status', 'uv run main.py', 'echo npm test']);

  // Predict mode prioritizes prefix matches, excludes exact match
  const predict = findHistorySuggestions(merged, 'npm', { mode: 'predict', limit: 5 });
  assert.equal(predict.items.length, 2);
  assert.equal(predict.items[0].text, 'npm test');
  assert.equal(predict.items[0].matchType, 'prefix');
  assert.equal(predict.items[1].text, 'echo npm test');
  assert.equal(predict.items[1].matchType, 'substring');

  const exactPredict = findHistorySuggestions(merged, 'npm test', { mode: 'predict', limit: 5 });
  assert.equal(exactPredict.items.some((i) => i.text === 'npm test'), false);

  // Search mode with empty query returns recent history
  const recent = findHistorySuggestions(merged, '', { mode: 'search', limit: 2 });
  assert.deepEqual(
    recent.items.map((i) => i.text),
    ['npm test', 'git status'],
  );
  assert.equal(recent.total, 4);
});

test('extractPathTokenAtCursor and line-position helpers parse tokens including quoted paths', () => {
  const firstWord = extractPathTokenAtCursor('npm', 3);
  assert.deepEqual(firstWord, {
    token: 'npm',
    start: 0,
    end: 3,
    isFirstWord: true,
    looksLikePath: false,
  });

  const relPath = extractPathTokenAtCursor('.\\src', 5);
  assert.equal(relPath.isFirstWord, true);
  assert.equal(relPath.looksLikePath, true);

  const quotedArg = extractPathTokenAtCursor('cd "my fol', 10);
  assert.deepEqual(quotedArg, {
    token: '"my fol',
    start: 3,
    end: 10,
    isFirstWord: false,
    looksLikePath: true,
  });

  assert.equal(isCursorOnFirstLine('line1\nline2', 3), true);
  assert.equal(isCursorOnFirstLine('line1\nline2', 6), false);
  assert.equal(isCursorOnLastLine('line1\nline2', 3), false);
  assert.equal(isCursorOnLastLine('line1\nline2', 8), true);
});
