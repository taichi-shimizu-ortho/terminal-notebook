'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  COMMAND_HEADER,
  OUTPUT_HEADER,
  formatCommandAndOutput,
  findTextMatches,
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
