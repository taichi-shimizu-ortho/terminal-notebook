'use strict';

(() => {
  const api = window.terminalNotebook;
  const utils = window.TerminalNotebookUtils;
  if (!api) {
    throw new Error('terminalNotebook bridge is unavailable.');
  }
  if (!utils) {
    throw new Error('TerminalNotebookUtils is unavailable.');
  }

  const MAX_RENDERED_HIGHLIGHTS = 2000;

  const els = {
    shellPill: document.getElementById('shell-pill'),
    historyModePill: document.getElementById('history-mode-pill'),
    findToggleBtn: document.getElementById('find-toggle-btn'),
    historyToggleBtn: document.getElementById('history-toggle-btn'),
    historyDot: document.getElementById('history-dot'),
    historyPanel: document.getElementById('history-panel'),
    historyEnabledCheckbox: document.getElementById('history-enabled-checkbox'),
    historyStatusText: document.getElementById('history-status-text'),
    historyPathText: document.getElementById('history-path-text'),
    deleteHistoryBtn: document.getElementById('delete-history-btn'),
    cancelDeleteHistoryBtn: document.getElementById('cancel-delete-history-btn'),
    envToggleBtn: document.getElementById('env-toggle-btn'),
    envDot: document.getElementById('env-dot'),
    envPanel: document.getElementById('env-panel'),
    envRefreshBtn: document.getElementById('env-refresh-btn'),
    envInsertCmdBtn: document.getElementById('env-insert-cmd-btn'),
    envTools: document.getElementById('env-tools'),
    envPathList: document.getElementById('env-path-list'),
    findBar: document.getElementById('find-bar'),
    findTargetLabel: document.getElementById('find-target-label'),
    findInput: document.getElementById('find-input'),
    findCaseBtn: document.getElementById('find-case-btn'),
    findCount: document.getElementById('find-count'),
    findPrevBtn: document.getElementById('find-prev-btn'),
    findNextBtn: document.getElementById('find-next-btn'),
    findCloseBtn: document.getElementById('find-close-btn'),
    chooseFolderBtn: document.getElementById('choose-folder-btn'),
    cwdDisplay: document.getElementById('cwd-display'),
    commandInput: document.getElementById('command-input'),
    commandGhost: document.getElementById('command-ghost'),
    composerAssist: document.getElementById('composer-assist'),
    assistModeLabel: document.getElementById('assist-mode-label'),
    assistSearchInput: document.getElementById('assist-search-input'),
    assistCount: document.getElementById('assist-count'),
    assistCloseBtn: document.getElementById('assist-close-btn'),
    assistList: document.getElementById('assist-list'),
    assistFooter: document.getElementById('assist-footer'),
    runBtn: document.getElementById('run-btn'),
    runStepsBtn: document.getElementById('run-steps-btn'),
    stopBtn: document.getElementById('stop-btn'),
    historySearchBtn: document.getElementById('history-search-btn'),
    clearEditorBtn: document.getElementById('clear-editor-btn'),
    composerStatus: document.getElementById('composer-status'),
    composerError: document.getElementById('composer-error'),
    runCount: document.getElementById('run-count'),
    emptyRunsState: document.getElementById('empty-runs-state'),
    runsList: document.getElementById('runs-list'),
  };

  const state = {
    isWindows: false,
    isMac: false,
    // macOS: gray text after the caret, like zsh-autosuggestions. Windows uses the popup instead.
    inlineSuggestion: '',
    cwd: '',
    activeRunId: null,
    startingRun: false,
    // Set while the commands of a script run one after another: { index, total, canceled }.
    stepRun: null,
    stepLabels: new Map(), // runId -> "Step 1/4 · comment"
    finalizeWaiters: new Map(), // runId -> callback receiving the finished run
    selectedRunId: null,
    environment: null,
    history: null,
    confirmDeleteHistory: false,
    runs: new Map(), // runId -> run state object
    cards: new Map(), // runId -> DOM refs
    pendingOutputRender: new Set(),
    rafScheduled: false,
    shellHistory: [],
    sessionCommands: [],
    commandHistory: [],
    suppressNextPredictOnPaste: false,
    tabRequestSeq: 0,
    assist: {
      open: false,
      mode: null, // 'predict' | 'search' | 'path' | null
      items: [],
      total: 0,
      activeIndex: -1,
      pathRange: null,
    },
    historyBrowse: {
      active: false,
      draft: '',
      matches: [],
      index: -1,
    },
    find: {
      open: false,
      query: '',
      caseSensitive: false,
      matches: [],
      currentIndex: -1,
      highlightedRunId: null,
    },
  };

  // index.html carries the macOS wording; swap it on Windows.
  function applyPlatformText(platform) {
    state.isWindows = platform === 'win32';
    state.isMac = platform === 'darwin';
    if (!state.isWindows) {
      return;
    }
    els.findToggleBtn.textContent = 'Find (Ctrl+F)';
    els.findToggleBtn.title = 'Find in selected run (Ctrl+F)';
    for (const el of document.querySelectorAll('[data-windows-text]')) {
      el.textContent = el.dataset.windowsText;
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return '0 B';
    }
    if (bytes < 1024) {
      return `${bytes} B`;
    }
    const kib = bytes / 1024;
    if (kib < 1024) {
      return `${kib.toFixed(kib >= 100 ? 0 : 1)} KiB`;
    }
    return `${(kib / 1024).toFixed(2)} MiB`;
  }

  function formatTime(isoString) {
    if (!isoString) {
      return '';
    }
    try {
      return new Date(isoString).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return isoString;
    }
  }

  function formatDuration(startedAt, finishedAt) {
    if (!startedAt || !finishedAt) {
      return '';
    }
    const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
    if (!Number.isFinite(ms) || ms < 0) {
      return '';
    }
    if (ms < 1000) {
      return `${ms} ms`;
    }
    return `${(ms / 1000).toFixed(2)} s`;
  }

  function formatStatusLabel(run) {
    switch (run.status) {
      case 'running':
        return 'Running…';
      case 'completed':
        return 'Exit 0';
      case 'failed':
        return `Exit ${run.exitCode ?? 'non-zero'}`;
      case 'stopped':
        return run.signal ? `Stopped (${run.signal})` : 'Stopped';
      case 'signaled':
        return `Signal ${run.signal || 'unknown'}`;
      case 'launch_error':
        return 'Launch Error';
      default:
        return String(run.status || 'Unknown');
    }
  }

  function showComposerError(message) {
    if (!message) {
      els.composerError.hidden = true;
      els.composerError.textContent = '';
      return;
    }
    els.composerError.hidden = false;
    els.composerError.textContent = message;
  }

  function rebuildMergedCommandHistory() {
    const runCommandsNewestFirst = Array.from(state.runs.values())
      .reverse()
      .map((run) => run.command);
    const primary = utils.mergeCommandHistory(state.sessionCommands, runCommandsNewestFirst);
    state.commandHistory = utils.mergeCommandHistory(primary, state.shellHistory);
  }

  function recordExecutedCommand(command) {
    if (typeof command !== 'string' || command.trim().length === 0) {
      return;
    }
    const normalized = command.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
    state.sessionCommands = [
      normalized,
      ...state.sessionCommands.filter((entry) => entry !== normalized),
    ].slice(0, 500);
    rebuildMergedCommandHistory();
  }

  async function refreshShellHistory() {
    if (typeof api.getShellHistory !== 'function') {
      return;
    }
    try {
      const res = await api.getShellHistory();
      if (res && Array.isArray(res.entries)) {
        state.shellHistory = res.entries;
        rebuildMergedCommandHistory();
        if (state.assist.open && state.assist.mode === 'search') {
          updateSearchAssist(els.assistSearchInput.value, { preserveIndex: true });
        }
      }
    } catch {
      // Best-effort sync; do not disrupt typing.
    }
  }

  function resetHistoryBrowse() {
    state.historyBrowse.active = false;
    state.historyBrowse.draft = '';
    state.historyBrowse.matches = [];
    state.historyBrowse.index = -1;
  }

  function setInlineSuggestion(text) {
    state.inlineSuggestion = text;
    els.commandGhost.hidden = !text;
    els.commandGhost.textContent = '';
    if (!text) {
      return;
    }
    const ghostText = document.createElement('span');
    ghostText.className = 'command-ghost-text';
    ghostText.textContent = text;
    els.commandGhost.append(document.createTextNode(els.commandInput.value), ghostText);
    // clientWidth excludes a visible scrollbar, so both layers wrap at the same column.
    els.commandGhost.style.width = `${els.commandInput.clientWidth + 2}px`;
    els.commandGhost.scrollTop = els.commandInput.scrollTop;
  }

  function updateInlineSuggestion() {
    setInlineSuggestion(
      state.isMac && !state.historyBrowse.active
        ? utils.findInlineSuggestion(state.commandHistory, els.commandInput.value)
        : '',
    );
  }

  // Accepts all of the gray suggestion, or only its next word. Only applies with the caret at the end.
  function acceptInlineSuggestion({ wordOnly = false } = {}) {
    const { value, selectionStart, selectionEnd } = els.commandInput;
    if (!state.inlineSuggestion || selectionStart !== value.length || selectionEnd !== value.length) {
      return false;
    }
    const accepted = wordOnly ? utils.takeNextSuggestionWord(state.inlineSuggestion) : state.inlineSuggestion;
    resetHistoryBrowse();
    closeAssist();
    setComposerValue(value + accepted);
    els.commandInput.scrollTop = els.commandInput.scrollHeight;
    return true;
  }

  function closeAssist() {
    setInlineSuggestion('');
    state.assist.open = false;
    state.assist.mode = null;
    state.assist.items = [];
    state.assist.total = 0;
    state.assist.activeIndex = -1;
    state.assist.pathRange = null;
    els.composerAssist.hidden = true;
    els.assistSearchInput.hidden = true;
    els.assistList.textContent = '';
  }

  function setComposerValue(text, cursorPos) {
    els.commandInput.value = text;
    const pos = typeof cursorPos === 'number' ? cursorPos : text.length;
    els.commandInput.setSelectionRange(pos, pos);
    showComposerError('');
    updateComposerControls();
    updateInlineSuggestion();
  }

  function applyAssistItem(item) {
    if (!item) {
      return;
    }
    if (state.assist.mode === 'path' && state.assist.pathRange) {
      const { start, end } = state.assist.pathRange;
      const current = els.commandInput.value;
      const inserted = item.insertText;
      const next = `${current.slice(0, start)}${inserted}${current.slice(end)}`;
      resetHistoryBrowse();
      closeAssist();
      setComposerValue(next, start + inserted.length);
      els.commandInput.focus();
      return;
    }

    if (typeof item.text === 'string') {
      resetHistoryBrowse();
      closeAssist();
      setComposerValue(item.text, item.text.length);
      els.commandInput.focus();
    }
  }

  function buildHighlightedTextFragment(displayText, matchStart, matchEnd) {
    const fragment = document.createDocumentFragment();
    if (
      typeof matchStart === 'number' &&
      typeof matchEnd === 'number' &&
      matchStart >= 0 &&
      matchEnd > matchStart &&
      matchStart < displayText.length
    ) {
      const clampedEnd = Math.min(matchEnd, displayText.length);
      if (matchStart > 0) {
        fragment.append(document.createTextNode(displayText.slice(0, matchStart)));
      }
      const mark = document.createElement('mark');
      mark.textContent = displayText.slice(matchStart, clampedEnd);
      fragment.append(mark);
      if (clampedEnd < displayText.length) {
        fragment.append(document.createTextNode(displayText.slice(clampedEnd)));
      }
      return fragment;
    }
    fragment.append(document.createTextNode(displayText));
    return fragment;
  }

  function renderAssistPopup() {
    if (!state.assist.open) {
      els.composerAssist.hidden = true;
      return;
    }

    const mode = state.assist.mode;
    els.composerAssist.hidden = false;
    els.assistSearchInput.hidden = mode !== 'search';

    if (mode === 'search') {
      els.assistModeLabel.textContent = 'History Search (Ctrl+R)';
      els.assistCount.textContent = `${state.assist.items.length} / ${state.assist.total}`;
      els.assistFooter.textContent = '↑↓ / Ctrl+R select · Enter / Tab insert (no auto-run) · Esc close';
    } else if (mode === 'path') {
      els.assistModeLabel.textContent = 'Path Completion';
      els.assistCount.textContent = `${state.assist.items.length} item(s)`;
      els.assistFooter.textContent = 'Tab / Click complete · ↑↓ select · Enter apply · Esc close';
    } else {
      els.assistModeLabel.textContent = 'History Suggestions (PSReadLine)';
      els.assistCount.textContent = `${state.assist.items.length} / ${state.assist.total}`;
      els.assistFooter.textContent = 'Tab / → complete top · ↑↓ select · Enter run (or apply selected) · Esc close';
    }

    els.assistList.textContent = '';

    if (state.assist.items.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'assist-empty';
      emptyEl.textContent =
        mode === 'search' ? 'No matching history commands.' : 'No suggestions available.';
      els.assistList.append(emptyEl);
      return;
    }

    const fragment = document.createDocumentFragment();
    let activeEl = null;

    state.assist.items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'assist-item';
      btn.setAttribute('role', 'option');
      const isActive = idx === state.assist.activeIndex;
      btn.setAttribute('aria-selected', String(isActive));
      if (isActive) {
        btn.classList.add('is-active');
        activeEl = btn;
      } else if (mode === 'predict' && state.assist.activeIndex === -1 && idx === 0) {
        btn.classList.add('is-top-preview');
      }

      const textSpan = document.createElement('span');
      textSpan.className = 'assist-item-text';

      const metaSpan = document.createElement('span');
      metaSpan.className = 'assist-item-meta';

      if (mode === 'path') {
        textSpan.textContent = item.label;
        btn.title = item.rawPath || item.label;
        const badge = document.createElement('span');
        badge.className = item.isDirectory ? 'assist-badge assist-badge-dir' : 'assist-badge';
        badge.textContent = item.isDirectory ? 'Dir' : 'File';
        metaSpan.append(badge);
      } else {
        const lines = item.text.split('\n');
        const firstLine = lines[0];
        btn.title = item.text;
        const matchOnFirstLine = item.matchStart >= 0 && item.matchStart < firstLine.length;
        textSpan.append(
          buildHighlightedTextFragment(
            firstLine,
            matchOnFirstLine ? item.matchStart : -1,
            matchOnFirstLine ? item.matchEnd : -1,
          ),
        );

        if (lines.length > 1) {
          const mlBadge = document.createElement('span');
          mlBadge.className = 'assist-badge';
          mlBadge.textContent = `↵ ${lines.length} lines`;
          metaSpan.append(mlBadge);
        }
        if (mode === 'predict' && state.assist.activeIndex === -1 && idx === 0) {
          const hintBadge = document.createElement('span');
          hintBadge.className = 'assist-badge';
          hintBadge.textContent = 'Tab / →';
          metaSpan.append(hintBadge);
        }
      }

      btn.append(textSpan, metaSpan);
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
      });
      btn.addEventListener('click', () => {
        applyAssistItem(item);
      });
      fragment.append(btn);
    });

    els.assistList.append(fragment);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }

  function updatePredictAssist() {
    if (state.isMac) {
      closeAssist();
      updateInlineSuggestion();
      return;
    }
    const value = els.commandInput.value;
    if (!value.trim() || value.includes('\n')) {
      if (state.assist.open && state.assist.mode !== 'search') {
        closeAssist();
      }
      return;
    }

    const res = utils.findHistorySuggestions(state.commandHistory, value, {
      mode: 'predict',
      limit: 8,
    });
    if (res.items.length === 0) {
      if (state.assist.open && state.assist.mode !== 'search') {
        closeAssist();
      }
      return;
    }

    state.assist.open = true;
    state.assist.mode = 'predict';
    state.assist.items = res.items;
    state.assist.total = res.total;
    state.assist.activeIndex = -1;
    state.assist.pathRange = null;
    renderAssistPopup();
  }

  function updateSearchAssist(query, options = {}) {
    const res = utils.findHistorySuggestions(state.commandHistory, query, {
      mode: 'search',
      limit: 15,
    });
    state.assist.open = true;
    state.assist.mode = 'search';
    state.assist.items = res.items;
    state.assist.total = res.total;
    state.assist.pathRange = null;
    if (res.items.length === 0) {
      state.assist.activeIndex = -1;
    } else if (!options.preserveIndex || state.assist.activeIndex < 0 || state.assist.activeIndex >= res.items.length) {
      state.assist.activeIndex = 0;
    }
    renderAssistPopup();
  }

  function openHistorySearch() {
    resetHistoryBrowse();
    setInlineSuggestion('');
    const initialQuery = els.commandInput.value.includes('\n') ? '' : els.commandInput.value.trim();
    els.assistSearchInput.value = initialQuery;
    updateSearchAssist(initialQuery);
    els.assistSearchInput.focus();
    els.assistSearchInput.select();
    refreshShellHistory();
  }

  function moveAssistSelection(delta, options = {}) {
    const total = state.assist.items.length;
    if (total === 0) {
      return;
    }
    const wrap = Boolean(options.wrap);
    let next = state.assist.activeIndex + delta;
    if (wrap) {
      if (next < 0) {
        next = total - 1;
      } else if (next >= total) {
        next = 0;
      }
    } else if (next < -1) {
      next = -1;
    } else if (next >= total) {
      next = total - 1;
    }
    state.assist.activeIndex = next;
    renderAssistPopup();
  }

  function stepHistoryBrowse(direction) {
    if (!state.historyBrowse.active) {
      if (direction <= 0) {
        return false;
      }
      const draft = els.commandInput.value;
      // zsh's Up walks the whole history; PSReadLine's is filtered by what is already typed.
      const filterByDraft = !state.isMac && draft.trim().length > 0;
      const matches = filterByDraft
        ? state.commandHistory.filter(
            (entry) => entry.toLowerCase().startsWith(draft.toLowerCase()) && entry !== draft,
          )
        : state.commandHistory.slice();
      if (matches.length === 0) {
        return false;
      }
      state.historyBrowse.active = true;
      state.historyBrowse.draft = draft;
      state.historyBrowse.matches = matches;
      state.historyBrowse.index = 0;
      closeAssist();
      setComposerValue(matches[0], matches[0].length);
      return true;
    }

    const nextIdx = state.historyBrowse.index + direction;
    if (nextIdx < 0) {
      const draft = state.historyBrowse.draft;
      resetHistoryBrowse();
      closeAssist();
      setComposerValue(draft, draft.length);
      return true;
    }
    if (nextIdx >= state.historyBrowse.matches.length) {
      return true;
    }
    state.historyBrowse.index = nextIdx;
    const recalled = state.historyBrowse.matches[nextIdx];
    closeAssist();
    setComposerValue(recalled, recalled.length);
    return true;
  }

  async function handleTabComplete() {
    if (state.assist.open && state.assist.activeIndex >= 0 && state.assist.items[state.assist.activeIndex]) {
      applyAssistItem(state.assist.items[state.assist.activeIndex]);
      return;
    }
    if (state.assist.open && state.assist.mode === 'path' && state.assist.items.length > 0) {
      applyAssistItem(state.assist.items[0]);
      return;
    }

    const value = els.commandInput.value;
    const cursorPos = els.commandInput.selectionStart;
    if (cursorPos !== els.commandInput.selectionEnd) {
      return;
    }

    const tokenInfo = utils.extractPathTokenAtCursor(value, cursorPos, {
      backslashEscapes: !state.isWindows,
    });
    const preferPath = Boolean(state.cwd) && (tokenInfo.looksLikePath || !tokenInfo.isFirstWord);

    const tryHistoryPredict = () => {
      if (state.isMac) {
        return acceptInlineSuggestion();
      }
      if (state.assist.open && state.assist.mode === 'predict' && state.assist.items.length > 0) {
        applyAssistItem(state.assist.items[0]);
        return true;
      }
      if (!value.trim() || value.includes('\n')) {
        return false;
      }
      const res = utils.findHistorySuggestions(state.commandHistory, value, {
        mode: 'predict',
        limit: 1,
      });
      if (res.items.length > 0) {
        applyAssistItem(res.items[0]);
        return true;
      }
      return false;
    };

    const tryPathComplete = async () => {
      if (!state.cwd || typeof api.completePath !== 'function') {
        return false;
      }
      const reqSeq = ++state.tabRequestSeq;
      let res;
      try {
        res = await api.completePath({ cwd: state.cwd, token: tokenInfo.token });
      } catch {
        return false;
      }
      if (
        reqSeq !== state.tabRequestSeq ||
        els.commandInput.value !== value ||
        els.commandInput.selectionStart !== cursorPos
      ) {
        return true;
      }
      if (!res || !Array.isArray(res.items) || res.items.length === 0) {
        return false;
      }

      if (res.items.length === 1) {
        const inserted = res.items[0].insertText;
        const next = `${value.slice(0, tokenInfo.start)}${inserted}${value.slice(tokenInfo.end)}`;
        resetHistoryBrowse();
        closeAssist();
        setComposerValue(next, tokenInfo.start + inserted.length);
        return true;
      }

      let rangeStart = tokenInfo.start;
      let rangeEnd = tokenInfo.end;
      if (typeof res.commonInsertText === 'string' && res.commonInsertText.length > 0) {
        const next = `${value.slice(0, rangeStart)}${res.commonInsertText}${value.slice(rangeEnd)}`;
        resetHistoryBrowse();
        setComposerValue(next, rangeStart + res.commonInsertText.length);
        rangeEnd = rangeStart + res.commonInsertText.length;
      }

      state.assist.open = true;
      state.assist.mode = 'path';
      state.assist.items = res.items;
      state.assist.total = res.items.length;
      state.assist.activeIndex = -1;
      state.assist.pathRange = { start: rangeStart, end: rangeEnd };
      renderAssistPopup();
      return true;
    };

    if (preferPath) {
      const completedPath = await tryPathComplete();
      if (!completedPath) {
        tryHistoryPredict();
      }
    } else {
      const completedHistory = tryHistoryPredict();
      if (!completedHistory && state.cwd) {
        await tryPathComplete();
      }
    }
  }

  // PowerShell needs different splitting rules, so scripts run as a whole on Windows.
  function getEditorSteps() {
    return state.isWindows ? [] : utils.splitShellSteps(els.commandInput.value);
  }

  function updateComposerControls() {
    const hasCwd = state.cwd.trim().length > 0;
    const hasCommand = els.commandInput.value.trim().length > 0;
    const isRunning = state.activeRunId !== null || state.stepRun !== null;
    const steps = isRunning ? [] : getEditorSteps();

    els.runBtn.disabled = isRunning || !hasCwd || !hasCommand;
    els.runStepsBtn.hidden = steps.length < 2;
    els.runStepsBtn.disabled = !hasCwd;
    els.runStepsBtn.textContent = `Run ${steps.length} Steps in Order`;
    els.stopBtn.disabled = !isRunning;

    if (isRunning) {
      const activeRun = state.runs.get(state.activeRunId);
      const seqLabel = activeRun ? `#${activeRun.sequence}` : '';
      els.composerStatus.classList.remove('composer-status-warn');
      els.composerStatus.textContent = state.stepRun
        ? `Running step ${state.stepRun.index + 1} of ${state.stepRun.total}… Stop also cancels the remaining steps.`
        : `Running ${seqLabel}… Use the card's Interactive Input box if prompted, or click Stop.`;
      els.runBtn.title = 'Wait for the current command to finish or click Stop';
      const forceLabel = state.isWindows ? 'Force Stop' : 'Force Stop (SIGKILL)';
      els.stopBtn.textContent = activeRun && activeRun.stopRequested ? forceLabel : 'Stop';
    } else if (!hasCwd) {
      els.composerStatus.classList.toggle('composer-status-warn', hasCommand);
      els.composerStatus.textContent = hasCommand
        ? 'Working directory is not selected — click Choose Folder… to enable Run.'
        : 'Choose a working directory to enable Run.';
      els.runBtn.title = 'Choose a working directory first';
      els.stopBtn.textContent = 'Stop';
    } else if (!hasCommand) {
      els.composerStatus.classList.remove('composer-status-warn');
      els.composerStatus.textContent = 'Paste a command or script, review it, then press Enter or click Run.';
      els.runBtn.title = 'Paste or enter a command first';
      els.stopBtn.textContent = 'Stop';
    } else {
      els.composerStatus.classList.remove('composer-status-warn');
      els.composerStatus.textContent =
        steps.length > 1
          ? `${steps.length} commands found — ${state.isMac ? '⌘' : 'Ctrl+'}Enter runs them one by one; Enter runs everything as one script.`
          : 'Ready — review the full command and folder, then press Enter or click Run.';
      els.runBtn.title = 'Run command in selected working directory (Enter)';
      els.stopBtn.textContent = 'Stop';
    }
  }

  function resetDeleteConfirmation() {
    state.confirmDeleteHistory = false;
    els.deleteHistoryBtn.textContent = 'Delete Local History';
    els.cancelDeleteHistoryBtn.hidden = true;
  }

  function renderHistoryStatus(historyInfo) {
    state.history = historyInfo;
    if (!historyInfo) {
      return;
    }

    const enabled = Boolean(historyInfo.enabled);
    els.historyEnabledCheckbox.checked = enabled;
    els.historyDot.className = `status-dot ${enabled ? 'status-dot-warn' : 'status-dot-neutral'}`;

    if (enabled) {
      els.historyModePill.className = 'pill pill-warn';
      els.historyModePill.textContent = `History: On (${historyInfo.savedCount} saved)`;
    } else {
      els.historyModePill.className = 'pill pill-muted';
      els.historyModePill.textContent = 'History: Off (In-memory)';
    }

    if (enabled) {
      els.historyStatusText.textContent =
        `${historyInfo.savedCount} completed run(s) saved on disk (max ${historyInfo.maxSavedRuns}).`;
    } else if (historyInfo.existsOnDisk) {
      els.historyStatusText.textContent =
        `Opt-in is off, but ${historyInfo.savedCount} previously saved run(s) remain on disk until deleted.`;
    } else {
      els.historyStatusText.textContent = 'No history file on disk.';
    }

    els.historyPathText.textContent = `Storage path: ${historyInfo.historyPath}`;
  }

  function renderEnvironment(envInfo) {
    state.environment = envInfo;
    if (!envInfo) {
      return;
    }

    els.shellPill.textContent = envInfo.shellLabel;
    els.shellPill.title = envInfo.shell;

    const nodeOk = envInfo.tools?.node?.found;
    const npmOk = envInfo.tools?.npm?.found;
    els.envDot.className = `status-dot ${nodeOk && npmOk ? 'status-dot-ok' : 'status-dot-warn'}`;

    els.envTools.textContent = '';
    const toolsList = [envInfo.tools?.node, envInfo.tools?.npm, envInfo.tools?.uv].filter(Boolean);
    for (const tool of toolsList) {
      const item = document.createElement('div');
      item.className = 'env-tool-item';

      const top = document.createElement('div');
      top.className = 'env-tool-top';

      const nameEl = document.createElement('span');
      nameEl.textContent = tool.optional ? `${tool.name} (optional)` : tool.name;

      const badge = document.createElement('span');
      badge.className = `status-badge ${tool.found ? 'badge-completed' : tool.optional ? 'pill-muted' : 'badge-stopped'}`;
      badge.textContent = tool.found ? 'Found in PATH' : tool.optional ? 'Not found' : 'Missing in PATH';

      top.append(nameEl, badge);

      const pathEl = document.createElement('div');
      pathEl.className = 'env-tool-path';
      pathEl.textContent = tool.path || 'Not found in inherited PATH';

      item.append(top, pathEl);
      els.envTools.append(item);
    }

    els.envPathList.textContent =
      envInfo.pathEntries && envInfo.pathEntries.length > 0
        ? envInfo.pathEntries.join('\n')
        : '(PATH is empty)';
  }

  function getLatestRunId() {
    const firstCard = els.runsList.firstElementChild;
    return firstCard ? firstCard.dataset.runId || null : null;
  }

  function updateRunCount() {
    const count = state.runs.size;
    els.runCount.textContent = String(count);
    els.emptyRunsState.hidden = count > 0;
  }

  function renderPlainOutput(run, refs) {
    refs.outputEl.textContent = run.output;
    const isEmpty = run.output.length === 0;
    refs.outputEl.dataset.empty = isEmpty ? 'true' : 'false';
    refs.outputEl.dataset.placeholder = run.status === 'running' ? 'Waiting for output…' : '(no output)';
  }

  function clearSearchHighlights(runId) {
    if (!runId) {
      return;
    }
    const run = state.runs.get(runId);
    const refs = state.cards.get(runId);
    if (run && refs) {
      renderPlainOutput(run, refs);
    }
    if (state.find.highlightedRunId === runId) {
      state.find.highlightedRunId = null;
    }
  }

  function renderHighlightedOutput(run, refs, matches, currentIndex, scrollToCurrent) {
    const text = run.output;
    refs.outputEl.textContent = '';
    const isEmpty = text.length === 0;
    refs.outputEl.dataset.empty = isEmpty ? 'true' : 'false';
    refs.outputEl.dataset.placeholder = run.status === 'running' ? 'Waiting for output…' : '(no output)';

    if (!matches || matches.length === 0) {
      refs.outputEl.textContent = text;
      return;
    }

    // Build a bounded set of highlight spans using safe text and mark DOM nodes only.
    let indicesToRender;
    if (matches.length <= MAX_RENDERED_HIGHLIGHTS) {
      indicesToRender = matches.map((m, idx) => ({ ...m, idx }));
    } else {
      const half = Math.floor(MAX_RENDERED_HIGHLIGHTS / 2);
      const center = currentIndex >= 0 ? currentIndex : 0;
      const startIdx = Math.max(0, Math.min(matches.length - MAX_RENDERED_HIGHLIGHTS, center - half));
      indicesToRender = matches
        .slice(startIdx, startIdx + MAX_RENDERED_HIGHLIGHTS)
        .map((m, offset) => ({ ...m, idx: startIdx + offset }));
    }

    const fragment = document.createDocumentFragment();
    let cursor = 0;
    let activeMark = null;

    for (const match of indicesToRender) {
      if (match.start > cursor) {
        fragment.append(document.createTextNode(text.slice(cursor, match.start)));
      }
      const mark = document.createElement('mark');
      mark.className = match.idx === currentIndex ? 'search-match search-match-current' : 'search-match';
      mark.textContent = text.slice(match.start, match.end);
      if (match.idx === currentIndex) {
        activeMark = mark;
      }
      fragment.append(mark);
      cursor = match.end;
    }

    if (cursor < text.length) {
      fragment.append(document.createTextNode(text.slice(cursor)));
    }

    refs.outputEl.append(fragment);
    state.find.highlightedRunId = run.id;

    if (scrollToCurrent && activeMark && typeof activeMark.scrollIntoView === 'function') {
      activeMark.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }

  function updateFindBarUi() {
    const selectedRun = state.selectedRunId ? state.runs.get(state.selectedRunId) : null;
    if (!selectedRun) {
      els.findTargetLabel.textContent = 'No run selected';
      els.findCount.textContent = '0 matches';
      els.findPrevBtn.disabled = true;
      els.findNextBtn.disabled = true;
      return;
    }

    els.findTargetLabel.textContent = `Run #${selectedRun.sequence}`;
    const total = state.find.matches.length;
    if (!state.find.query) {
      els.findCount.textContent = 'Type to find';
    } else if (total === 0) {
      els.findCount.textContent = '0 matches';
    } else {
      const displayIdx = state.find.currentIndex >= 0 ? state.find.currentIndex + 1 : 1;
      els.findCount.textContent = `${displayIdx} / ${total}`;
    }

    els.findPrevBtn.disabled = total === 0;
    els.findNextBtn.disabled = total === 0;
    els.findCaseBtn.classList.toggle('btn-toggle-active', state.find.caseSensitive);
    els.findCaseBtn.setAttribute('aria-pressed', String(state.find.caseSensitive));
  }

  function refreshFindResults(options = {}) {
    const preserveIndex = Boolean(options.preserveIndex);
    const scrollToCurrent = options.scrollToCurrent !== false;

    if (state.find.highlightedRunId && state.find.highlightedRunId !== state.selectedRunId) {
      clearSearchHighlights(state.find.highlightedRunId);
    }

    const selectedRun = state.selectedRunId ? state.runs.get(state.selectedRunId) : null;
    const refs = selectedRun ? state.cards.get(selectedRun.id) : null;

    if (!state.find.open || !selectedRun || !refs) {
      if (state.find.highlightedRunId) {
        clearSearchHighlights(state.find.highlightedRunId);
      }
      state.find.matches = [];
      state.find.currentIndex = -1;
      updateFindBarUi();
      return;
    }

    const query = state.find.query;
    if (!query) {
      state.find.matches = [];
      state.find.currentIndex = -1;
      clearSearchHighlights(selectedRun.id);
      updateFindBarUi();
      return;
    }

    const matches = utils.findTextMatches(selectedRun.output, query, {
      caseSensitive: state.find.caseSensitive,
    });
    state.find.matches = matches;

    if (matches.length === 0) {
      state.find.currentIndex = -1;
      clearSearchHighlights(selectedRun.id);
    } else {
      if (!preserveIndex || state.find.currentIndex < 0 || state.find.currentIndex >= matches.length) {
        state.find.currentIndex = 0;
      }
      renderHighlightedOutput(selectedRun, refs, matches, state.find.currentIndex, scrollToCurrent);
    }

    updateFindBarUi();
  }

  function stepFindMatch(delta) {
    const total = state.find.matches.length;
    if (total === 0 || !state.selectedRunId) {
      return;
    }
    const nextIndex = (state.find.currentIndex + delta + total) % total;
    state.find.currentIndex = nextIndex;
    const run = state.runs.get(state.selectedRunId);
    const refs = state.cards.get(state.selectedRunId);
    if (run && refs) {
      renderHighlightedOutput(run, refs, state.find.matches, nextIndex, true);
    }
    updateFindBarUi();
  }

  function openFindBar(targetRunId) {
    if (targetRunId && state.runs.has(targetRunId)) {
      selectRun(targetRunId);
    } else if (!state.selectedRunId || !state.runs.has(state.selectedRunId)) {
      const latest = getLatestRunId();
      if (latest) {
        selectRun(latest);
      }
    }

    if (!state.selectedRunId) {
      showComposerError('Run a command first to search within its output.');
      return;
    }

    showComposerError('');
    state.find.open = true;
    els.findBar.hidden = false;
    refreshFindResults({ preserveIndex: true, scrollToCurrent: true });
    els.findInput.focus();
    els.findInput.select();
  }

  function closeFindBar() {
    if (!state.find.open) {
      return;
    }
    state.find.open = false;
    els.findBar.hidden = true;
    if (state.find.highlightedRunId) {
      clearSearchHighlights(state.find.highlightedRunId);
    }
    state.find.matches = [];
    state.find.currentIndex = -1;
    updateFindBarUi();
  }

  function selectRun(runId) {
    if (state.selectedRunId === runId) {
      return;
    }

    const prevId = state.selectedRunId;
    if (prevId) {
      const prevRefs = state.cards.get(prevId);
      if (prevRefs) {
        prevRefs.card.classList.remove('is-selected');
        prevRefs.selectedBadge.hidden = true;
      }
      if (state.find.highlightedRunId === prevId) {
        clearSearchHighlights(prevId);
      }
    }

    state.selectedRunId = runId && state.runs.has(runId) ? runId : null;
    if (state.selectedRunId) {
      const nextRefs = state.cards.get(state.selectedRunId);
      if (nextRefs) {
        nextRefs.card.classList.add('is-selected');
        nextRefs.selectedBadge.hidden = false;
      }
    }

    if (state.find.open) {
      refreshFindResults({ preserveIndex: false, scrollToCurrent: true });
    } else {
      updateFindBarUi();
    }
  }

  function flashCopyButton(btn, defaultLabel, successLabel) {
    if (btn._copyTimer) {
      clearTimeout(btn._copyTimer);
    }
    btn.classList.add('btn-copy-ok');
    btn.textContent = successLabel;
    btn._copyTimer = setTimeout(() => {
      btn.classList.remove('btn-copy-ok');
      btn.textContent = defaultLabel;
      btn._copyTimer = null;
    }, 1800);
  }

  function createRunCard(run) {
    const card = document.createElement('article');
    card.className = 'run-card';
    card.dataset.runId = run.id;
    card.dataset.status = run.status;
    card.addEventListener('click', () => selectRun(run.id));

    // Header
    const header = document.createElement('div');
    header.className = 'run-card-header';

    const headerLeft = document.createElement('div');
    headerLeft.className = 'run-header-left';

    const seqEl = document.createElement('span');
    seqEl.className = 'run-seq';
    seqEl.textContent = `#${run.sequence}`;

    const selectedBadge = document.createElement('span');
    selectedBadge.className = 'pill pill-accent';
    selectedBadge.textContent = 'Selected';
    selectedBadge.hidden = state.selectedRunId !== run.id;

    const statusBadge = document.createElement('span');
    statusBadge.className = `status-badge badge-${run.status}`;
    statusBadge.textContent = formatStatusLabel(run);

    const timeMeta = document.createElement('span');
    timeMeta.className = 'run-meta-tag';
    timeMeta.textContent = formatTime(run.startedAt);

    const stepLabel = document.createElement('span');
    stepLabel.className = 'run-step-label';
    stepLabel.hidden = true;

    const stderrBadge = document.createElement('span');
    stderrBadge.className = 'pill pill-muted';
    stderrBadge.textContent = 'includes stderr';
    stderrBadge.hidden = !run.hasStderr;

    headerLeft.append(seqEl, selectedBadge, statusBadge, stepLabel, timeMeta, stderrBadge);

    const headerActions = document.createElement('div');
    headerActions.className = 'run-header-actions';

    const cardStopBtn = document.createElement('button');
    cardStopBtn.type = 'button';
    cardStopBtn.className = 'btn btn-danger btn-sm';
    cardStopBtn.textContent = 'Stop';
    cardStopBtn.hidden = run.status !== 'running';
    cardStopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      selectRun(run.id);
      handleStop(run.id);
    });

    const cardFindBtn = document.createElement('button');
    cardFindBtn.type = 'button';
    cardFindBtn.className = 'btn btn-secondary btn-sm';
    cardFindBtn.textContent = 'Find';
    cardFindBtn.title = `Find in this run (${state.isWindows ? 'Ctrl' : 'Cmd'}+F)`;
    cardFindBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openFindBar(run.id);
    });

    const expandBtn = document.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'btn btn-secondary btn-sm';
    expandBtn.textContent = 'Expand';
    expandBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      selectRun(run.id);
      const expanded = outputEl.classList.toggle('expanded');
      expandBtn.textContent = expanded ? 'Collapse' : 'Expand';
    });

    const copyCmdOutputBtn = document.createElement('button');
    copyCmdOutputBtn.type = 'button';
    copyCmdOutputBtn.className = 'btn btn-secondary btn-sm';
    copyCmdOutputBtn.textContent = 'Copy Command + Output';
    copyCmdOutputBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      selectRun(run.id);
      const currentRun = state.runs.get(run.id);
      if (!currentRun) {
        return;
      }
      try {
        const formatted = utils.formatCommandAndOutput(currentRun);
        await api.copyText(formatted);
        flashCopyButton(copyCmdOutputBtn, 'Copy Command + Output', 'Copied!');
      } catch (err) {
        showComposerError(`Failed to copy command + output: ${err.message || err}`);
      }
    });

    const copyOutputBtn = document.createElement('button');
    copyOutputBtn.type = 'button';
    copyOutputBtn.className = 'btn btn-primary btn-sm';
    copyOutputBtn.textContent = 'Copy Output';
    copyOutputBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      selectRun(run.id);
      const currentRun = state.runs.get(run.id);
      if (!currentRun) {
        return;
      }
      try {
        await api.copyText(currentRun.output);
        flashCopyButton(
          copyOutputBtn,
          'Copy Output',
          currentRun.output.length === 0 ? 'Copied (empty)' : 'Copied!',
        );
      } catch (err) {
        showComposerError(`Failed to copy output: ${err.message || err}`);
      }
    });

    headerActions.append(cardStopBtn, cardFindBtn, expandBtn, copyCmdOutputBtn, copyOutputBtn);
    header.append(headerLeft, headerActions);

    // Body
    const body = document.createElement('div');
    body.className = 'run-card-body';

    const metaGrid = document.createElement('div');
    metaGrid.className = 'run-meta-grid';

    const cwdRow = document.createElement('div');
    cwdRow.className = 'run-meta-row';
    const cwdLabel = document.createElement('span');
    cwdLabel.className = 'run-meta-label';
    cwdLabel.textContent = 'Directory';
    const cwdValue = document.createElement('div');
    cwdValue.className = 'run-cwd-value';
    cwdValue.textContent = run.cwd;
    cwdRow.append(cwdLabel, cwdValue);

    const cmdRow = document.createElement('div');
    cmdRow.className = 'run-meta-row';
    const cmdLabel = document.createElement('span');
    cmdLabel.className = 'run-meta-label';
    cmdLabel.textContent = 'Command';
    const cmdValue = document.createElement('pre');
    cmdValue.className = 'run-command-value';
    cmdValue.textContent = run.command;
    cmdRow.append(cmdLabel, cmdValue);

    metaGrid.append(cwdRow, cmdRow);

    const errorBanner = document.createElement('div');
    errorBanner.className = 'inline-alert inline-alert-error';
    errorBanner.hidden = true;

    const truncationBanner = document.createElement('div');
    truncationBanner.className = 'inline-alert inline-alert-warn';
    truncationBanner.hidden = true;

    const outputWrapper = document.createElement('div');
    outputWrapper.className = 'output-wrapper';

    const outputLabelRow = document.createElement('div');
    outputLabelRow.className = 'output-label-row';

    const outputLabel = document.createElement('span');
    outputLabel.className = 'output-label';
    outputLabel.textContent = 'Captured Output (stdout + stderr; cross-stream order is not guaranteed)';

    const outputStats = document.createElement('span');
    outputStats.className = 'output-stats';

    outputLabelRow.append(outputLabel, outputStats);

    const outputEl = document.createElement('pre');
    outputEl.className = 'run-output';
    outputEl.dataset.empty = 'true';
    outputEl.dataset.placeholder = run.status === 'running' ? 'Waiting for output…' : '(no output)';
    outputEl.textContent = run.output;

    outputWrapper.append(outputLabelRow, outputEl);

    // Interactive stdin bar (shown only while this run is active)
    const stdinBar = document.createElement('div');
    stdinBar.className = 'run-stdin-bar';
    stdinBar.hidden = run.status !== 'running';
    stdinBar.addEventListener('click', (e) => {
      selectRun(run.id);
      e.stopPropagation();
    });

    const stdinHeader = document.createElement('div');
    stdinHeader.className = 'stdin-bar-header';

    const stdinLabelGroup = document.createElement('div');
    stdinLabelGroup.className = 'stdin-label-group';

    const stdinLabel = document.createElement('label');
    const stdinInputId = `stdin-input-${run.id}`;
    stdinLabel.className = 'stdin-label';
    stdinLabel.htmlFor = stdinInputId;
    stdinLabel.textContent = 'Interactive Input (stdin)';

    const stdinHint = document.createElement('span');
    stdinHint.className = 'stdin-hint';
    stdinHint.textContent = 'Edit text freely, then press Enter to confirm and send';

    stdinLabelGroup.append(stdinLabel, stdinHint);

    const stdinStatus = document.createElement('span');
    stdinStatus.className = 'stdin-status';
    stdinStatus.textContent = run.stdinClosed ? 'stdin closed (EOF)' : 'Ready';

    stdinHeader.append(stdinLabelGroup, stdinStatus);

    const stdinRow = document.createElement('div');
    stdinRow.className = 'stdin-input-row';

    const stdinInput = document.createElement('input');
    stdinInput.id = stdinInputId;
    stdinInput.type = 'text';
    stdinInput.className = 'stdin-input';
    stdinInput.placeholder = 'Type input, edit freely, then press Enter to send (empty Enter allowed)…';
    stdinInput.spellcheck = false;
    stdinInput.autocomplete = 'off';
    stdinInput.setAttribute('aria-label', 'Interactive standard input');

    const stdinSendBtn = document.createElement('button');
    stdinSendBtn.type = 'button';
    stdinSendBtn.className = 'btn btn-primary btn-sm';
    stdinSendBtn.textContent = 'Send (Enter)';

    const stdinMaskBtn = document.createElement('button');
    stdinMaskBtn.type = 'button';
    stdinMaskBtn.className = 'btn btn-secondary btn-sm';
    stdinMaskBtn.textContent = 'Hide';
    stdinMaskBtn.title = 'Hide typed characters (useful for private URLs, tokens, or passwords)';
    stdinMaskBtn.setAttribute('aria-pressed', 'false');

    const stdinEofBtn = document.createElement('button');
    stdinEofBtn.type = 'button';
    stdinEofBtn.className = 'btn btn-secondary btn-sm';
    stdinEofBtn.textContent = 'EOF';
    stdinEofBtn.title = 'Close standard input (send EOF)';

    const stdinError = document.createElement('div');
    stdinError.className = 'stdin-error';
    stdinError.setAttribute('role', 'alert');
    stdinError.hidden = true;

    let stdinSentCount = 0;
    let stdinSending = false;

    const showStdinError = (msg) => {
      if (!msg) {
        stdinError.hidden = true;
        stdinError.textContent = '';
        return;
      }
      stdinError.hidden = false;
      stdinError.textContent = msg;
    };

    const sendCurrentStdin = async () => {
      const currentRun = state.runs.get(run.id);
      if (!currentRun || currentRun.status !== 'running' || currentRun.stdinClosed || stdinSending) {
        return;
      }
      if (typeof api.sendInput !== 'function') {
        showStdinError('Interactive input API is unavailable.');
        return;
      }
      stdinSending = true;
      stdinSendBtn.disabled = true;
      showStdinError('');
      const valueToSend = stdinInput.value;
      try {
        const res = await api.sendInput({ runId: run.id, text: valueToSend });
        if (res && res.sent) {
          stdinSentCount += 1;
          stdinInput.value = '';
          stdinStatus.classList.remove('is-closed');
          stdinStatus.textContent = `Sent (#${stdinSentCount})`;
          stdinInput.focus();
        } else if (res && res.reason === 'stdin_closed') {
          currentRun.stdinClosed = true;
          syncCardVisuals(currentRun, refs, false);
        } else if (res && res.reason && res.reason !== 'already_finalized') {
          showStdinError(`Could not send input (${res.reason}).`);
        }
      } catch (err) {
        showStdinError(`Failed to send input: ${err.message || err}`);
      } finally {
        stdinSending = false;
        const latestRun = state.runs.get(run.id);
        stdinSendBtn.disabled = !latestRun || latestRun.status !== 'running' || Boolean(latestRun.stdinClosed);
      }
    };

    stdinInput.addEventListener('keydown', (e) => {
      if (!utils.shouldSendStdinOnKeydown(e)) {
        return;
      }
      e.preventDefault();
      if (e.repeat) {
        return;
      }
      sendCurrentStdin();
    });

    stdinSendBtn.addEventListener('click', () => {
      sendCurrentStdin();
    });

    stdinMaskBtn.addEventListener('click', () => {
      const masked = stdinInput.type !== 'password';
      stdinInput.type = masked ? 'password' : 'text';
      stdinMaskBtn.textContent = masked ? 'Show' : 'Hide';
      stdinMaskBtn.classList.toggle('btn-toggle-active', masked);
      stdinMaskBtn.setAttribute('aria-pressed', String(masked));
      stdinInput.focus();
    });

    stdinEofBtn.addEventListener('click', async () => {
      const currentRun = state.runs.get(run.id);
      if (!currentRun || currentRun.status !== 'running' || currentRun.stdinClosed) {
        return;
      }
      if (typeof api.closeStdin !== 'function') {
        showStdinError('Close stdin API is unavailable.');
        return;
      }
      showStdinError('');
      try {
        await api.closeStdin(run.id);
        currentRun.stdinClosed = true;
        syncCardVisuals(currentRun, refs, false);
      } catch (err) {
        showStdinError(`Failed to send EOF: ${err.message || err}`);
      }
    });

    stdinRow.append(stdinInput, stdinSendBtn, stdinMaskBtn, stdinEofBtn);
    stdinBar.append(stdinHeader, stdinRow, stdinError);

    body.append(metaGrid, errorBanner, truncationBanner, outputWrapper, stdinBar);
    card.append(header, body);

    const refs = {
      card,
      selectedBadge,
      statusBadge,
      stepLabel,
      timeMeta,
      stderrBadge,
      cardStopBtn,
      errorBanner,
      truncationBanner,
      outputStats,
      outputEl,
      stdinBar,
      stdinInput,
      stdinSendBtn,
      stdinMaskBtn,
      stdinEofBtn,
      stdinStatus,
      stdinError,
    };

    state.cards.set(run.id, refs);
    els.runsList.prepend(card);
    syncCardVisuals(run, refs, true);
    updateRunCount();
  }

  function syncCardVisuals(run, refs, updateOutputText) {
    refs.card.dataset.status = run.status;
    refs.statusBadge.className = `status-badge badge-${run.status}`;
    refs.statusBadge.textContent = formatStatusLabel(run);
    refs.stderrBadge.hidden = !run.hasStderr;
    const stepText = state.stepLabels.get(run.id) || '';
    refs.stepLabel.hidden = !stepText;
    refs.stepLabel.textContent = stepText;
    refs.cardStopBtn.hidden = run.status !== 'running';
    if (run.status === 'running') {
      refs.cardStopBtn.textContent = run.stopRequested ? 'Force Stop' : 'Stop';
    }

    if (refs.stdinBar) {
      const isRunning = run.status === 'running';
      refs.stdinBar.hidden = !isRunning;
      if (isRunning) {
        const closed = Boolean(run.stdinClosed);
        refs.stdinInput.disabled = closed;
        refs.stdinSendBtn.disabled = closed;
        refs.stdinEofBtn.disabled = closed;
        if (closed) {
          refs.stdinStatus.classList.add('is-closed');
          refs.stdinStatus.textContent = 'stdin closed (EOF)';
        }
      } else {
        refs.stdinInput.value = '';
        refs.stdinError.hidden = true;
        refs.stdinError.textContent = '';
      }
    }

    const startStr = formatTime(run.startedAt);
    const durStr = formatDuration(run.startedAt, run.finishedAt);
    refs.timeMeta.textContent = durStr ? `${startStr} · ${durStr}` : startStr;

    if (run.errorMessage) {
      refs.errorBanner.hidden = false;
      refs.errorBanner.textContent = run.errorMessage;
    } else {
      refs.errorBanner.hidden = true;
      refs.errorBanner.textContent = '';
    }

    if (run.truncated) {
      refs.truncationBanner.hidden = false;
      refs.truncationBanner.textContent =
        `Output truncated at ${formatBytes(run.maxOutputBytes)} ` +
        `(${formatBytes(run.droppedBytes)} omitted). ` +
        'Copy Output copies this exact captured text.';
    } else {
      refs.truncationBanner.hidden = true;
      refs.truncationBanner.textContent = '';
    }

    refs.outputStats.textContent = run.truncated
      ? `${formatBytes(run.capturedBytes)} captured / ${formatBytes(run.totalBytes)} total`
      : formatBytes(run.capturedBytes);

    if (updateOutputText) {
      const isFindTarget = state.find.open && state.selectedRunId === run.id && state.find.query.length > 0;
      if (isFindTarget) {
        refreshFindResults({ preserveIndex: true, scrollToCurrent: false });
      } else {
        const wasAtBottom =
          refs.outputEl.scrollHeight - refs.outputEl.scrollTop - refs.outputEl.clientHeight < 24;
        renderPlainOutput(run, refs);
        if (wasAtBottom && run.status === 'running') {
          refs.outputEl.scrollTop = refs.outputEl.scrollHeight;
        }
      }
    }
  }

  function scheduleOutputFlush(runId) {
    state.pendingOutputRender.add(runId);
    if (state.rafScheduled) {
      return;
    }
    state.rafScheduled = true;
    window.requestAnimationFrame(() => {
      state.rafScheduled = false;
      const ids = Array.from(state.pendingOutputRender);
      state.pendingOutputRender.clear();
      for (const id of ids) {
        const run = state.runs.get(id);
        const refs = state.cards.get(id);
        if (run && refs) {
          syncCardVisuals(run, refs, true);
        }
      }
    });
  }

  function rebuildRunList(runs) {
    els.runsList.textContent = '';
    state.runs.clear();
    state.cards.clear();
    state.selectedRunId = null;
    state.find.highlightedRunId = null;

    if (Array.isArray(runs)) {
      for (const run of runs) {
        state.runs.set(run.id, run);
        createRunCard(run);
      }
    }

    const latestId = getLatestRunId();
    if (latestId) {
      selectRun(latestId);
    } else if (state.find.open) {
      closeFindBar();
    }
    updateRunCount();
  }

  function handleRunEvent(message) {
    const { type, payload } = message;
    if (type === 'history-updated') {
      renderHistoryStatus(payload);
      return;
    }

    if (type === 'created') {
      state.runs.set(payload.id, payload);
      if (payload.status === 'running') {
        state.activeRunId = payload.id;
      }
      if (!state.cards.has(payload.id)) {
        createRunCard(payload);
      }
      selectRun(payload.id);
      updateComposerControls();
      return;
    }

    if (type === 'chunk') {
      const run = state.runs.get(payload.id);
      if (!run) {
        return;
      }
      if (payload.text) {
        run.output += payload.text;
      }
      run.capturedBytes = payload.capturedBytes;
      run.totalBytes = payload.totalBytes;
      run.droppedBytes = payload.droppedBytes;
      run.truncated = payload.truncated;
      run.hasStderr = payload.hasStderr;
      scheduleOutputFlush(run.id);
      return;
    }

    if (type === 'stdin-closed') {
      const run = state.runs.get(payload.id);
      if (!run) {
        return;
      }
      run.stdinClosed = true;
      const refs = state.cards.get(payload.id);
      if (refs) {
        syncCardVisuals(run, refs, false);
      }
      return;
    }

    if (type === 'finalized') {
      state.runs.set(payload.id, payload);
      if (state.activeRunId === payload.id) {
        state.activeRunId = null;
      }
      const refs = state.cards.get(payload.id);
      if (refs) {
        syncCardVisuals(payload, refs, true);
      } else {
        createRunCard(payload);
      }
      updateComposerControls();
      const onFinalized = state.finalizeWaiters.get(payload.id);
      state.finalizeWaiters.delete(payload.id);
      onFinalized?.(payload);
    }
  }

  function waitForRun(runId) {
    const run = state.runs.get(runId);
    if (run && run.status !== 'running') {
      return Promise.resolve(run);
    }
    return new Promise((resolve) => {
      state.finalizeWaiters.set(runId, resolve);
    });
  }

  async function handleChooseFolder() {
    showComposerError('');
    try {
      const result = await api.selectDirectory();
      if (!result || result.canceled || !result.path) {
        return;
      }
      state.cwd = result.path;
      els.cwdDisplay.textContent = result.path;
      els.cwdDisplay.classList.remove('cwd-empty');
      updateComposerControls();
    } catch (err) {
      showComposerError(`Could not choose folder: ${err.message || err}`);
    }
  }

  // Runs the commands in the editor one after another, each in its own card. Stops at the first one
  // that does not succeed and puts it and the remaining ones back in the editor.
  async function handleRunSteps() {
    if (state.startingRun || state.activeRunId !== null || state.stepRun) {
      return;
    }
    const steps = getEditorSteps();
    const cwd = state.cwd;
    if (steps.length < 2 || !cwd.trim()) {
      handleRun();
      return;
    }

    showComposerError('');
    closeAssist();
    resetHistoryBrowse();
    const stepRun = { index: 0, total: steps.length, canceled: false };
    state.stepRun = stepRun;
    els.commandInput.value = '';

    let problem = '';
    for (const [index, step] of steps.entries()) {
      stepRun.index = index;
      updateComposerControls();
      if (stepRun.canceled) {
        problem = 'Stopped before';
        break;
      }
      try {
        const run = await api.runCommand({ command: step.command, cwd });
        recordExecutedCommand(step.command);
        state.stepLabels.set(
          run.id,
          `Step ${index + 1}/${steps.length}${step.comment ? ` · ${step.comment}` : ''}`,
        );
        if (!state.runs.has(run.id)) {
          handleRunEvent({ type: 'created', payload: run });
        }
        syncCardVisuals(state.runs.get(run.id), state.cards.get(run.id), false);
        const finished = await waitForRun(run.id);
        if (finished.status !== 'completed') {
          problem = `${formatStatusLabel(finished)} at`;
          break;
        }
      } catch (err) {
        problem = `${err.message || err} — could not run`;
        break;
      }
    }

    state.stepRun = null;
    if (problem) {
      const canRestore = !els.commandInput.value.trim();
      if (canRestore) {
        setComposerValue(steps.slice(stepRun.index).map((step) => step.source).join('\n'));
      }
      const outcome = canRestore
        ? 'It and any later steps are back in the editor.'
        : 'Later steps were not run.';
      showComposerError(`${problem} step ${stepRun.index + 1} of ${steps.length}. ${outcome}`);
    }
    updateComposerControls();
  }

  async function handleRun() {
    if (state.startingRun || state.activeRunId !== null || state.stepRun) {
      return;
    }
    showComposerError('');
    const command = els.commandInput.value;
    const cwd = state.cwd;
    if (!cwd.trim()) {
      showComposerError('Please choose a working directory before clicking Run.');
      return;
    }
    if (!command.trim()) {
      showComposerError('Please paste or enter a command before clicking Run.');
      return;
    }

    state.startingRun = true;
    els.runBtn.disabled = true;
    closeAssist();
    resetHistoryBrowse();
    try {
      const run = await api.runCommand({ command, cwd });
      recordExecutedCommand(command);
      // Auto-clear editor once the run has started cleanly.
      els.commandInput.value = '';
      if (run && !state.runs.has(run.id)) {
        state.runs.set(run.id, run);
        if (run.status === 'running') {
          state.activeRunId = run.id;
        }
        createRunCard(run);
        selectRun(run.id);
      }
    } catch (err) {
      showComposerError(err.message || String(err));
    } finally {
      state.startingRun = false;
      updateComposerControls();
    }
  }

  async function handleStop(targetRunId) {
    if (state.stepRun) {
      state.stepRun.canceled = true;
    }
    const runId = targetRunId || state.activeRunId;
    if (!runId) {
      return;
    }
    showComposerError('');
    try {
      const res = await api.stopRun(runId);
      if (res && res.stopped) {
        const run = state.runs.get(runId);
        if (run) {
          run.stopRequested = true;
          const refs = state.cards.get(runId);
          if (refs) {
            syncCardVisuals(run, refs, false);
          }
        }
        updateComposerControls();
      }
    } catch (err) {
      showComposerError(`Failed to stop run: ${err.message || err}`);
    }
  }

  async function handleToggleHistoryOptIn() {
    showComposerError('');
    resetDeleteConfirmation();
    const desired = Boolean(els.historyEnabledCheckbox.checked);
    try {
      const res = await api.setHistoryEnabled(desired);
      if (res && res.history) {
        renderHistoryStatus(res.history);
      }
    } catch (err) {
      els.historyEnabledCheckbox.checked = !desired;
      showComposerError(`Could not update history setting: ${err.message || err}`);
    }
  }

  async function handleDeleteHistoryClick() {
    showComposerError('');
    if (!state.confirmDeleteHistory) {
      state.confirmDeleteHistory = true;
      els.deleteHistoryBtn.textContent = 'Confirm Delete History';
      els.cancelDeleteHistoryBtn.hidden = false;
      return;
    }

    resetDeleteConfirmation();
    try {
      const res = await api.deleteHistory({ clearMemory: true });
      if (res && res.history) {
        renderHistoryStatus(res.history);
      }
      state.activeRunId = res?.activeRunId || null;
      rebuildRunList(res?.runs || []);
      updateComposerControls();
    } catch (err) {
      showComposerError(`Failed to delete local history: ${err.message || err}`);
    }
  }

  // Composer events
  els.chooseFolderBtn.addEventListener('click', handleChooseFolder);
  els.runBtn.addEventListener('click', handleRun);
  els.runStepsBtn.addEventListener('click', handleRunSteps);
  els.stopBtn.addEventListener('click', () => handleStop(state.activeRunId));
  els.clearEditorBtn.addEventListener('click', () => {
    els.commandInput.value = '';
    showComposerError('');
    resetHistoryBrowse();
    closeAssist();
    updateComposerControls();
    els.commandInput.focus();
  });

  els.historySearchBtn.addEventListener('click', () => {
    openHistorySearch();
  });

  els.assistCloseBtn.addEventListener('click', () => {
    closeAssist();
    els.commandInput.focus();
  });

  els.assistSearchInput.addEventListener('input', () => {
    updateSearchAssist(els.assistSearchInput.value);
  });

  els.assistSearchInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) {
      return;
    }
    if (e.key === 'ArrowDown' || ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'r')) {
      e.preventDefault();
      e.stopPropagation();
      moveAssistSelection(1, { wrap: true });
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveAssistSelection(-1, { wrap: true });
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const idx = state.assist.activeIndex >= 0 ? state.assist.activeIndex : 0;
      if (state.assist.items[idx]) {
        applyAssistItem(state.assist.items[idx]);
      } else {
        closeAssist();
        els.commandInput.focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAssist();
      els.commandInput.focus();
    }
  });

  // Never auto-run or pop up prediction over pasted text (including multiline scripts).
  els.commandInput.addEventListener('paste', () => {
    state.suppressNextPredictOnPaste = true;
    resetHistoryBrowse();
    closeAssist();
  });

  // Explicitly only update button enabled state & predictions on input; NEVER auto-run on paste.
  els.commandInput.addEventListener('input', (e) => {
    showComposerError('');
    resetHistoryBrowse();
    updateComposerControls();
    if (state.suppressNextPredictOnPaste) {
      state.suppressNextPredictOnPaste = false;
      closeAssist();
      return;
    }
    if (state.isMac && e.isComposing) {
      closeAssist();
      return;
    }
    updatePredictAssist();
  });

  // No suggestion is shown over unconfirmed IME text; look one up once it is confirmed.
  els.commandInput.addEventListener('compositionend', () => {
    if (state.isMac) {
      updatePredictAssist();
    }
  });

  els.commandInput.addEventListener('scroll', () => {
    els.commandGhost.scrollTop = els.commandInput.scrollTop;
  });

  // Re-measures when the editor is resized, so the suggestion keeps wrapping with the text.
  new ResizeObserver(() => {
    if (state.inlineSuggestion) {
      setInlineSuggestion(state.inlineSuggestion);
    }
  }).observe(els.commandInput);

  // Plain Enter runs the command; Shift+Enter inserts a newline;
  // Tab / Right-Arrow completes; Up / Down browses history or selects popup item; Ctrl+R searches history.
  els.commandInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) {
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      e.stopPropagation();
      openHistorySearch();
      return;
    }

    if (e.key === 'Escape' && (state.assist.open || state.inlineSuggestion)) {
      e.preventDefault();
      closeAssist();
      return;
    }

    // Same keys as zsh-autosuggestions: Right / End / Ctrl+E accept all, Option+Right the next word.
    if (state.inlineSuggestion && !e.shiftKey && !e.metaKey) {
      const plain = !e.ctrlKey && !e.altKey;
      const acceptAll =
        (plain && (e.key === 'ArrowRight' || e.key === 'End')) ||
        (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'e');
      const acceptWord = e.altKey && !e.ctrlKey && e.key === 'ArrowRight';
      if ((acceptAll || acceptWord) && acceptInlineSuggestion({ wordOnly: acceptWord })) {
        e.preventDefault();
        return;
      }
    }

    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      handleTabComplete();
      return;
    }

    if (
      e.key === 'ArrowRight' &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      state.assist.open &&
      state.assist.mode === 'predict' &&
      state.assist.items.length > 0 &&
      els.commandInput.selectionStart === els.commandInput.selectionEnd &&
      els.commandInput.selectionEnd === els.commandInput.value.length
    ) {
      e.preventDefault();
      const idx = state.assist.activeIndex >= 0 ? state.assist.activeIndex : 0;
      applyAssistItem(state.assist.items[idx]);
      return;
    }

    if (e.key === 'ArrowDown' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // On macOS the arrows first move inside a recalled multiline command, as in zsh.
      if (
        state.historyBrowse.active &&
        (!state.isMac || utils.isCursorOnLastLine(els.commandInput.value, els.commandInput.selectionEnd))
      ) {
        e.preventDefault();
        stepHistoryBrowse(-1);
        return;
      }
      if (state.assist.open && state.assist.items.length > 0) {
        e.preventDefault();
        moveAssistSelection(1);
        return;
      }
    }

    if (e.key === 'ArrowUp' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (state.assist.open && state.assist.activeIndex >= 0) {
        e.preventDefault();
        moveAssistSelection(-1);
        return;
      }
      const caretCollapsed = els.commandInput.selectionStart === els.commandInput.selectionEnd;
      if (
        (state.historyBrowse.active && !state.isMac) ||
        (caretCollapsed && utils.isCursorOnFirstLine(els.commandInput.value, els.commandInput.selectionStart))
      ) {
        if (stepHistoryBrowse(1)) {
          e.preventDefault();
          return;
        }
      }
    }

    if (e.key === 'Enter' && (state.isMac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (!e.repeat && els.commandInput.value.trim()) {
        handleRunSteps();
      }
      return;
    }

    if (!utils.shouldRunOnComposerKeydown(e)) {
      return;
    }

    e.preventDefault();
    if (state.assist.open && state.assist.activeIndex >= 0 && state.assist.items[state.assist.activeIndex]) {
      applyAssistItem(state.assist.items[state.assist.activeIndex]);
      return;
    }

    if (e.repeat || state.activeRunId !== null || state.startingRun || state.stepRun) {
      return;
    }
    if (!els.commandInput.value.trim()) {
      return;
    }
    handleRun();
  });

  // Header & panel toggles
  els.findToggleBtn.addEventListener('click', () => openFindBar());

  els.historyToggleBtn.addEventListener('click', () => {
    const willOpen = els.historyPanel.hidden;
    els.historyPanel.hidden = !willOpen;
    els.historyToggleBtn.setAttribute('aria-expanded', String(willOpen));
    if (!willOpen) {
      resetDeleteConfirmation();
    }
  });

  els.historyEnabledCheckbox.addEventListener('change', handleToggleHistoryOptIn);
  els.deleteHistoryBtn.addEventListener('click', handleDeleteHistoryClick);
  els.cancelDeleteHistoryBtn.addEventListener('click', resetDeleteConfirmation);

  els.envToggleBtn.addEventListener('click', () => {
    const willOpen = els.envPanel.hidden;
    els.envPanel.hidden = !willOpen;
    els.envToggleBtn.setAttribute('aria-expanded', String(willOpen));
  });

  els.envRefreshBtn.addEventListener('click', async () => {
    try {
      const envInfo = await api.checkEnvironment();
      renderEnvironment(envInfo);
    } catch (err) {
      showComposerError(`Environment check failed: ${err.message || err}`);
    }
  });

  els.envInsertCmdBtn.addEventListener('click', () => {
    if (state.environment && state.environment.checkCommand) {
      // Inserts text only; does NOT execute.
      resetHistoryBrowse();
      closeAssist();
      els.commandInput.value = state.environment.checkCommand;
      updateComposerControls();
      els.commandInput.focus();
    }
  });

  // Find bar events
  els.findInput.addEventListener('input', () => {
    state.find.query = els.findInput.value;
    refreshFindResults({ preserveIndex: false, scrollToCurrent: true });
  });

  els.findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      stepFindMatch(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindBar();
    }
  });

  els.findCaseBtn.addEventListener('click', () => {
    state.find.caseSensitive = !state.find.caseSensitive;
    refreshFindResults({ preserveIndex: false, scrollToCurrent: true });
    els.findInput.focus();
  });

  els.findPrevBtn.addEventListener('click', () => stepFindMatch(-1));
  els.findNextBtn.addEventListener('click', () => stepFindMatch(1));
  els.findCloseBtn.addEventListener('click', closeFindBar);

  // Global keyboard shortcuts (Cmd+F / Ctrl+F for selected run, Cmd+G / Shift+Cmd+G, Esc)
  window.addEventListener('keydown', (e) => {
    const modifier = e.metaKey || e.ctrlKey;
    if (modifier && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openFindBar();
      return;
    }
    if (state.find.open && modifier && !e.altKey && e.key.toLowerCase() === 'g') {
      e.preventDefault();
      stepFindMatch(e.shiftKey ? -1 : 1);
      return;
    }
    if (state.find.open && e.key === 'Escape') {
      e.preventDefault();
      closeFindBar();
      return;
    }
    if (!state.find.open && modifier && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      if (state.assist.open && state.assist.mode === 'search') {
        moveAssistSelection(1, { wrap: true });
      } else {
        openHistorySearch();
      }
    }
  });

  document.addEventListener('mousedown', (e) => {
    if (!state.assist.open) {
      return;
    }
    if (
      els.composerAssist.contains(e.target) ||
      e.target === els.commandInput ||
      e.target === els.historySearchBtn
    ) {
      return;
    }
    closeAssist();
  });

  // Keep shell history fresh when returning from an external Terminal or pwsh window.
  window.addEventListener('focus', () => {
    refreshShellHistory();
  });

  async function init() {
    api.onRunEvent(handleRunEvent);
    try {
      const initial = await api.getInitialState();
      applyPlatformText(initial.platform);
      renderEnvironment(initial.environment);
      renderHistoryStatus(initial.history);
      state.activeRunId = initial.activeRunId || null;
      state.shellHistory = Array.isArray(initial.shellHistory?.entries) ? initial.shellHistory.entries : [];
      rebuildRunList(initial.runs || []);
      rebuildMergedCommandHistory();
      updateComposerControls();
    } catch (err) {
      showComposerError(`Initialization failed: ${err.message || err}`);
    }
  }

  init();
})();
