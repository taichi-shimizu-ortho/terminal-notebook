'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const VALID_EVENT_TYPES = new Set(['created', 'chunk', 'stdin-closed', 'finalized', 'history-updated']);

const api = Object.freeze({
  getInitialState() {
    return ipcRenderer.invoke('tn:get-initial-state');
  },

  checkEnvironment() {
    return ipcRenderer.invoke('tn:check-environment');
  },

  getShellHistory() {
    return ipcRenderer.invoke('tn:get-shell-history');
  },

  completePath(payload) {
    if (!payload || typeof payload !== 'object') {
      return Promise.reject(new Error('Invalid path completion payload.'));
    }
    const { cwd, token } = payload;
    if (typeof cwd !== 'string' || typeof token !== 'string') {
      return Promise.reject(new Error('cwd and token must be strings.'));
    }
    return ipcRenderer.invoke('tn:complete-path', { cwd, token });
  },

  selectDirectory() {
    return ipcRenderer.invoke('tn:select-directory');
  },

  runCommand(payload) {
    if (!payload || typeof payload !== 'object') {
      return Promise.reject(new Error('Invalid run payload.'));
    }
    const { command, cwd } = payload;
    if (typeof command !== 'string' || typeof cwd !== 'string') {
      return Promise.reject(new Error('command and cwd must be strings.'));
    }
    return ipcRenderer.invoke('tn:run-command', { command, cwd });
  },

  stopRun(runId) {
    if (runId !== undefined && runId !== null && typeof runId !== 'string') {
      return Promise.reject(new Error('runId must be a string.'));
    }
    return ipcRenderer.invoke('tn:stop-run', runId ?? null);
  },

  sendInput(payload) {
    if (!payload || typeof payload !== 'object') {
      return Promise.reject(new Error('Invalid stdin payload.'));
    }
    const { runId, text } = payload;
    if (runId !== undefined && runId !== null && typeof runId !== 'string') {
      return Promise.reject(new Error('runId must be a string.'));
    }
    if (typeof text !== 'string') {
      return Promise.reject(new Error('text must be a string.'));
    }
    return ipcRenderer.invoke('tn:send-input', { runId: runId ?? null, text });
  },

  closeStdin(runId) {
    if (runId !== undefined && runId !== null && typeof runId !== 'string') {
      return Promise.reject(new Error('runId must be a string.'));
    }
    return ipcRenderer.invoke('tn:close-stdin', runId ?? null);
  },

  copyText(text) {
    if (typeof text !== 'string') {
      return Promise.reject(new Error('text must be a string.'));
    }
    return ipcRenderer.invoke('tn:copy-text', text);
  },

  setHistoryEnabled(enabled) {
    if (typeof enabled !== 'boolean') {
      return Promise.reject(new Error('enabled must be a boolean.'));
    }
    return ipcRenderer.invoke('tn:set-history-enabled', enabled);
  },

  deleteHistory(options = { clearMemory: true }) {
    const clearMemory = options && typeof options === 'object' ? Boolean(options.clearMemory) : true;
    return ipcRenderer.invoke('tn:delete-history', { clearMemory });
  },

  onRunEvent(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('onRunEvent listener must be a function.');
    }
    const wrapped = (_event, message) => {
      if (!message || typeof message !== 'object' || !VALID_EVENT_TYPES.has(message.type)) {
        return;
      }
      listener(message);
    };
    ipcRenderer.on('tn:run-event', wrapped);
    return () => {
      ipcRenderer.removeListener('tn:run-event', wrapped);
    };
  },
});

contextBridge.exposeInMainWorld('terminalNotebook', api);
