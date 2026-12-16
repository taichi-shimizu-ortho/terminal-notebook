'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HistoryStore } = require('../src/main/historyStore');
const { CommandRunner } = require('../src/main/runner');
const { findTextMatches } = require('../src/renderer/runUtils');

function waitForFinalized(runner, runId, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const existing = runner.getRun(runId);
    if (existing && existing.status !== 'running') {
      resolve(existing);
      return;
    }
    const timer = setTimeout(() => {
      runner.off('run:finalized', onFinalized);
      reject(new Error(`Timed out waiting for run ${runId}`));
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

test('HistoryStore is opt-in (disabled by default) and does not write history to disk while disabled', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-hist-off-'));
  try {
    const store = new HistoryStore({ dataDir: dir });
    assert.equal(store.isEnabled(), false);
    assert.equal(store.getStatus().existsOnDisk, false);

    const saved = store.saveRuns([
      {
        id: 'run-1',
        sequence: 1,
        command: 'echo secret',
        cwd: dir,
        status: 'completed',
        output: 'secret\n',
      },
    ]);
    assert.equal(saved, false);
    assert.equal(fs.existsSync(store.historyPath), false);
    assert.deepEqual(store.loadRuns(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 2 acceptance: finds a known DOI in a long result and reopens that same run after restart when history is enabled', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-hist-doi-'));
  const targetDoi = '10.1038/s41586-020-2649-2';

  try {
    // Session 1: opt in to local history and run a command emitting a long output with a known DOI
    const store1 = new HistoryStore({ dataDir });
    store1.setEnabled(true);
    assert.equal(store1.isEnabled(), true);

    const runner1 = new CommandRunner();
    const run = runner1.start({
      command: `node -e '
        for (let i = 1; i <= 400; i++) {
          if (i === 237) {
            console.log("Record 237 DOI: ${targetDoi} (verified)");
          } else {
            console.log("Record " + i + " metadata payload " + "abc123 ".repeat(8));
          }
        }
      '`,
      cwd: os.tmpdir(),
    });
    const done = await waitForFinalized(runner1, run.id);
    assert.equal(done.status, 'completed');

    // Search in session 1
    const matches1 = findTextMatches(done.output, targetDoi);
    assert.equal(matches1.length, 1);
    assert.equal(done.output.slice(matches1[0].start, matches1[0].end), targetDoi);

    // Save to disk and check restrictive file permissions
    assert.equal(store1.saveRuns(runner1.listRuns()), true);
    assert.equal(fs.existsSync(store1.historyPath), true);
    if (process.platform !== 'win32') {
      // Windows has no POSIX mode bits; the file inherits the ACL of the user's profile folder.
      const stat = fs.statSync(store1.historyPath);
      assert.equal(stat.mode & 0o777, 0o600);
    }

    // Session 2 (simulated app restart): reopen same run from disk
    const store2 = new HistoryStore({ dataDir });
    assert.equal(store2.isEnabled(), true);
    const restoredRuns = store2.loadRuns();
    assert.equal(restoredRuns.length, 1);
    assert.equal(restoredRuns[0].id, done.id);
    assert.equal(restoredRuns[0].output, done.output);

    const runner2 = new CommandRunner();
    runner2.hydrateRuns(restoredRuns);

    const reopened = runner2.getRun(done.id);
    assert.ok(reopened);
    const matches2 = findTextMatches(reopened.output, targetDoi);
    assert.equal(matches2.length, 1);
    assert.equal(reopened.output.slice(matches2[0].start, matches2[0].end), targetDoi);

    // Subsequent run after restart gets next sequence number without ID collision
    const nextRun = runner2.start({ command: 'echo after-restart', cwd: os.tmpdir() });
    const nextDone = await waitForFinalized(runner2, nextRun.id);
    assert.equal(nextDone.sequence, 2);
    assert.equal(nextDone.id, 'run-2');

    // Delete history removes disk file cleanly
    const afterDelete = store2.deleteHistory();
    assert.equal(afterDelete.existsOnDisk, false);
    assert.equal(afterDelete.savedCount, 0);
    assert.equal(fs.existsSync(store2.historyPath), false);
    assert.deepEqual(store2.loadRuns(), []);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('HistoryStore skips in-progress runs and honors disabling without writing further runs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-hist-skip-'));
  try {
    const store = new HistoryStore({ dataDir: dir });
    store.setEnabled(true);
    store.saveRuns([
      { id: 'run-1', sequence: 1, command: 'echo a', cwd: dir, status: 'completed', output: 'a\n' },
      { id: 'run-2', sequence: 2, command: 'sleep 10', cwd: dir, status: 'running', output: '' },
    ]);
    assert.equal(store.loadRuns().length, 1);
    assert.equal(store.loadRuns()[0].id, 'run-1');

    store.setEnabled(false);
    assert.equal(store.isEnabled(), false);
    assert.equal(store.loadRuns().length, 0);
    assert.equal(
      store.saveRuns([
        { id: 'run-3', sequence: 3, command: 'echo c', cwd: dir, status: 'completed', output: 'c\n' },
      ]),
      false,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
