'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SETTINGS_FILENAME = 'settings.json';
const HISTORY_FILENAME = 'history.json';
const DEFAULT_MAX_SAVED_RUNS = 100;

function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

function writePrivateJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  ensurePrivateDir(dir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {
    // Best effort on platforms that do not support chmod.
  }
  fs.renameSync(tmpPath, filePath);
}

function sanitizeStoredRun(run) {
  if (!run || typeof run !== 'object') {
    return null;
  }
  if (typeof run.id !== 'string' || typeof run.command !== 'string' || typeof run.cwd !== 'string') {
    return null;
  }
  return {
    id: run.id,
    sequence: Number.isInteger(run.sequence) && run.sequence > 0 ? run.sequence : 1,
    command: run.command,
    cwd: run.cwd,
    shell: typeof run.shell === 'string' ? run.shell : '/bin/zsh',
    startedAt: typeof run.startedAt === 'string' ? run.startedAt : new Date().toISOString(),
    finishedAt: typeof run.finishedAt === 'string' ? run.finishedAt : null,
    status: typeof run.status === 'string' ? run.status : 'completed',
    exitCode: typeof run.exitCode === 'number' ? run.exitCode : null,
    signal: typeof run.signal === 'string' ? run.signal : null,
    errorMessage: typeof run.errorMessage === 'string' ? run.errorMessage : null,
    stopRequested: Boolean(run.stopRequested),
    output: typeof run.output === 'string' ? run.output : '',
    capturedBytes: typeof run.capturedBytes === 'number' ? run.capturedBytes : 0,
    totalBytes: typeof run.totalBytes === 'number' ? run.totalBytes : 0,
    droppedBytes: typeof run.droppedBytes === 'number' ? run.droppedBytes : 0,
    truncated: Boolean(run.truncated),
    hasStderr: Boolean(run.hasStderr),
    maxOutputBytes: typeof run.maxOutputBytes === 'number' ? run.maxOutputBytes : 512 * 1024,
  };
}

class HistoryStore {
  constructor(options = {}) {
    if (!options.dataDir || typeof options.dataDir !== 'string') {
      throw new Error('HistoryStore requires a dataDir string.');
    }
    this.dataDir = options.dataDir;
    this.maxSavedRuns =
      typeof options.maxSavedRuns === 'number' && options.maxSavedRuns > 0
        ? Math.floor(options.maxSavedRuns)
        : DEFAULT_MAX_SAVED_RUNS;
    this.settingsPath = path.join(this.dataDir, SETTINGS_FILENAME);
    this.historyPath = path.join(this.dataDir, HISTORY_FILENAME);
    this._enabled = this._readEnabledSetting();
  }

  _readEnabledSetting() {
    try {
      if (!fs.existsSync(this.settingsPath)) {
        return false;
      }
      const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
      return Boolean(parsed && parsed.historyEnabled === true);
    } catch {
      return false;
    }
  }

  _readStoredRunsRaw() {
    if (!fs.existsSync(this.historyPath)) {
      return [];
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      const rawRuns = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.runs) ? parsed.runs : [];
      return rawRuns.map(sanitizeStoredRun).filter(Boolean);
    } catch {
      return [];
    }
  }

  isEnabled() {
    return this._enabled;
  }

  getStatus() {
    const existsOnDisk = fs.existsSync(this.historyPath);
    const savedCount = existsOnDisk ? this._readStoredRunsRaw().length : 0;
    return {
      enabled: this._enabled,
      existsOnDisk,
      savedCount,
      historyPath: this.historyPath,
      maxSavedRuns: this.maxSavedRuns,
    };
  }

  loadRuns() {
    if (!this._enabled) {
      return [];
    }
    return this._readStoredRunsRaw();
  }

  setEnabled(enabled, currentRuns = []) {
    const next = Boolean(enabled);
    this._enabled = next;
    writePrivateJsonAtomic(this.settingsPath, {
      version: 1,
      historyEnabled: next,
      updatedAt: new Date().toISOString(),
    });
    if (next && Array.isArray(currentRuns) && currentRuns.length > 0) {
      this.saveRuns(currentRuns);
    }
    return this.getStatus();
  }

  saveRuns(runs) {
    if (!this._enabled || !Array.isArray(runs)) {
      return false;
    }
    const completedRuns = runs
      .filter((r) => r && r.status !== 'running')
      .map(sanitizeStoredRun)
      .filter(Boolean)
      .slice(-this.maxSavedRuns);

    writePrivateJsonAtomic(this.historyPath, {
      version: 1,
      savedAt: new Date().toISOString(),
      runs: completedRuns,
    });
    return true;
  }

  deleteHistory() {
    if (fs.existsSync(this.historyPath)) {
      fs.rmSync(this.historyPath, { force: true });
    }
    return this.getStatus();
  }
}

module.exports = {
  HistoryStore,
  SETTINGS_FILENAME,
  HISTORY_FILENAME,
  DEFAULT_MAX_SAVED_RUNS,
};
