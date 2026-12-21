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

  // Deduplicate keeping the most recent occurrence first.
  const seen = new Set();
  const newestFirst = [];
  for (let i = commands.length - 1; i >= 0; i -= 1) {
    const cmd = commands[i];
    if (seen.has(cmd)) {
      continue;
    }
    seen.add(cmd);
    newestFirst.push(cmd);
    if (newestFirst.length >= maxEntries) {
      break;
    }
  }

  return newestFirst;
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

class ShellHistoryStore {
  constructor(options = {}) {
    this.historyPath =
      options.historyPath !== undefined ? options.historyPath : resolvePsReadLineHistoryPath(options);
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
        const raw = fs.readFileSync(this.historyPath, 'utf8');
        this._cachedEntries = parsePsReadLineHistory(raw, { maxEntries: this.maxEntries });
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
}

module.exports = {
  DEFAULT_MAX_HISTORY_ENTRIES,
  resolvePsReadLineHistoryPath,
  parsePsReadLineHistory,
  formatPsReadLineEntry,
  ShellHistoryStore,
};
