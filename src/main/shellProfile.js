'use strict';

const fs = require('node:fs');
const path = require('node:path');

const POSIX_SHELL = '/bin/zsh';
const COMMAND_ENV_VAR = 'TERMINAL_NOTEBOOK_COMMAND';

// Fixed script passed to PowerShell via -Command. The user's command travels in an environment
// variable instead of argv, so no quoting or escaping is ever applied to it. It is parsed only after
// UTF-8 output is configured, which keeps Japanese parse errors readable on non-UTF-8 code pages.
const POWERSHELL_BOOTSTRAP = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
try { [Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false } catch {}
$OutputEncoding = [Console]::OutputEncoding
$ProgressPreference = 'SilentlyContinue'
if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
$__tnSource = $env:${COMMAND_ENV_VAR}
Remove-Item Env:${COMMAND_ENV_VAR}
$__tnTokens = $null
$__tnErrors = $null
$null = [System.Management.Automation.Language.Parser]::ParseInput($__tnSource, [ref]$__tnTokens, [ref]$__tnErrors)
if ($__tnErrors.Count -gt 0) {
  foreach ($__tnError in $__tnErrors) {
    [Console]::Error.WriteLine("ParserError: line $($__tnError.Extent.StartLineNumber): $($__tnError.Message)")
  }
  exit 1
}
$global:__tnOk = $true
try {
  $__tnBlock = [scriptblock]::Create($__tnSource + "\`n\`n" + '$global:__tnOk = $?')
} catch {
  $__tnBlock = [scriptblock]::Create($__tnSource)
}
. $__tnBlock
# Not "exit": that would discard table output PowerShell has not formatted yet (e.g. from pwd).
$__tnCode = if ($global:__tnOk) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }
$Host.SetShouldExit($__tnCode)
`;

// Environment variable names are case-insensitive on Windows, but copies of process.env are not.
function getEnvValue(env, name, platform = process.platform) {
  if (!env) {
    return undefined;
  }
  if (platform !== 'win32') {
    return env[name];
  }
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findPwsh(env) {
  const candidates = [];
  const programFiles = getEnvValue(env, 'ProgramFiles', 'win32');
  if (programFiles) {
    candidates.push(path.win32.join(programFiles, 'PowerShell', '7', 'pwsh.exe'));
  }
  // Only absolute PATH entries: a relative one would resolve against the app's current directory.
  for (const dir of (getEnvValue(env, 'PATH', 'win32') || '').split(';')) {
    if (path.win32.isAbsolute(dir)) {
      candidates.push(path.win32.join(dir, 'pwsh.exe'));
    }
  }
  return candidates.find(isFile) || null;
}

function createPowerShellProfile(shell, label) {
  return {
    platform: 'win32',
    shell,
    label,
    buildLaunch(command, env) {
      const childEnv = { ...env, [COMMAND_ENV_VAR]: command };
      // Python otherwise encodes piped output with the legacy ANSI code page (e.g. cp932)
      // and buffers stdout when piped, hiding interactive input() prompts until exit.
      if (getEnvValue(env, 'PYTHONIOENCODING', 'win32') === undefined) {
        childEnv.PYTHONIOENCODING = 'utf-8';
      }
      if (getEnvValue(env, 'PYTHONUNBUFFERED', 'win32') === undefined) {
        childEnv.PYTHONUNBUFFERED = '1';
      }
      return {
        args: ['-NoLogo', '-NoProfile', '-Command', POWERSHELL_BOOTSTRAP],
        env: childEnv,
        // A detached child would open its own console window on Windows.
        options: { detached: false, windowsHide: true },
      };
    },
  };
}

function createPosixProfile(shell = POSIX_SHELL) {
  return {
    platform: 'posix',
    shell,
    label: `${shell} -c`,
    buildLaunch(command, env) {
      return {
        args: ['-c', command],
        env: { ...env },
        // Own process group, so Stop can signal the shell and its children together.
        options: { detached: true },
      };
    },
  };
}

function resolveShellProfile({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') {
    return createPosixProfile();
  }
  const pwsh = findPwsh(env);
  if (pwsh) {
    return createPowerShellProfile(pwsh, 'PowerShell 7 (pwsh)');
  }
  const systemRoot = getEnvValue(env, 'SystemRoot', 'win32') || 'C:\\Windows';
  return createPowerShellProfile(
    path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'Windows PowerShell 5.1',
  );
}

module.exports = {
  COMMAND_ENV_VAR,
  POSIX_SHELL,
  createPosixProfile,
  createPowerShellProfile,
  getEnvValue,
  resolveShellProfile,
};
