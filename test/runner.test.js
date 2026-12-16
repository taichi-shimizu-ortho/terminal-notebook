'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CommandRunner } = require('../src/main/runner');

const isWindows = process.platform === 'win32';
const EOL = isWindows ? '\r\n' : '\n';

// The app runs zsh on macOS and PowerShell on Windows, so each scenario needs both spellings.
function forShell(zsh, powershell) {
  return isWindows ? powershell : zsh;
}

function waitForFinalized(runner, runId, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const existing = runner.getRun(runId);
    if (existing && existing.status !== 'running') {
      resolve(existing);
      return;
    }

    const timer = setTimeout(() => {
      runner.off('run:finalized', onFinalized);
      reject(new Error(`Timed out waiting for run ${runId} to finalize.`));
    }, timeoutMs);

    const onFinalized = (run) => {
      if (run.id === runId) {
        clearTimeout(timer);
        runner.off('run:finalized', onFinalized);
        resolve(run);
      }
    };

    runner.on('run:finalized', onFinalized);
  });
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

test('runs a multiline script and isolates outputs across separate runs', async () => {
  const runner = new CommandRunner();
  const cwd = os.tmpdir();

  const first = runner.start({
    command: 'echo "first line 1"\necho "first line 2"',
    cwd,
  });
  const firstDone = await waitForFinalized(runner, first.id);

  assert.equal(firstDone.status, 'completed');
  assert.equal(firstDone.exitCode, 0);
  assert.equal(firstDone.output, `first line 1${EOL}first line 2${EOL}`);

  const second = runner.start({
    command: forShell('printf "only-second-output"', '[Console]::Write("only-second-output")'),
    cwd,
  });
  const secondDone = await waitForFinalized(runner, second.id);

  assert.equal(secondDone.status, 'completed');
  assert.equal(secondDone.exitCode, 0);
  assert.equal(secondDone.output, 'only-second-output');
  assert.notEqual(secondDone.id, firstDone.id);
  assert.equal(runner.listRuns().length, 2);
});

test('supports working directories with spaces, Japanese characters, and shell metacharacters', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-cwd-'));
  const trickyDir = path.join(baseDir, 'テスト フォルダ $(echo nope)');
  fs.mkdirSync(trickyDir, { recursive: true });
  const realTrickyDir = fs.realpathSync(trickyDir);

  try {
    const runner = new CommandRunner();
    const run = runner.start({ command: forShell('pwd', 'echo $PWD.ProviderPath'), cwd: trickyDir });
    const done = await waitForFinalized(runner, run.id);

    assert.equal(done.status, 'completed');
    assert.equal(done.exitCode, 0);
    assert.equal(done.output.trim(), realTrickyDir);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('captures UTF-8 output and stderr', async () => {
  const runner = new CommandRunner();
  const run = runner.start({
    command: forShell(
      'echo "日本語テスト 🚀"\necho "stderrメッセージ" >&2',
      'echo "日本語テスト 🚀"\n[Console]::Error.WriteLine("stderrメッセージ")',
    ),
    cwd: os.tmpdir(),
  });
  const done = await waitForFinalized(runner, run.id);

  assert.equal(done.status, 'completed');
  assert.equal(done.exitCode, 0);
  assert.equal(done.hasStderr, true);
  assert.match(done.output, /日本語テスト 🚀/);
  assert.match(done.output, /stderrメッセージ/);
});

test('distinguishes nonzero exit, signal termination, and launch failure', async () => {
  const runner = new CommandRunner();

  // 1. Nonzero exit
  const nonzero = runner.start({
    command: forShell(
      'echo "about to fail" >&2; exit 42',
      '[Console]::Error.WriteLine("about to fail"); exit 42',
    ),
    cwd: os.tmpdir(),
  });
  const nonzeroDone = await waitForFinalized(runner, nonzero.id);
  assert.equal(nonzeroDone.status, 'failed');
  assert.equal(nonzeroDone.exitCode, 42);
  assert.equal(nonzeroDone.signal, null);
  assert.match(nonzeroDone.output, /about to fail/);

  // 2. Signal termination (Windows has no signals; an external kill is an ordinary nonzero exit)
  const signaled = runner.start({
    command: forShell('kill -9 $$', 'Stop-Process -Id $PID -Force'),
    cwd: os.tmpdir(),
  });
  const signaledDone = await waitForFinalized(runner, signaled.id);
  if (isWindows) {
    assert.equal(signaledDone.status, 'failed');
    assert.notEqual(signaledDone.exitCode, 0);
  } else {
    assert.equal(signaledDone.status, 'signaled');
    assert.equal(signaledDone.signal, 'SIGKILL');
  }

  // 3. Launch failure (non-existent cwd)
  const missingCwd = path.join(os.tmpdir(), `tn-does-not-exist-${Date.now()}`);
  const launchErr = runner.start({
    command: 'echo unreachable',
    cwd: missingCwd,
  });
  const launchErrDone = await waitForFinalized(runner, launchErr.id);
  assert.equal(launchErrDone.status, 'launch_error');
  assert.ok(launchErrDone.errorMessage);
  assert.match(launchErrDone.errorMessage, /ENOENT/);
});

test('allows only one active run at a time', async () => {
  const runner = new CommandRunner();
  const run = runner.start({
    command: 'sleep 5',
    cwd: os.tmpdir(),
  });

  try {
    assert.equal(runner.isRunning(), true);
    assert.throws(
      () => runner.start({ command: 'echo second', cwd: os.tmpdir() }),
      /already running/i,
    );
  } finally {
    runner.stop(run.id);
    await waitForFinalized(runner, run.id);
  }
  assert.equal(runner.isRunning(), false);
});

test('Stop terminates a long-running command and its ordinary child processes', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-stop-'));
  const pidFile = path.join(tempDir, 'child.pid');
  // Windows only: a grandchild of the shell (PowerShell -> cmd -> node) that records its own PID.
  fs.writeFileSync(
    path.join(tempDir, 'child.js'),
    'require("fs").writeFileSync("child.pid", String(process.pid)); setTimeout(() => {}, 30000);',
  );

  try {
    const runner = new CommandRunner({ stopGraceMs: 400 });
    const run = runner.start({
      command: forShell(
        `sleep 30 & echo $! > "${pidFile}"; echo "STARTED"; wait`,
        'cmd /c "node child.js"',
      ),
      cwd: tempDir,
    });

    // Wait until child pid is written and output confirms startup.
    const deadline = Date.now() + 10000;
    let childPid = null;
    while (Date.now() < deadline) {
      if (fs.existsSync(pidFile)) {
        const raw = fs.readFileSync(pidFile, 'utf8').trim();
        if (/^\d+$/.test(raw)) {
          childPid = Number(raw);
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(childPid, 'Expected child sleep PID to be recorded');
    assert.equal(isProcessAlive(childPid), true, 'Expected child process to be running before Stop');

    const stopResult = runner.stop(run.id);
    assert.equal(stopResult.stopped, true);

    const done = await waitForFinalized(runner, run.id, 5000);
    assert.equal(done.status, 'stopped');

    // Allow OS a brief moment to reap the signaled child process.
    const reapDeadline = Date.now() + 2000;
    while (Date.now() < reapDeadline && isProcessAlive(childPid)) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(isProcessAlive(childPid), false, 'Expected child process to be terminated by Stop');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('truncates long UTF-8 output cleanly without corrupting multibyte characters and keeps later runs separate', async () => {
  const maxOutputBytes = 1024;
  const runner = new CommandRunner({ maxOutputBytes });

  const longRun = runner.start({
    command: `node -e 'process.stdout.write("あいうえお".repeat(500))'`,
    cwd: os.tmpdir(),
  });
  const longDone = await waitForFinalized(runner, longRun.id);

  assert.equal(longDone.status, 'completed');
  assert.equal(longDone.truncated, true);
  assert.ok(longDone.totalBytes > maxOutputBytes);
  assert.ok(longDone.droppedBytes > 0);
  assert.ok(Buffer.byteLength(longDone.output, 'utf8') <= maxOutputBytes);
  assert.equal(longDone.capturedBytes, Buffer.byteLength(longDone.output, 'utf8'));
  assert.equal(longDone.output.includes('\uFFFD'), false, 'Should not emit UTF-8 replacement characters');

  const followUp = runner.start({
    command: 'echo "clean follow-up"',
    cwd: os.tmpdir(),
  });
  const followUpDone = await waitForFinalized(runner, followUp.id);
  assert.equal(followUpDone.status, 'completed');
  assert.equal(followUpDone.truncated, false);
  assert.equal(followUpDone.output, `clean follow-up${EOL}`);
});

test('does not hang on stdin prompts because stdin is ignored', async () => {
  const runner = new CommandRunner();
  const run = runner.start({
    command: forShell(
      'read -r answer || echo "stdin-closed"',
      'try { Read-Host "answer" } catch { echo "stdin-closed" }',
    ),
    cwd: os.tmpdir(),
  });
  const done = await waitForFinalized(runner, run.id);

  assert.equal(done.status, 'completed');
  assert.equal(done.output.trim(), 'stdin-closed');
});
