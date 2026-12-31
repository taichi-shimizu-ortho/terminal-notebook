'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  resolvePsReadLineHistoryPath,
  parsePsReadLineHistory,
  formatPsReadLineEntry,
  resolveShellHistorySource,
  parseZshHistory,
  formatZshEntry,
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

const TRICKY_COMMANDS = [
  'git status',
  'echo "日本語 テスト 🍣"',
  "cat <<'EOF'\nline 1\nline 2\nEOF",
  'npm run build \\\n  --verbose',
  'echo ends-with-backslash \\',
];

test('resolveShellHistorySource picks zsh history on macOS, PSReadLine on Windows, none elsewhere', () => {
  assert.deepEqual(resolveShellHistorySource({ platform: 'darwin', env: {}, homeDir: '/Users/demo' }), {
    path: path.join('/Users/demo', '.zsh_history'),
    format: 'zsh',
  });
  assert.equal(
    resolveShellHistorySource({ platform: 'darwin', env: { ZDOTDIR: '/cfg' }, homeDir: '/Users/demo' }).path,
    path.join('/cfg', '.zsh_history'),
  );
  assert.equal(resolveShellHistorySource({ platform: 'win32', env: { APPDATA: 'C:\\x' } }).format, 'psreadline');
  assert.equal(resolveShellHistorySource({ platform: 'linux', env: {}, homeDir: '/home/demo' }).path, null);
});

test('zsh history entries round-trip in plain and extended format, newest first and deduplicated', () => {
  for (const extended of [false, true]) {
    const raw = Buffer.concat([...TRICKY_COMMANDS, 'git status'].map((c) => formatZshEntry(c, { extended })));
    const parsed = parseZshHistory(raw);
    assert.equal(parsed.extended, extended);
    assert.deepEqual(parsed.entries, ['git status', ...TRICKY_COMMANDS.slice(1).reverse()]);
  }
});

test('ShellHistoryStore appends to zsh history safely and respects the zsh lock', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-zsh-'));
  const historyPath = path.join(tmpDir, '.zsh_history');
  try {
    fs.writeFileSync(historyPath, 'first\nsecond'); // no trailing newline
    const store = new ShellHistoryStore({ historyPath, format: 'zsh' });
    assert.equal(store.appendCommand('echo 日本語').appended, true);
    assert.deepEqual(store.readEntries().entries, ['echo 日本語', 'second', 'first']);
    assert.equal(fs.readdirSync(tmpDir).length, 1, 'lock is released');

    const before = fs.readFileSync(historyPath);
    fs.symlinkSync('/pid-1/host-other', `${historyPath}.LOCK`);
    assert.deepEqual(store.appendCommand('blocked'), { appended: false, reason: 'locked' });
    assert.deepEqual(fs.readFileSync(historyPath), before);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('real zsh reads our history file, and we read the file zsh writes', { skip: !fs.existsSync('/bin/zsh') }, () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-zsh-real-'));
  const ours = path.join(tmpDir, 'ours');
  const theirs = path.join(tmpDir, 'theirs');
  try {
    const store = new ShellHistoryStore({ historyPath: ours, format: 'zsh' });
    // $history never lists the newest event, so end with a sentinel.
    [...TRICKY_COMMANDS, 'sentinel'].forEach((command) => store.appendCommand(command));
    const script = 'HISTSIZE=100; SAVEHIST=100; fc -R "$1"; fc -W "$2"; zmodload zsh/parameter; print -rN -- "${(@v)history}"';
    const seen = execFileSync('/bin/zsh', ['-f', '-i', '-c', script, 'zsh', ours, theirs], { stdio: ['ignore', 'pipe', 'pipe'] });
    const seenByZsh = seen.toString('utf8').split('\0').filter(Boolean);
    assert.deepEqual(seenByZsh.sort(), [...TRICKY_COMMANDS].sort());
    assert.deepEqual(fs.readFileSync(theirs), fs.readFileSync(ours), 'same bytes as zsh itself writes');
    assert.deepEqual(parseZshHistory(fs.readFileSync(theirs)).entries, ['sentinel', ...[...TRICKY_COMMANDS].reverse()]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
