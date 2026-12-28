'use strict';

const { EventEmitter } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { getEnvValue, resolveShellProfile } = require('./shellProfile');

const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024; // 512 KiB
const DEFAULT_STOP_GRACE_MS = 1500;

function serializeRun(run) {
  return {
    id: run.id,
    sequence: run.sequence,
    command: run.command,
    cwd: run.cwd,
    shell: run.shell,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    status: run.status,
    exitCode: run.exitCode,
    signal: run.signal,
    errorMessage: run.errorMessage,
    stopRequested: run.stopRequested,
    stdinClosed: Boolean(run.stdinClosed),
    output: run.output,
    capturedBytes: run.capturedBytes,
    totalBytes: run.totalBytes,
    droppedBytes: run.droppedBytes,
    truncated: run.truncated,
    hasStderr: run.hasStderr,
    maxOutputBytes: run.maxOutputBytes,
  };
}

// Windows has no process groups or SIGTERM equivalent for console programs, so the process tree is
// always force-terminated. taskkill is addressed by absolute path so PATH cannot redirect it.
function killWindowsProcessTree(child, { sync = false } = {}) {
  if (!child || typeof child.pid !== 'number' || child.exitCode !== null) {
    return;
  }
  const systemRoot = getEnvValue(process.env, 'SystemRoot') || 'C:\\Windows';
  const taskkill = path.join(systemRoot, 'System32', 'taskkill.exe');
  const args = ['/PID', String(child.pid), '/T', '/F'];
  const options = { stdio: 'ignore', windowsHide: true };
  if (sync) {
    spawnSync(taskkill, args, { ...options, timeout: 3000 });
    return;
  }
  // If taskkill itself cannot start, at least terminate the shell.
  spawn(taskkill, args, options).once('error', () => child.kill());
}

function signalProcessGroup(child, signal) {
  if (!child || typeof child.pid !== 'number') {
    return;
  }

  try {
    process.kill(-child.pid, signal);
    return;
  } catch (err) {
    if (err && err.code === 'ESRCH') {
      return;
    }
  }

  try {
    child.kill(signal);
  } catch (err) {
    if (err && err.code !== 'ESRCH') {
      throw err;
    }
  }
}

class CommandRunner extends EventEmitter {
  constructor(options = {}) {
    super();
    this.maxOutputBytes =
      typeof options.maxOutputBytes === 'number' && options.maxOutputBytes > 0
        ? Math.floor(options.maxOutputBytes)
        : DEFAULT_MAX_OUTPUT_BYTES;
    this.stopGraceMs =
      typeof options.stopGraceMs === 'number' && options.stopGraceMs >= 0
        ? options.stopGraceMs
        : DEFAULT_STOP_GRACE_MS;
    this.env = options.env || process.env;
    this.profile = options.profile || resolveShellProfile({ env: this.env });
    this.shell = this.profile.shell;

    this._counter = 0;
    this._active = null;
    this._runs = new Map();
  }

  isRunning() {
    return this._active !== null;
  }

  getActiveRunId() {
    return this._active ? this._active.run.id : null;
  }

  getRun(runId) {
    const run = this._runs.get(runId);
    return run ? serializeRun(run) : null;
  }

  listRuns() {
    return Array.from(this._runs.values()).map(serializeRun);
  }

  hydrateRuns(savedRuns) {
    if (!Array.isArray(savedRuns)) {
      return;
    }
    let maxSeq = this._counter;
    for (const item of savedRuns) {
      if (!item || typeof item.id !== 'string' || this._runs.has(item.id)) {
        continue;
      }
      const seq = Number.isInteger(item.sequence) && item.sequence > 0 ? item.sequence : ++maxSeq;
      if (seq > maxSeq) {
        maxSeq = seq;
      }
      this._runs.set(item.id, { ...item, sequence: seq });
    }
    this._counter = maxSeq;
  }

  clearFinishedRuns() {
    const activeId = this.getActiveRunId();
    for (const [id, run] of this._runs.entries()) {
      if (id !== activeId && run.status !== 'running') {
        this._runs.delete(id);
      }
    }
    return this.listRuns();
  }

  start({ command, cwd }) {
    if (this._active) {
      throw new Error('A command is already running. Stop it or wait for it to finish first.');
    }
    if (typeof command !== 'string' || command.trim().length === 0) {
      throw new Error('Command must be a non-empty string.');
    }
    if (typeof cwd !== 'string' || cwd.trim().length === 0) {
      throw new Error('Working directory must be selected before running.');
    }

    const sequence = ++this._counter;
    const run = {
      id: `run-${sequence}`,
      sequence,
      command,
      cwd,
      shell: this.shell,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      status: 'running',
      exitCode: null,
      signal: null,
      errorMessage: null,
      stopRequested: false,
      stdinClosed: false,
      output: '',
      capturedBytes: 0,
      totalBytes: 0,
      droppedBytes: 0,
      truncated: false,
      hasStderr: false,
      maxOutputBytes: this.maxOutputBytes,
    };

    this._runs.set(run.id, run);

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    let finalized = false;
    let killTimer = null;
    let child = null;
    let lastTruncatedEmitAt = 0;

    const finalize = (updates) => {
      if (finalized) {
        return;
      }
      finalized = true;

      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }

      if (!run.truncated) {
        const tailStdout = stdoutDecoder.end();
        const tailStderr = stderrDecoder.end();
        const tail = `${tailStdout}${tailStderr}`;
        if (tail.length > 0) {
          run.output += tail;
          run.capturedBytes += Buffer.byteLength(tail, 'utf8');
          this.emit('run:chunk', {
            id: run.id,
            stream: tailStderr && !tailStdout ? 'stderr' : 'stdout',
            text: tail,
            capturedBytes: run.capturedBytes,
            totalBytes: run.totalBytes,
            droppedBytes: run.droppedBytes,
            truncated: run.truncated,
            hasStderr: run.hasStderr,
          });
        }
      }

      Object.assign(run, updates, {
        stdinClosed: true,
        finishedAt: new Date().toISOString(),
      });

      if (this._active && this._active.run.id === run.id) {
        this._active = null;
      }

      this.emit('run:finalized', serializeRun(run));
    };

    const appendChunk = (streamName, chunk) => {
      if (finalized || !Buffer.isBuffer(chunk) || chunk.length === 0) {
        return;
      }

      const prevHasStderr = run.hasStderr;
      if (streamName === 'stderr') {
        run.hasStderr = true;
      }

      run.totalBytes += chunk.length;

      let decodedText = '';
      let justTruncated = false;

      if (!run.truncated) {
        const remaining = run.maxOutputBytes - run.capturedBytes;
        const decoder = streamName === 'stderr' ? stderrDecoder : stdoutDecoder;

        if (chunk.length <= remaining) {
          decodedText = decoder.write(chunk);
          run.capturedBytes += Buffer.byteLength(decodedText, 'utf8');
        } else {
          if (remaining > 0) {
            const slice = chunk.subarray(0, remaining);
            decodedText = decoder.write(slice);
            run.capturedBytes += Buffer.byteLength(decodedText, 'utf8');
          }
          run.truncated = true;
          justTruncated = true;
          run.droppedBytes = Math.max(0, run.totalBytes - run.capturedBytes);
        }
      } else {
        run.droppedBytes = Math.max(0, run.totalBytes - run.capturedBytes);
      }

      if (decodedText.length > 0) {
        run.output += decodedText;
      }

      // After truncation, throttle metadata-only chunk events so very large streams never flood IPC.
      if (run.truncated && !justTruncated && prevHasStderr === run.hasStderr) {
        const now = Date.now();
        if (now - lastTruncatedEmitAt < 120) {
          return;
        }
        lastTruncatedEmitAt = now;
      } else if (justTruncated) {
        lastTruncatedEmitAt = Date.now();
      }

      this.emit('run:chunk', {
        id: run.id,
        stream: streamName,
        text: decodedText,
        capturedBytes: run.capturedBytes,
        totalBytes: run.totalBytes,
        droppedBytes: run.droppedBytes,
        truncated: run.truncated,
        hasStderr: run.hasStderr,
      });
    };

    try {
      const launch = this.profile.buildLaunch(command, this.env);
      child = spawn(this.shell, launch.args, {
        ...launch.options,
        cwd,
        env: launch.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      const snapshot = serializeRun(run);
      this.emit('run:created', snapshot);
      finalize({
        status: 'launch_error',
        errorMessage: formatSpawnError(err, this.shell, cwd),
      });
      return serializeRun(run);
    }

    this._active = {
      run,
      child,
      setKillTimer: (timer) => {
        killTimer = timer;
      },
      isFinalized: () => finalized,
    };

    const initialSnapshot = serializeRun(run);
    this.emit('run:created', initialSnapshot);

    const markStdinClosed = () => {
      if (finalized || run.stdinClosed) {
        return;
      }
      run.stdinClosed = true;
      this.emit('run:stdin-closed', { id: run.id });
    };

    if (child.stdin) {
      child.stdin.on('error', () => {
        markStdinClosed();
      });
      child.stdin.on('close', () => {
        markStdinClosed();
      });
    } else {
      run.stdinClosed = true;
    }

    if (child.stdout) {
      child.stdout.on('data', (chunk) => appendChunk('stdout', chunk));
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => appendChunk('stderr', chunk));
    }

    child.once('error', (err) => {
      finalize({
        status: 'launch_error',
        errorMessage: formatSpawnError(err, this.shell, cwd),
      });
    });

    child.once('close', (code, signal) => {
      let status;
      if (run.stopRequested) {
        status = 'stopped';
      } else if (signal) {
        status = 'signaled';
      } else if (code === 0) {
        status = 'completed';
      } else {
        status = 'failed';
      }

      finalize({
        status,
        exitCode: typeof code === 'number' ? code : null,
        signal: signal || null,
      });
    });

    return initialSnapshot;
  }

  sendInput({ runId, text, appendNewline = true } = {}) {
    if (typeof text !== 'string') {
      throw new Error('Input text must be a string.');
    }
    if (!this._active) {
      return { sent: false, reason: 'no_active_run' };
    }
    if (runId && this._active.run.id !== runId) {
      return { sent: false, reason: 'run_mismatch' };
    }

    const { run, child, isFinalized } = this._active;
    if (isFinalized()) {
      return { sent: false, reason: 'already_finalized' };
    }
    if (!child.stdin || child.stdin.destroyed || child.stdin.writableEnded || run.stdinClosed) {
      run.stdinClosed = true;
      return { sent: false, reason: 'stdin_closed' };
    }

    const payload = appendNewline ? `${text}\n` : text;
    try {
      child.stdin.write(payload, 'utf8');
      return {
        sent: true,
        id: run.id,
        bytes: Buffer.byteLength(payload, 'utf8'),
      };
    } catch {
      run.stdinClosed = true;
      this.emit('run:stdin-closed', { id: run.id });
      return { sent: false, reason: 'stdin_closed' };
    }
  }

  closeStdin(runId) {
    if (!this._active) {
      return { closed: false, reason: 'no_active_run' };
    }
    if (runId && this._active.run.id !== runId) {
      return { closed: false, reason: 'run_mismatch' };
    }

    const { run, child, isFinalized } = this._active;
    if (isFinalized()) {
      return { closed: false, reason: 'already_finalized' };
    }
    if (!child.stdin || child.stdin.destroyed || child.stdin.writableEnded || run.stdinClosed) {
      run.stdinClosed = true;
      return { closed: false, reason: 'already_closed' };
    }

    run.stdinClosed = true;
    try {
      child.stdin.end();
    } catch {
      // Ignore stream shutdown errors.
    }
    this.emit('run:stdin-closed', { id: run.id });
    return { closed: true, id: run.id };
  }

  stop(runId) {
    if (!this._active) {
      return { stopped: false, reason: 'no_active_run' };
    }
    if (runId && this._active.run.id !== runId) {
      return { stopped: false, reason: 'run_mismatch' };
    }

    const { run, child, setKillTimer, isFinalized } = this._active;
    if (isFinalized()) {
      return { stopped: false, reason: 'already_finalized' };
    }

    const alreadyRequested = run.stopRequested;
    run.stopRequested = true;

    if (this.profile.platform === 'win32') {
      killWindowsProcessTree(child);
      if (!alreadyRequested) {
        // A process that escaped the tree can keep the pipes open forever. Close our ends once the
        // shell is gone so the run still finalizes and the next command can start.
        const timer = setInterval(() => {
          if (child.exitCode !== null || child.signalCode !== null) {
            if (child.stdin && !child.stdin.destroyed) {
              child.stdin.destroy();
            }
            child.stdout.destroy();
            child.stderr.destroy();
          }
        }, this.stopGraceMs);
        timer.unref();
        setKillTimer(timer);
      }
      return { stopped: true, id: run.id, signal: 'SIGKILL' };
    }

    signalProcessGroup(child, alreadyRequested ? 'SIGKILL' : 'SIGTERM');

    if (!alreadyRequested) {
      const timer = setTimeout(() => {
        if (!isFinalized()) {
          signalProcessGroup(child, 'SIGKILL');
        }
      }, this.stopGraceMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
      setKillTimer(timer);
    }

    return {
      stopped: true,
      id: run.id,
      signal: alreadyRequested ? 'SIGKILL' : 'SIGTERM',
    };
  }

  dispose() {
    if (!this._active) {
      return;
    }
    const { run, child } = this._active;
    run.stopRequested = true;
    if (this.profile.platform === 'win32') {
      // Synchronous: the app is quitting and must not leave the command running.
      killWindowsProcessTree(child, { sync: true });
    } else {
      signalProcessGroup(child, 'SIGKILL');
    }
    this._active = null;
  }
}

function formatSpawnError(err, shell, cwd) {
  if (!err) {
    return 'Failed to launch process.';
  }
  const code = err.code ? `[${err.code}] ` : '';
  if (err.code === 'ENOENT') {
    return `${code}Could not start "${shell}" in "${cwd}" (shell or working directory not found).`;
  }
  if (err.code === 'EACCES') {
    return `${code}Permission denied launching "${shell}" in "${cwd}".`;
  }
  return `${code}${err.message || String(err)}`;
}

module.exports = {
  CommandRunner,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_STOP_GRACE_MS,
};
