'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolvePsReadLineHistoryPath,
  parsePsReadLineHistory,
  formatPsReadLineEntry,
  ShellHistoryStore,
} = require('../src/main/shellHistory');

test('resolvePsReadLineHistoryPath returns Windows APPDATA path and null on non-Windows', () => {
  const winPath = resolvePsReadLineHistoryPath({
    platform: 'win32',
    env: { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' },
  });
  assert.equal(
    winPath,
    path.join('C:\\Users\\demo\\AppData\\Roaming', 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine', 'ConsoleHost_history.txt'),
  );
  assert.equal(resolvePsReadLineHistoryPath({ platform: 'darwin' }), null);
});

test('parsePsReadLineHistory decodes multiline backtick continuations and deduplicates newest-first', () => {
  const raw = [
    '\uFEFFgit status',
    'echo "line1"`',
    'echo "line2"',
    'npm test',
    'git status',
    '',
  ].join('\r\n');

  const entries = parsePsReadLineHistory(raw);
  assert.deepEqual(entries, [
    'git status',
    'npm test',
    'echo "line1"\necho "line2"',
  ]);
});

test('formatPsReadLineEntry encodes multiline commands using PSReadLine backtick continuation', () => {
  assert.equal(formatPsReadLineEntry('npm test'), 'npm test\r\n');
  assert.equal(formatPsReadLineEntry('echo 1\necho 2\n'), 'echo 1`\r\necho 2\r\n');
  assert.equal(formatPsReadLineEntry('   \n  '), '');
});

test('ShellHistoryStore supports two-way sync without corrupting entries lacking trailing newline', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-psreadline-'));
  const historyPath = path.join(tmpDir, 'ConsoleHost_history.txt');
  try {
    // Existing file without trailing newline
    fs.writeFileSync(historyPath, 'first-cmd\r\nsecond-cmd', 'utf8');

    const store = new ShellHistoryStore({ historyPath });
    const initial = store.readEntries();
    assert.equal(initial.available, true);
    assert.deepEqual(initial.entries, ['second-cmd', 'first-cmd']);

    // Append multiline command from app
    const res = store.appendCommand('line-a\nline-b');
    assert.equal(res.appended, true);

    const afterAppend = store.readEntries();
    assert.deepEqual(afterAppend.entries, ['line-a\nline-b', 'second-cmd', 'first-cmd']);

    // Verify raw file can be re-parsed cleanly from scratch
    const freshStore = new ShellHistoryStore({ historyPath });
    assert.deepEqual(freshStore.readEntries().entries, ['line-a\nline-b', 'second-cmd', 'first-cmd']);

    // Simulate external pwsh appending a command
    fs.appendFileSync(historyPath, 'external-pwsh-cmd\r\n', 'utf8');
    const afterExternal = store.readEntries();
    assert.equal(afterExternal.entries[0], 'external-pwsh-cmd');
    assert.equal(afterExternal.entries[1], 'line-a\nline-b');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
