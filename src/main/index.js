'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, clipboard, dialog, ipcMain } = require('electron');
const { CommandRunner } = require('./runner');
const { checkEnvironment } = require('./envCheck');
const { HistoryStore } = require('./historyStore');
const { ShellHistoryStore } = require('./shellHistory');
const { completePath } = require('./pathComplete');

const RENDERER_INDEX_PATH = path.join(__dirname, '../renderer/index.html');
const RENDERER_INDEX_URL = pathToFileURL(RENDERER_INDEX_PATH).href;

function isTrustedSender(event, mainWindow) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  if (!event || !event.senderFrame) {
    return false;
  }
  if (event.sender !== mainWindow.webContents) {
    return false;
  }
  if (event.senderFrame !== mainWindow.webContents.mainFrame) {
    return false;
  }
  return event.senderFrame.url === RENDERER_INDEX_URL;
}

function resolveDefaultDialogPath(homeDir = os.homedir()) {
  if (typeof homeDir !== 'string' || homeDir.trim().length === 0) {
    return undefined;
  }
  const uvEnvsDir = path.join(homeDir, 'uv-envs');
  try {
    if (fs.statSync(uvEnvsDir).isDirectory()) {
      return uvEnvsDir;
    }
  } catch {
    // Fall back if ~/uv-envs does not exist.
  }
  try {
    if (fs.statSync(homeDir).isDirectory()) {
      return homeDir;
    }
  } catch {
    // Let Electron fall back to the OS default.
  }
  return undefined;
}

function getBrowserWindowOptions(preloadPath) {
  return {
    width: 1080,
    height: 820,
    minWidth: 760,
    minHeight: 560,
    title: 'Terminal Notebook',
    backgroundColor: '#f6f7f9',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  };
}

let mainWindow = null;
let historyStore = null;
const shellHistoryStore = new ShellHistoryStore();
const runner = new CommandRunner();

function sendRunEvent(type, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('tn:run-event', { type, payload });
  }
}

runner.on('run:created', (run) => sendRunEvent('created', run));
runner.on('run:chunk', (chunk) => sendRunEvent('chunk', chunk));
runner.on('run:stdin-closed', (info) => sendRunEvent('stdin-closed', info));
runner.on('run:finalized', (run) => {
  if (historyStore && historyStore.isEnabled()) {
    try {
      historyStore.saveRuns(runner.listRuns());
      sendRunEvent('history-updated', historyStore.getStatus());
    } catch {
      // Do not break run finalization if disk write fails.
    }
  }
  sendRunEvent('finalized', run);
});

function initHistoryStore() {
  const dataDir = path.join(app.getPath('userData'), 'terminal-notebook-data');
  historyStore = new HistoryStore({ dataDir });
  if (historyStore.isEnabled()) {
    runner.hydrateRuns(historyStore.loadRuns());
  }
}

function createWindow() {
  const preloadPath = path.join(__dirname, '../preload/index.js');
  mainWindow = new BrowserWindow({
    ...getBrowserWindowOptions(preloadPath),
    show: false,
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (targetUrl !== RENDERER_INDEX_URL) {
      event.preventDefault();
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    mainWindow.show();
    mainWindow.focus();
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
  });

  mainWindow.loadFile(RENDERER_INDEX_PATH);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers() {
  ipcMain.handle('tn:get-initial-state', (event) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    return {
      platform: process.platform,
      shell: runner.shell,
      maxOutputBytes: runner.maxOutputBytes,
      activeRunId: runner.getActiveRunId(),
      runs: runner.listRuns(),
      environment: checkEnvironment(process.env, runner.profile),
      history: historyStore ? historyStore.getStatus() : null,
      shellHistory: shellHistoryStore.readEntries(),
    };
  });

  ipcMain.handle('tn:check-environment', (event) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    return checkEnvironment(process.env, runner.profile);
  });

  ipcMain.handle('tn:get-shell-history', (event) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    return shellHistoryStore.readEntries();
  });

  ipcMain.handle('tn:complete-path', (event, request) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (!request || typeof request !== 'object') {
      throw new Error('Invalid path completion request.');
    }
    const { cwd, token } = request;
    if (typeof cwd !== 'string' || typeof token !== 'string') {
      throw new Error('cwd and token must be strings.');
    }
    return completePath({ cwd, token });
  });

  ipcMain.handle('tn:select-directory', async (event) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    const defaultPath = resolveDefaultDialogPath();
    const dialogOptions = {
      title: 'Choose Working Directory',
      properties: ['openDirectory'],
    };
    if (defaultPath) {
      dialogOptions.defaultPath = defaultPath;
    }
    const result = await dialog.showOpenDialog(mainWindow, dialogOptions);
    if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
      return { canceled: true, path: null };
    }
    return { canceled: false, path: result.filePaths[0] };
  });

  ipcMain.handle('tn:run-command', (event, request) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (!request || typeof request !== 'object') {
      throw new Error('Invalid run request.');
    }
    const { command, cwd } = request;
    if (typeof command !== 'string' || command.trim().length === 0) {
      throw new Error('Please paste or enter a command before clicking Run.');
    }
    if (typeof cwd !== 'string' || cwd.trim().length === 0) {
      throw new Error('Please choose a working directory before clicking Run.');
    }
    const run = runner.start({ command, cwd });
    if (run && run.status !== 'launch_error') {
      shellHistoryStore.appendCommand(command);
    }
    return run;
  });

  ipcMain.handle('tn:stop-run', (event, runId) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (runId !== undefined && runId !== null && typeof runId !== 'string') {
      throw new Error('Invalid runId.');
    }
    return runner.stop(runId || undefined);
  });

  ipcMain.handle('tn:send-input', (event, request) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (!request || typeof request !== 'object') {
      throw new Error('Invalid stdin input request.');
    }
    const { runId, text } = request;
    if (runId !== undefined && runId !== null && typeof runId !== 'string') {
      throw new Error('Invalid runId.');
    }
    if (typeof text !== 'string') {
      throw new Error('Input text must be a string.');
    }
    return runner.sendInput({ runId: runId || undefined, text, appendNewline: true });
  });

  ipcMain.handle('tn:close-stdin', (event, runId) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (runId !== undefined && runId !== null && typeof runId !== 'string') {
      throw new Error('Invalid runId.');
    }
    return runner.closeStdin(runId || undefined);
  });

  ipcMain.handle('tn:copy-text', (event, text) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (typeof text !== 'string') {
      throw new Error('Clipboard content must be a string.');
    }
    clipboard.writeText(text);
    return { ok: true, length: text.length };
  });

  ipcMain.handle('tn:set-history-enabled', (event, enabled) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (typeof enabled !== 'boolean') {
      throw new Error('enabled must be a boolean.');
    }
    if (!historyStore) {
      throw new Error('History store is not initialized.');
    }
    const status = historyStore.setEnabled(enabled, runner.listRuns());
    return { history: status };
  });

  ipcMain.handle('tn:delete-history', async (event, options = {}) => {
    if (!isTrustedSender(event, mainWindow)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (!historyStore) {
      throw new Error('History store is not initialized.');
    }
    const clearMemory = options && typeof options === 'object' ? Boolean(options.clearMemory) : true;
    const status = historyStore.deleteHistory();
    const runs = clearMemory ? runner.clearFinishedRuns() : runner.listRuns();
    return {
      history: status,
      runs,
      activeRunId: runner.getActiveRunId(),
    };
  });
}

app.whenReady().then(() => {
  initHistoryStore();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  runner.dispose();
});

app.on('window-all-closed', () => {
  runner.dispose();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

module.exports = {
  RENDERER_INDEX_PATH,
  RENDERER_INDEX_URL,
  resolveDefaultDialogPath,
  getBrowserWindowOptions,
  isTrustedSender,
};
