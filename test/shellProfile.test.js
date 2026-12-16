'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { CommandRunner } = require('../src/main/runner');
const { checkEnvironment } = require('../src/main/envCheck');
const { resolveShellProfile } = require('../src/main/shellProfile');

const isWindows = process.platform === 'win32';

async function run(runner, command, cwd = os.tmpdir()) {
  const finalized = once(runner, 'run:finalized');
  runner.start({ command, cwd });
  return (await finalized)[0];
}

test('macOS keeps running zsh -c with the command as a single untouched argument', () => {
  const profile = resolveShellProfile({ platform: 'darwin', env: {} });
  const launch = profile.buildLaunch('echo "a b"\npwd', { PATH: '/bin' });
  assert.equal(profile.shell, '/bin/zsh');
  assert.equal(profile.label, '/bin/zsh -c');
  assert.deepEqual(launch, {
    args: ['-c', 'echo "a b"\npwd'],
    env: { PATH: '/bin' },
    options: { detached: true },
  });
});

test('Windows falls back to Windows PowerShell 5.1 when pwsh is not installed', () => {
  const profile = resolveShellProfile({ platform: 'win32', env: { Path: '', SystemRoot: 'C:\\Windows' } });
  assert.equal(profile.shell, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

test('Windows ignores relative PATH entries when looking for pwsh', { skip: !isWindows }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-pwsh-'));
  const previousCwd = process.cwd();
  try {
    fs.writeFileSync(path.join(dir, 'pwsh.exe'), '');
    process.chdir(dir);
    assert.match(resolveShellProfile({ env: { Path: '.' } }).shell, /powershell\.exe$/);
    assert.equal(resolveShellProfile({ env: { Path: dir } }).shell, path.join(dir, 'pwsh.exe'));
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

if (isWindows) {
  const installed = resolveShellProfile();
  const builtIn = resolveShellProfile({ env: { SystemRoot: process.env.SystemRoot } });
  const profiles = installed.shell === builtIn.shell ? [builtIn] : [installed, builtIn];

  for (const profile of profiles) {
    test(`${profile.label}: exit status follows the last command`, async () => {
      const runner = new CommandRunner({ profile });
      const cases = [
        ['cmd /c exit 7', 'failed', 7],
        ['cmd /c exit 7; echo recovered', 'completed', 0],
        ['Get-Item C:\\tn-does-not-exist', 'failed', 1],
        ['throw "boom"', 'failed', 1],
        ['exit 5', 'failed', 5],
        ['echo ok # trailing comment', 'completed', 0],
        ['cmd /c exit 0', 'completed', 0],
      ];
      for (const [command, status, exitCode] of cases) {
        const done = await run(runner, command);
        assert.deepEqual([command, done.status, done.exitCode], [command, status, exitCode]);
      }
    });

    test(`${profile.label}: table output is not lost at the end of a run`, async () => {
      const runner = new CommandRunner({ profile });
      const ok = await run(runner, 'pwd');
      assert.equal(ok.exitCode, 0);
      assert.ok(ok.output.includes(os.tmpdir()), ok.output);

      const failed = await run(runner, '[pscustomobject]@{ name = "row-1" }; cmd /c exit 4');
      assert.equal(failed.exitCode, 4);
      assert.match(failed.output, /row-1/);
    });

    test(`${profile.label}: passes quotes, here-strings, and param blocks through unchanged`, async () => {
      const runner = new CommandRunner({ profile });
      const quotes = await run(runner, `echo 'a "b" \\" %PATH% $x'`);
      assert.equal(quotes.output, 'a "b" \\" %PATH% $x\r\n');

      const hereString = await run(runner, "$t = @'\n日本語 \"$x\"\n2\n'@\n$t.Length; $t");
      assert.equal(hereString.status, 'completed');
      assert.match(hereString.output, /日本語 "\$x"/);

      const param = await run(runner, 'param($a = 3)\necho "a=$a"');
      assert.equal(param.output, 'a=3\r\n');
    });

    test(`${profile.label}: parse errors run nothing and stay readable`, async () => {
      const runner = new CommandRunner({ profile });
      const done = await run(runner, 'echo before\nif (');
      assert.equal(done.status, 'failed');
      assert.equal(done.hasStderr, true);
      assert.match(done.output, /ParserError: line 2/);
      assert.doesNotMatch(done.output, /before/);
      assert.doesNotMatch(done.output, /\uFFFD/);
    });

    test(`${profile.label}: errors are plain text and the command is not left in the environment`, async () => {
      const runner = new CommandRunner({ profile });
      const error = await run(runner, 'Write-Error "失敗"');
      assert.match(error.output, /失敗/);
      assert.doesNotMatch(error.output, /\u001b\[/);

      const env = await run(runner, 'cmd /c set TERMINAL_NOTEBOOK');
      assert.doesNotMatch(env.output, /TERMINAL_NOTEBOOK_COMMAND/);
    });

    test(`${profile.label}: the inserted version check command works`, async () => {
      const runner = new CommandRunner({ profile });
      const done = await run(runner, checkEnvironment(process.env, profile).checkCommand);
      assert.equal(done.status, 'completed');
      assert.ok(done.output.includes(process.version), done.output);
      assert.match(done.output, /npm\.cmd\r\n\d+\./);
    });
  }

  test('commands longer than the 32,767-character Windows command line limit still run', async () => {
    const done = await run(new CommandRunner(), `echo "${'x'.repeat(40000)}"`);
    assert.equal(done.status, 'completed');
    assert.equal(done.output.trim().length, 40000);
  });

  test('Stop finalizes the run even if an escaped process still holds the output pipes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-escape-'));
    const pidFile = path.join(dir, 'pid');
    fs.writeFileSync(
      path.join(dir, 'escape.js'),
      `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'inherit', windowsHide: true });
       require('fs').writeFileSync('pid', String(c.pid)); c.unref();`,
    );
    const runner = new CommandRunner({ stopGraceMs: 300 });
    let escapedPid = null;
    try {
      const finalized = once(runner, 'run:finalized');
      const { id } = runner.start({ command: 'node escape.js; Start-Sleep 20', cwd: dir });
      while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8')) {
        await new Promise((r) => setTimeout(r, 50));
      }
      escapedPid = Number(fs.readFileSync(pidFile, 'utf8'));
      await new Promise((r) => setTimeout(r, 500));
      const stoppedAt = Date.now();
      runner.stop(id);
      const [done] = await finalized;
      assert.equal(done.status, 'stopped');
      assert.ok(Date.now() - stoppedAt < 5000);
      assert.equal(runner.isRunning(), false);
    } finally {
      if (escapedPid) {
        try {
          process.kill(escapedPid);
        } catch {
          // Already gone.
        }
      }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}
