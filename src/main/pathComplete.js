'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_DIR_ENTRIES = 500;
const MAX_COMPLETION_ITEMS = 40;
const NEEDS_QUOTING_RE = /[\s&()[\]{}^=;!'+,`~$#]/;

function longestCommonPrefix(strings, caseInsensitive) {
  if (!Array.isArray(strings) || strings.length === 0) {
    return '';
  }
  let prefix = strings[0];
  for (let i = 1; i < strings.length; i += 1) {
    const candidate = strings[i];
    let j = 0;
    const maxLen = Math.min(prefix.length, candidate.length);
    while (j < maxLen) {
      const a = caseInsensitive ? prefix[j].toLowerCase() : prefix[j];
      const b = caseInsensitive ? candidate[j].toLowerCase() : candidate[j];
      if (a !== b) {
        break;
      }
      j += 1;
    }
    prefix = prefix.slice(0, j);
    if (!prefix) {
      break;
    }
  }
  return prefix;
}

// Reads a partially typed zsh word: backslash escapes outside quotes, none inside single quotes.
function unescapePosixToken(raw, quote) {
  if (quote === "'") {
    return raw.replace(/'\\''/g, "'");
  }
  return raw.replace(quote === '"' ? /\\(["\\$`])/g : /\\([\s\S])/g, '$1');
}

function formatPosixToken(rawPath, quote, { close = true } = {}) {
  const end = close ? quote : '';
  if (quote === "'") {
    return `'${rawPath.replace(/'/g, "'\\''")}${end}`;
  }
  if (quote === '"') {
    return `"${rawPath.replace(/["\\$`]/g, '\\$&')}${end}`;
  }
  // A leading ~/ must stay unescaped, or zsh would not expand it.
  const home = rawPath.startsWith('~/') ? '~/' : '';
  return home + rawPath.slice(home.length).replace(/[^\w@%+:,./\-\u0080-\uffff]/g, '\\$&');
}

function formatCompletedToken(rawPath, preferredQuote) {
  const quote = preferredQuote === "'" || preferredQuote === '"' ? preferredQuote : '';
  if (quote) {
    if (quote === "'") {
      return `'${rawPath.replace(/'/g, "''")}'`;
    }
    return `"${rawPath.replace(/"/g, '`"')}"`;
  }
  if (NEEDS_QUOTING_RE.test(rawPath)) {
    return `"${rawPath.replace(/"/g, '`"')}"`;
  }
  return rawPath;
}

/**
 * Completes a partial filesystem path token relative to `cwd`.
 * Non-recursive single-directory scan for fast Tab completion.
 */
function completePath(options = {}) {
  const cwd = typeof options.cwd === 'string' ? options.cwd.trim() : '';
  const token = typeof options.token === 'string' ? options.token : '';
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const isWin = platform === 'win32';
  const defaultSep = isWin ? '\\' : '/';

  if (!cwd) {
    return { items: [], commonInsertText: null };
  }

  let quote = '';
  let raw = token;
  if (raw.startsWith('"') || raw.startsWith("'")) {
    quote = raw[0];
    raw = raw.slice(1);
    if (raw.endsWith(quote)) {
      raw = raw.slice(0, -1);
    }
  }
  if (!isWin) {
    raw = unescapePosixToken(raw, quote);
  }
  const format = isWin ? formatCompletedToken : formatPosixToken;

  // Split directory prefix vs partial basename.
  const lastSlash = raw.lastIndexOf('/');
  const lastBackslash = isWin ? raw.lastIndexOf('\\') : -1;
  const lastSepIdx = Math.max(lastSlash, lastBackslash);

  const dirPrefix = lastSepIdx >= 0 ? raw.slice(0, lastSepIdx + 1) : '';
  const basePrefix = lastSepIdx >= 0 ? raw.slice(lastSepIdx + 1) : raw;
  const sep = lastSepIdx >= 0 ? raw[lastSepIdx] : defaultSep;

  let searchDir;
  if (!dirPrefix) {
    searchDir = cwd;
  } else if (dirPrefix === '~/' || (isWin && dirPrefix === '~\\')) {
    searchDir = homeDir;
  } else if (dirPrefix.startsWith('~/') || (isWin && dirPrefix.startsWith('~\\'))) {
    searchDir = path.resolve(homeDir, dirPrefix.slice(2));
  } else {
    searchDir = path.resolve(cwd, dirPrefix);
  }

  let dirEntries;
  try {
    dirEntries = fs.readdirSync(searchDir, { withFileTypes: true });
  } catch {
    return { items: [], commonInsertText: null };
  }

  const lowerPrefix = basePrefix.toLowerCase();
  // macOS may store Japanese names decomposed (NFD) while the keyboard types them composed (NFC).
  const nfcPrefix = basePrefix.normalize('NFC');
  const showDotFiles = basePrefix.startsWith('.');
  const matched = [];

  for (let i = 0; i < dirEntries.length && i < MAX_DIR_ENTRIES; i += 1) {
    const entry = dirEntries[i];
    const name = entry.name;
    if (!showDotFiles && name.startsWith('.')) {
      continue;
    }

    const isMatch = isWin
      ? name.toLowerCase().startsWith(lowerPrefix)
      : name.normalize('NFC').startsWith(nfcPrefix);

    if (!isMatch) {
      continue;
    }

    let isDirectory = entry.isDirectory();
    if (!isDirectory && entry.isSymbolicLink()) {
      try {
        isDirectory = fs.statSync(path.join(searchDir, name)).isDirectory();
      } catch {
        isDirectory = false;
      }
    }

    const rawCompleted = `${dirPrefix}${name}${isDirectory ? sep : ''}`;
    matched.push({
      name,
      isDirectory,
      rawCompleted,
      label: `${name}${isDirectory ? sep : ''}`,
      insertText: format(rawCompleted, quote),
    });
  }

  // Sort directories first, then alphabetically (case-insensitive).
  matched.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  if (matched.length === 0) {
    return { items: [], commonInsertText: null };
  }

  const items = matched.slice(0, MAX_COMPLETION_ITEMS).map((m) => ({
    label: m.label,
    insertText: m.insertText,
    isDirectory: m.isDirectory,
    rawPath: m.rawCompleted,
  }));

  let commonInsertText = null;
  if (matched.length === 1) {
    commonInsertText = matched[0].insertText;
  } else {
    const lcp = longestCommonPrefix(
      matched.map((m) => m.rawCompleted),
      isWin,
    );
    if (lcp.length > raw.length) {
      if (!isWin) {
        commonInsertText = formatPosixToken(lcp, quote, { close: false });
      } else {
        commonInsertText = quote ? `${quote}${lcp}` : formatCompletedToken(lcp, '');
      }
    }
  }

  return { items, commonInsertText };
}

module.exports = {
  completePath,
  longestCommonPrefix,
  formatCompletedToken,
};
