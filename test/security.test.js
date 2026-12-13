'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('main process BrowserWindow security configuration enforces isolation and disables Node in renderer', () => {
  const mainSource = fs.readFileSync(path.join(ROOT, 'src/main/index.js'), 'utf8');
  assert.match(mainSource, /contextIsolation:\s*true/);
  assert.match(mainSource, /nodeIntegration:\s*false/);
  assert.match(mainSource, /sandbox:\s*true/);
  assert.match(mainSource, /webSecurity:\s*true/);
  assert.match(mainSource, /setWindowOpenHandler/);
  assert.match(mainSource, /will-navigate/);
  assert.equal(
    /require\.main\s*===\s*module/.test(mainSource),
    false,
    'Electron main entry must not gate app.whenReady() behind require.main === module',
  );
});

test('renderer never injects untrusted output as HTML', () => {
  for (const relPath of ['src/renderer/renderer.js', 'src/renderer/runUtils.js']) {
    const source = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.equal(/\binnerHTML\b/.test(source), false, `${relPath} must not use innerHTML`);
    assert.equal(/\bouterHTML\b/.test(source), false, `${relPath} must not use outerHTML`);
    assert.equal(/\binsertAdjacentHTML\b/.test(source), false, `${relPath} must not use insertAdjacentHTML`);
    assert.equal(/\bdocument\.write\b/.test(source), false, `${relPath} must not use document.write`);
    assert.equal(/\beval\s*\(/.test(source), false, `${relPath} must not use eval`);
  }
});

test('renderer HTML declares a strict Content-Security-Policy', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
  assert.match(html, /http-equiv="Content-Security-Policy"/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /style-src 'self'/);
});
