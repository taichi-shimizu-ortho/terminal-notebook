'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SHELL = '/bin/zsh';

const CHECK_COMMAND = [
  'echo "PATH=$PATH"',
  'command -v node && node -v || echo "node: not found"',
  'command -v npm && npm -v || echo "npm: not found"',
  'command -v uv && uv --version || echo "uv: not found (optional)"',
].join('\n');

function findExecutableInPath(binaryName, pathValue = process.env.PATH || '') {
  if (!binaryName || typeof pathValue !== 'string') {
    return null;
  }

  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, binaryName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const stat = fs.statSync(candidate);
      if (stat.isFile()) {
        return candidate;
      }
    } catch {
      // Continue searching remaining PATH entries.
    }
  }
  return null;
}

function checkEnvironment(env = process.env, shell = DEFAULT_SHELL) {
  const pathValue = typeof env?.PATH === 'string' ? env.PATH : '';
  const pathEntries = pathValue.split(path.delimiter).filter(Boolean);

  const nodePath = findExecutableInPath('node', pathValue);
  const npmPath = findExecutableInPath('npm', pathValue);
  const uvPath = findExecutableInPath('uv', pathValue);

  let shellAvailable = false;
  try {
    fs.accessSync(shell, fs.constants.X_OK);
    shellAvailable = fs.statSync(shell).isFile();
  } catch {
    shellAvailable = false;
  }

  return {
    shell,
    shellAvailable,
    pathValue,
    pathEntries,
    tools: {
      node: { name: 'node', found: Boolean(nodePath), path: nodePath, optional: false },
      npm: { name: 'npm', found: Boolean(npmPath), path: npmPath, optional: false },
      uv: { name: 'uv', found: Boolean(uvPath), path: uvPath, optional: true },
    },
    checkCommand: CHECK_COMMAND,
  };
}

module.exports = {
  DEFAULT_SHELL,
  CHECK_COMMAND,
  findExecutableInPath,
  checkEnvironment,
};
