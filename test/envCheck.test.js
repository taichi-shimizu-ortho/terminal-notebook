'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkEnvironment, findExecutableInPath } = require('../src/main/envCheck');

test('findExecutableInPath locates executable files and skips non-executable ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-env-'));
  try {
    const execFile = path.join(dir, 'mytool');
    const nonExecFile = path.join(dir, 'plainfile');
    fs.writeFileSync(execFile, '#!/bin/sh\necho hi\n', { mode: 0o755 });
    fs.writeFileSync(nonExecFile, 'not executable', { mode: 0o644 });

    assert.equal(findExecutableInPath('mytool', dir), execFile);
    assert.equal(findExecutableInPath('plainfile', dir), null);
    assert.equal(findExecutableInPath('missing', dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkEnvironment reports node, npm, uv, and /bin/zsh without spawning commands', () => {
  const info = checkEnvironment(process.env, '/bin/zsh');
  assert.equal(info.shell, '/bin/zsh');
  assert.equal(info.shellAvailable, true);
  assert.equal(info.tools.node.found, true);
  assert.equal(info.tools.npm.found, true);
  assert.equal(info.tools.uv.optional, true);
  assert.ok(typeof info.checkCommand === 'string' && info.checkCommand.includes('node -v'));
});
