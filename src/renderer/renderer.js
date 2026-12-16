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
    runBtn: document.getElementById('run-btn'),
    stopBtn: document.getElementById('stop-btn'),
    clearEditorBtn: document.getElementById('clear-editor-btn'),
    composerStatus: document.getElementById('composer-status'),
    composerError: document.getElementById('composer-error'),
    runCount: document.getElementById('run-count'),
    emptyRunsState: document.getElementById('empty-runs-state'),
    runsList: document.getElementById('runs-list'),
  };

  const state = {
    isWindows: false,
    cwd: '',
    activeRunId: null,
    selectedRunId: null,
    environment: null,
    history: null,
    confirmDeleteHistory: false,
    runs: new Map(), // runId -> run state object
    cards: new Map(), // runId -> DOM refs
    pendingOutputRender: new Set(),
    rafScheduled: false,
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

  function updateComposerControls() {
    const hasCwd = state.cwd.trim().length > 0;
    const hasCommand = els.commandInput.value.trim().length > 0;
    const isRunning = state.activeRunId !== null;

    els.runBtn.disabled = isRunning || !hasCwd || !hasCommand;
    els.stopBtn.disabled = !isRunning;

    if (isRunning) {
      const activeRun = state.runs.get(state.activeRunId);
      const seqLabel = activeRun ? `#${activeRun.sequence}` : '';
      els.composerStatus.classList.remove('composer-status-warn');
      els.composerStatus.textContent = `Running ${seqLabel}… Only one command can run at a time.`;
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
      els.composerStatus.textContent = 'Paste a command or script, review it, then click Run.';
      els.runBtn.title = 'Paste or enter a command first';
      els.stopBtn.textContent = 'Stop';
    } else {
      els.composerStatus.classList.remove('composer-status-warn');
      els.composerStatus.textContent = 'Ready — review the full command and folder, then click Run.';
      els.runBtn.title = 'Run command in selected working directory';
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

    const stderrBadge = document.createElement('span');
    stderrBadge.className = 'pill pill-muted';
    stderrBadge.textContent = 'includes stderr';
    stderrBadge.hidden = !run.hasStderr;

    headerLeft.append(seqEl, selectedBadge, statusBadge, timeMeta, stderrBadge);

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
    body.append(metaGrid, errorBanner, truncationBanner, outputWrapper);
    card.append(header, body);

    const refs = {
      card,
      selectedBadge,
      statusBadge,
      timeMeta,
      stderrBadge,
      cardStopBtn,
      errorBanner,
      truncationBanner,
      outputStats,
      outputEl,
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
    refs.cardStopBtn.hidden = run.status !== 'running';
    if (run.status === 'running') {
      refs.cardStopBtn.textContent = run.stopRequested ? 'Force Stop' : 'Stop';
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
    }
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

  async function handleRun() {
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

    els.runBtn.disabled = true;
    try {
      const run = await api.runCommand({ command, cwd });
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
      updateComposerControls();
    } catch (err) {
      showComposerError(err.message || String(err));
      updateComposerControls();
    }
  }

  async function handleStop(targetRunId) {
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
  els.stopBtn.addEventListener('click', () => handleStop(state.activeRunId));
  els.clearEditorBtn.addEventListener('click', () => {
    els.commandInput.value = '';
    showComposerError('');
    updateComposerControls();
    els.commandInput.focus();
  });

  // Explicitly only update button enabled state on input/paste; NEVER auto-run.
  els.commandInput.addEventListener('input', () => {
    showComposerError('');
    updateComposerControls();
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
    }
  });

  async function init() {
    api.onRunEvent(handleRunEvent);
    try {
      const initial = await api.getInitialState();
      applyPlatformText(initial.platform);
      renderEnvironment(initial.environment);
      renderHistoryStatus(initial.history);
      state.activeRunId = initial.activeRunId || null;
      rebuildRunList(initial.runs || []);
      updateComposerControls();
    } catch (err) {
      showComposerError(`Initialization failed: ${err.message || err}`);
    }
  }

  init();
})();
