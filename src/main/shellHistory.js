'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_MAX_HISTORY_ENTRIES = 5000;

/**
 * Resolves the default PSReadLine ConsoleHost_history.txt path on Windows.
 * Returns null on non-Windows platforms.
 */
function resolvePsReadLineHistoryPath(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') {
    return null;
  }
  const env = options.env || process.env;
  const homeDir = options.homeDir || os.homedir();
  const appData =
    (env && typeof env.APPDATA === 'string' && env.APPDATA.trim()) ||
    (homeDir ? path.join(homeDir, 'AppData', 'Roaming') : '');
  if (!appData) {
    return null;
  }
  return path.join(appData, 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine', 'ConsoleHost_history.txt');
}

/**
 * Resolves the history file and format of the user's own shell:
 * PSReadLine on Windows, zsh on macOS, nothing elsewhere.
 */
function resolveShellHistorySource(options = {}) {
  const platform = options.platform || process.platform;
  if (platform === 'win32') {
    return { path: resolvePsReadLineHistoryPath(options), format: 'psreadline' };
  }
  if (platform === 'darwin') {
    const env = options.env || process.env;
    const dir = (env && env.ZDOTDIR) || options.homeDir || os.homedir();
    return { path: dir ? path.join(dir, '.zsh_history') : null, format: 'zsh' };
  }
  return { path: null, format: 'psreadline' };
}

/**
 * Returns commands newest-first, keeping only the most recent copy of each.
 */
function newestFirstUnique(commands, maxEntries = DEFAULT_MAX_HISTORY_ENTRIES) {
  const seen = new Set();
  const newestFirst = [];
  for (let i = commands.length - 1; i >= 0 && newestFirst.length < maxEntries; i -= 1) {
    const cmd = commands[i];
    if (!seen.has(cmd)) {
      seen.add(cmd);
      newestFirst.push(cmd);
    }
  }
  return newestFirst;
}

/**
 * Parses PSReadLine ConsoleHost_history.txt content into a newest-first,
 * deduplicated list of commands.
 *
 * PSReadLine stores multiline commands by placing a trailing backtick (`) at
 * the end of each continued line.
 */
function parsePsReadLineHistory(rawText, options = {}) {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return [];
  }
  const maxEntries =
    typeof options.maxEntries === 'number' && options.maxEntries > 0
      ? Math.floor(options.maxEntries)
      : DEFAULT_MAX_HISTORY_ENTRIES;

  // Strip optional UTF-8 BOM and normalize line endings.
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n');

  const commands = [];
  let buffer = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (line.endsWith('`') && i < rawLines.length - 1) {
      buffer.push(line.slice(0, -1));
      continue;
    }

    if (buffer.length > 0) {
      buffer.push(line);
      const joined = buffer.join('\n').trim();
      buffer = [];
      if (joined.length > 0) {
        commands.push(joined);
      }
    } else {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        commands.push(line.replace(/\s+$/, ''));
      }
    }
  }

  if (buffer.length > 0) {
    const joined = buffer.join('\n').trim();
    if (joined.length > 0) {
      commands.push(joined);
    }
  }

  return newestFirstUnique(commands, maxEntries);
}

/**
 * Formats a command for appending to PSReadLine ConsoleHost_history.txt.
 * Internal newlines are escaped with a trailing backtick + CRLF.
 */
function formatPsReadLineEntry(command) {
  if (typeof command !== 'string') {
    return '';
  }
  const normalized = command.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
  if (normalized.trim().length === 0) {
    return '';
  }
  const escaped = normalized.replace(/\n/g, '`\r\n');
  return `${escaped}\r\n`;
}

// zsh "metafies" its history file: NUL and bytes 0x83-0xa2 are stored as 0x83 followed by the byte
// XOR 0x20. Japanese text is unreadable unless this is undone, and corrupts zsh's copy unless redone.
const ZSH_META = 0x83;

function zshUnmetafy(buffer) {
  const out = Buffer.alloc(buffer.length);
  let length = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === ZSH_META && i + 1 < buffer.length) {
      i += 1;
      out[length] = buffer[i] ^ 0x20;
    } else {
      out[length] = buffer[i];
    }
    length += 1;
  }
  return out.subarray(0, length);
}

function zshMetafy(buffer) {
  const out = [];
  for (const byte of buffer) {
    if (byte === 0 || (byte >= ZSH_META && byte <= 0xa2)) {
      out.push(ZSH_META, byte ^ 0x20);
    } else {
      out.push(byte);
    }
  }
  return Buffer.from(out);
}

const ZSH_EXTENDED_RE = /^: *\d+:\d+;/;

/**
 * Parses raw ~/.zsh_history bytes (plain or EXTENDED_HISTORY format) into a newest-first,
 * deduplicated command list. A newline inside a command is stored as backslash + newline.
 */
function parseZshHistory(rawBuffer, options = {}) {
  const lines = zshUnmetafy(rawBuffer).toString('utf8').split('\n');
  const commands = [];
  let extended = false;

  for (let i = 0; i < lines.length; i += 1) {
    let entry = lines[i];
    while (entry.endsWith('\\') && i + 1 < lines.length) {
      i += 1;
      entry = `${entry.slice(0, -1)}\n${lines[i]}`;
    }
    if (entry.length === 0) {
      continue;
    }
    extended = ZSH_EXTENDED_RE.test(entry);
    // zsh adds one space after a trailing backslash so it is not read as a continuation.
    const command = entry.replace(ZSH_EXTENDED_RE, '').replace(/(\\ *) $/, '$1').replace(/\n+$/, '');
    if (command.trim().length > 0) {
      commands.push(command);
    }
  }

  return { entries: newestFirstUnique(commands, options.maxEntries), extended };
}

/**
 * Encodes a command the way zsh itself writes it to ~/.zsh_history.
 */
function formatZshEntry(command, options = {}) {
  if (typeof command !== 'string') {
    return Buffer.alloc(0);
  }
  const normalized = command.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
  if (normalized.trim().length === 0) {
    return Buffer.alloc(0);
  }
  const prefix = options.extended ? `: ${Math.floor(Date.now() / 1000)}:0;` : '';
  const guard = /\\ *$/.test(normalized) ? ' ' : '';
  const text = `${prefix}${normalized.replace(/\n/g, '\\\n')}${guard}\n`;
  return zshMetafy(Buffer.from(text, 'utf8'));
}

/**
 * Runs `action` while holding the same "<file>.LOCK" symlink zsh uses, so an append cannot be lost
 * when a closing Terminal window rewrites the file. Returns false if zsh keeps holding the lock.
 */
function withZshHistoryLock(historyPath, action) {
  const lockPath = `${historyPath}.LOCK`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.symlinkSync(`/pid-${process.pid}/host-${os.hostname()}`, lockPath);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') {
        throw err;
      }
      if (attempt >= 5) {
        return false;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    action();
  } finally {
    fs.rmSync(lockPath, { force: true });
  }
  return true;
}

class ShellHistoryStore {
  constructor(options = {}) {
    const source =
      options.historyPath !== undefined
        ? { path: options.historyPath, format: options.format || 'psreadline' }
        : resolveShellHistorySource(options);
    this.historyPath = source.path;
    this.format = source.format;
    this._zshExtended = false;
    this.maxEntries =
      typeof options.maxEntries === 'number' && options.maxEntries > 0
        ? Math.floor(options.maxEntries)
        : DEFAULT_MAX_HISTORY_ENTRIES;
    this._cachedEntries = [];
    this._cachedMtimeMs = -1;
    this._cachedSize = -1;
  }

  getPath() {
    return this.historyPath;
  }

  readEntries() {
    if (!this.historyPath) {
      return { available: false, path: null, entries: [] };
    }

    try {
      const stat = fs.statSync(this.historyPath);
      if (!stat.isFile()) {
        return { available: false, path: this.historyPath, entries: [] };
      }
      if (stat.mtimeMs !== this._cachedMtimeMs || stat.size !== this._cachedSize) {
        const raw = fs.readFileSync(this.historyPath);
        if (this.format === 'zsh') {
          const parsed = parseZshHistory(raw, { maxEntries: this.maxEntries });
          this._cachedEntries = parsed.entries;
          this._zshExtended = parsed.extended;
        } else {
          this._cachedEntries = parsePsReadLineHistory(raw.toString('utf8'), { maxEntries: this.maxEntries });
        }
        this._cachedMtimeMs = stat.mtimeMs;
        this._cachedSize = stat.size;
      }
      return {
        available: true,
        path: this.historyPath,
        entries: this._cachedEntries.slice(),
      };
    } catch {
      return { available: false, path: this.historyPath, entries: [] };
    }
  }

  appendCommand(command) {
    if (!this.historyPath) {
      return { appended: false, reason: 'unsupported_platform' };
    }

    if (this.format === 'zsh') {
      return this._appendZshCommand(command);
    }

    const formatted = formatPsReadLineEntry(command);
    if (!formatted) {
      return { appended: false, reason: 'empty_command' };
    }

    try {
      const dir = path.dirname(this.historyPath);
      fs.mkdirSync(dir, { recursive: true });

      let prefix = '';
      if (fs.existsSync(this.historyPath)) {
        const stat = fs.statSync(this.historyPath);
        if (stat.size > 0) {
          const fd = fs.openSync(this.historyPath, 'r');
          try {
            const lastByte = Buffer.alloc(1);
            fs.readSync(fd, lastByte, 0, 1, stat.size - 1);
            if (lastByte[0] !== 0x0a) {
              prefix = '\r\n';
            }
          } finally {
            fs.closeSync(fd);
          }
        }
      }

      fs.appendFileSync(this.historyPath, `${prefix}${formatted}`, 'utf8');

      // Invalidate cache stat so subsequent read reflects exact file state,
      // and eagerly update in-memory newest-first list.
      const normalized = command.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
      this._cachedEntries = [
        normalized,
        ...this._cachedEntries.filter((entry) => entry !== normalized),
      ].slice(0, this.maxEntries);

      try {
        const stat = fs.statSync(this.historyPath);
        this._cachedMtimeMs = stat.mtimeMs;
        this._cachedSize = stat.size;
      } catch {
        this._cachedMtimeMs = -1;
        this._cachedSize = -1;
      }

      return { appended: true, path: this.historyPath };
    } catch (err) {
      return { appended: false, reason: err?.message || String(err) };
    }
  }

  _appendZshCommand(command) {
    this.readEntries(); // Refreshes the plain/extended format flag.
    const formatted = formatZshEntry(command, { extended: this._zshExtended });
    if (formatted.length === 0) {
      return { appended: false, reason: 'empty_command' };
    }
    try {
      const written = withZshHistoryLock(this.historyPath, () => {
        const fd = fs.openSync(this.historyPath, 'a+', 0o600);
        try {
          const { size } = fs.fstatSync(fd);
          const lastByte = Buffer.from('\n');
          if (size > 0) {
            fs.readSync(fd, lastByte, 0, 1, size - 1);
          }
          const separator = lastByte[0] === 0x0a ? '' : '\n';
          fs.writeSync(fd, Buffer.concat([Buffer.from(separator), formatted]));
        } finally {
          fs.closeSync(fd);
        }
      });
      return written ? { appended: true, path: this.historyPath } : { appended: false, reason: 'locked' };
    } catch (err) {
      return { appended: false, reason: err?.message || String(err) };
    }
  }
}

module.exports = {
  DEFAULT_MAX_HISTORY_ENTRIES,
  resolvePsReadLineHistoryPath,
  resolveShellHistorySource,
  parsePsReadLineHistory,
  formatPsReadLineEntry,
  parseZshHistory,
  formatZshEntry,
  ShellHistoryStore,
};
