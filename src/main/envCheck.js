'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getEnvValue, resolveShellProfile } = require('./shellProfile');

const POSIX_CHECK_COMMAND = [
  'echo "PATH=$PATH"',
  'command -v node && node -v || echo "node: not found"',
  'command -v npm && npm -v || echo "npm: not found"',
  'command -v uv && uv --version || echo "uv: not found (optional)"',
].join('\n');

// npm.cmd rather than npm: npm.ps1 is blocked when the execution policy is Restricted.
const WINDOWS_CHECK_COMMAND = [
  '"PATH=$env:Path"',
  'foreach ($tool in "node", "npm.cmd", "uv") {',
  '  $found = Get-Command $tool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1',
  '  if ($found) { $found.Source; & $found.Source --version } else { "${tool}: not found" }',
  '}',
].join('\n');

function getCandidateNames(binaryName, env) {
  if (process.platform !== 'win32') {
    return [binaryName];
  }
  const extensions = (getEnvValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean)
    .map((ext) => ext.toLowerCase());
  return extensions.includes(path.extname(binaryName).toLowerCase())
    ? [binaryName]
    : extensions.map((ext) => `${binaryName}${ext}`);
}

function findExecutableInPath(binaryName, pathValue = getEnvValue(process.env, 'PATH') || '', env = process.env) {
  if (!binaryName || typeof pathValue !== 'string') {
    return null;
  }

  const names = getCandidateNames(binaryName, env);
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        const stat = fs.statSync(candidate);
        if (stat.isFile()) {
          return candidate;
        }
      } catch {
        // Continue searching remaining candidates.
      }
    }
  }
  return null;
}

function checkEnvironment(env = process.env, profile = resolveShellProfile({ env })) {
  const rawPath = getEnvValue(env, 'PATH');
  const pathValue = typeof rawPath === 'string' ? rawPath : '';
  const pathEntries = pathValue.split(path.delimiter).filter(Boolean);

  const nodePath = findExecutableInPath('node', pathValue, env);
  const npmPath = findExecutableInPath('npm', pathValue, env);
  const uvPath = findExecutableInPath('uv', pathValue, env);

  let shellAvailable = false;
  try {
    fs.accessSync(profile.shell, fs.constants.X_OK);
    shellAvailable = fs.statSync(profile.shell).isFile();
  } catch {
    shellAvailable = false;
  }

  return {
    shell: profile.shell,
    shellLabel: profile.label,
    shellAvailable,
    pathValue,
    pathEntries,
    tools: {
      node: { name: 'node', found: Boolean(nodePath), path: nodePath, optional: false },
      npm: { name: 'npm', found: Boolean(npmPath), path: npmPath, optional: false },
      uv: { name: 'uv', found: Boolean(uvPath), path: uvPath, optional: true },
    },
    checkCommand: profile.platform === 'win32' ? WINDOWS_CHECK_COMMAND : POSIX_CHECK_COMMAND,
  };
}

module.exports = {
  findExecutableInPath,
  checkEnvironment,
};
