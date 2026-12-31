'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { completePath } = require('../src/main/pathComplete');

test('completePath resolves directories, files, spaces, quotes, and common prefixes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-pathcomp-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'src'));
    fs.mkdirSync(path.join(tmpDir, 'src', 'main'));
    fs.mkdirSync(path.join(tmpDir, 'my folder'));
    fs.writeFileSync(path.join(tmpDir, 'script-alpha.ps1'), '');
    fs.writeFileSync(path.join(tmpDir, 'script-beta.ps1'), '');
    fs.writeFileSync(path.join(tmpDir, '.env'), '');

    // Single directory match preserves trailing separator
    const srcMatch = completePath({ cwd: tmpDir, token: 'sr', platform: 'win32' });
    assert.equal(srcMatch.items.length, 1);
    assert.equal(srcMatch.items[0].isDirectory, true);
    assert.equal(srcMatch.items[0].insertText, 'src\\');
    assert.equal(srcMatch.commonInsertText, 'src\\');

    // Subdirectory completion preserves forward slash style
    const subMatch = completePath({ cwd: tmpDir, token: 'src/m', platform: 'win32' });
    assert.equal(subMatch.items.length, 1);
    assert.equal(subMatch.items[0].insertText, 'src/main/');

    // Multiple matches compute longest common prefix
    const multiMatch = completePath({ cwd: tmpDir, token: 'scr', platform: 'win32' });
    assert.equal(multiMatch.items.length, 2);
    assert.equal(multiMatch.commonInsertText, 'script-');

    // Names with spaces are auto-quoted
    const spaceMatch = completePath({ cwd: tmpDir, token: 'my', platform: 'win32' });
    assert.equal(spaceMatch.items.length, 1);
    assert.equal(spaceMatch.items[0].insertText, '"my folder\\"');

    // Quoted input preserves quote style
    const quotedMatch = completePath({ cwd: tmpDir, token: "'my ", platform: 'win32' });
    assert.equal(quotedMatch.items.length, 1);
    assert.equal(quotedMatch.items[0].insertText, "'my folder\\'");

    // Dotfiles hidden unless prefix starts with '.'
    const emptyRes = completePath({ cwd: tmpDir, token: '', platform: 'win32' });
    assert.equal(emptyRes.items.some((i) => i.label === '.env'), false);
    const dotRes = completePath({ cwd: tmpDir, token: '.', platform: 'win32' });
    assert.equal(dotRes.items.some((i) => i.label === '.env'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('completePath uses zsh quoting on macOS', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-pathcomp-zsh-'));
  const complete = (token) => completePath({ cwd: tmpDir, token, platform: 'darwin', homeDir: tmpDir });
  try {
    fs.mkdirSync(path.join(tmpDir, 'my folder'));
    fs.writeFileSync(path.join(tmpDir, 'my folder', "it's $5.txt"), '');
    fs.mkdirSync(path.join(tmpDir, 'データ'.normalize('NFD')));

    assert.equal(complete('my').commonInsertText, 'my\\ folder/');
    assert.equal(complete('my\\ folder/it').commonInsertText, "my\\ folder/it\\'s\\ \\$5.txt");
    assert.equal(complete("'my folder/it").commonInsertText, "'my folder/it'\\''s $5.txt'");
    assert.equal(complete('"my folder/it').commonInsertText, '"my folder/it\'s \\$5.txt"');
    assert.equal(complete('~/my').commonInsertText, '~/my\\ folder/');
    assert.equal(complete('デ'.normalize('NFC')).items.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
