# Terminal Notebook (macOS / Windows)

A small, local-first macOS and Windows desktop app (Electron + Node.js) built to run shell commands copied from browser-based chat LLMs (such as Monica) one run at a time, keep each run's output isolated in its own card, search inside a single run's output, and copy **only** the result you need back to the clipboard.

> **Current status:** Phase 1 (**Run and copy**) and Phase 2 (**Search and history**) are implemented. Phase 3 is documented below as a planned roadmap and is not yet implemented.

---

## Setup & Launch

### Prerequisites
- macOS with `/bin/zsh`, or Windows 10/11 with PowerShell (PowerShell 7 is used when installed, otherwise the built-in Windows PowerShell 5.1)
- Node.js 20+ and npm (`node -v`, `npm -v`)
- `uv` is optional

### Install & Run

```bash
npm install
npm start
```

> If your environment routes HTTPS traffic through a proxy (or uses npm's `allow-scripts` policy) and Electron's binary was not downloaded automatically during `npm install`, run:
> `NODE_USE_ENV_PROXY=1 node node_modules/electron/install.js`
>
> In PowerShell: `$env:NODE_USE_ENV_PROXY=1; node node_modules/electron/install.js`

### Start Menu Shortcut (Windows)

There is no packaged `.exe`, so create a shortcut that starts Electron with this folder. In PowerShell, from the project folder:

1. Install the dependencies and make sure Electron's binary is downloaded (`npm install` alone may not fetch it until the first launch):

   ```powershell
   npm.cmd install
   node node_modules/electron/install.js
   ```

2. Create the shortcut:

   ```powershell
   $dir = (Get-Location).Path
   $lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Terminal Notebook.lnk'
   $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
   $s.TargetPath = "$dir\node_modules\electron\dist\electron.exe"
   $s.Arguments = "`"$dir`""
   $s.WorkingDirectory = $dir
   $s.Save()
   ```

3. Press the Windows key, search for **Terminal Notebook**, right-click it, and choose **Pin to Start**.

The shortcut shows Electron's default icon. It stores absolute paths: if you move the project folder, run step 2 again; if you delete `node_modules`, run step 1 again. To remove it, delete `Terminal Notebook.lnk` from the folder that opens with `explorer.exe shell:Programs`.

### Run Automated Tests

```bash
npm test
```

---

## Everyday Workflow (Phases 1 & 2)

1. Click **Choose Folder…** to pick a working directory using the native folder picker.
2. Paste a single command or multiline shell script into the plain-text editor.
3. Review the full command and working directory, then press **Enter** or click **Run** (press **Shift+Enter** to insert a newline).
   - Opening the app, pasting text (including multiline commands), or changing folders **never** executes anything automatically; pasted newlines are preserved.
   - **PSReadLine-style history & completion (Windows two-way sync):** On Windows, the editor reads from and appends executed commands to `%APPDATA%\Microsoft\Windows\PowerShell\PSReadLine\ConsoleHost_history.txt` (refreshing on window focus). Typing shows a history prediction dropdown (`Tab` / `→` to complete, `↑`/`↓` to browse history or pick an item, `Ctrl+R` for reverse history search, and `Tab` on path tokens to complete files/folders in the selected working directory).
   - **zsh-style suggestions & completion (macOS two-way sync):** On macOS, the editor reads from and appends executed commands to `~/.zsh_history` (or `$ZDOTDIR/.zsh_history`), refreshing on window focus. As with the `zsh-autosuggestions` plugin, the most recent command starting with what you typed appears in gray after the caret: `→`, `End`, or `Ctrl+E` accepts it, `Option+→` accepts one word, `Esc` dismisses it, and `Enter` runs only what you actually typed. `↑`/`↓` walk the whole history, `Ctrl+R` searches it, and `Tab` completes files/folders using zsh quoting. The plugin does not need to be installed. zsh writes a Terminal window's commands to the shared history file when that window's shell exits, so commands from a window that is still open are not suggested yet. Command names, options, and subcommands are not completed.
   - Once execution starts cleanly, the command editor clears automatically so it is ready for the next paste (the exact executed command stays visible in its run card).
   - **Run Steps in Order (macOS):** When the editor holds two or more commands, press **`⌘Enter`** or click **Run N Steps in Order** to run them one after another, each in its own card. Blank lines are skipped, and `# comments` are not executed but shown as the card's label. The first command that fails (or **Stop**) ends the sequence, and that command and the remaining ones return to the editor. Each step is a separate shell, so from the first line that later lines may depend on (`cd`, variables, `source`, loops, functions, heredocs, `&`, …) the rest runs together as one step. Plain **Enter** still runs everything as one script in one card.
4. Inspect the result in its own card (command, working directory, status/exit code, and captured output).
5. Copy back to your browser chat:
   - **Copy Output** copies **only** that run's captured plain-text output — no prior runs, no UI labels, and no card metadata.
   - **Copy Command + Output** copies both the command and captured output with explicit plain-text boundaries (`=== COMMAND ===` / `=== OUTPUT ===`).
6. Search within a single run:
   - Click any card to select it, then press **`Cmd+F`** (`Ctrl+F` on Windows; or click **Find** on the card / header).
   - Search applies **only** to the selected run's output, showing match count (`current / total`) with **Prev** / **Next** (`Shift+Enter` / `Enter`, `Shift+Cmd+G` / `Cmd+G`) navigation and optional case sensitivity (`Aa`).
7. Opt-in local history:
   - History is **off by default** (in-memory only).
   - Click **History** in the header to opt in to saving completed runs locally across restarts, or click **Delete Local History** to permanently delete saved history from disk and clear completed cards.

---

## Shell Behavior, Security & Limitations

### How commands are executed
- On macOS, commands are executed from the Electron main process using Node.js `child_process.spawn('/bin/zsh', ['-c', command], { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true })`.
- The working directory is passed via `spawn`'s `cwd` option rather than interpolated into the shell script, so folders containing spaces, Japanese characters, or shell metacharacters work safely.
- Only **one active run** is allowed at a time.
- **Interactive stdin input:** While a run is active, an **Interactive Input (stdin)** text box appears directly below the card's captured output. You can type, paste, and freely edit text (including Japanese IME conversion), then press **Enter** (or click **Send (Enter)**) to confirm and send that line to the running command's standard input (empty Enter is supported for default answers). A **Hide** toggle masks typed characters for sensitive inputs (private URLs, tokens), and **EOF** closes standard input. Sent input is never written to history or injected into captured output by the app.
- Both `stdout` and `stderr` are captured and attached to the active run. **Exact cross-stream ordering between `stdout` and `stderr` is not guaranteed** because OS pipe buffering delivers chunks independently.
- A run card is finalized only after stdio streams close (`close` event). Launch failures (`Launch Error`), non-zero exit codes (`Exit <N>`), external signal termination (`Signal <SIG>`), and user-requested stops (`Stopped`) are reported distinctly.

### Windows differences
- **Commands are PowerShell, not zsh/bash.** Paste PowerShell commands; a zsh/bash script will generally not work. The shell in use is shown in the header. `&&` and `||` need PowerShell 7.
- PowerShell runs with `-NoProfile`, so aliases and functions from your profile are not available. Both UTF-8 output and UTF-8 stdin (`[Console]::InputEncoding`) are configured so interactive prompts (such as Node `readline`, Python `input()`, and PowerShell `Read-Host`) work with Japanese text. The app does not change your execution policy: if it is `Restricted`, use `npm.cmd` instead of `npm`.
- The command is passed to PowerShell through a temporary environment variable that is removed before your command runs. It is not written to disk.
- Output is captured as UTF-8. `PYTHONIOENCODING=utf-8` is set for the command unless you already define it, because Python otherwise uses the legacy code page (such as cp932) for piped output. Other programs that always write a legacy code page may still appear garbled.
- The exit code is that of the last command, as in zsh. A failed cmdlet or an uncaught error reports `Exit 1`.
- PowerShell itself discards table output it has not printed yet when a script calls `exit` (for example `pwd; exit 3`). Wide tables are cut to about 120 columns; use `Format-List` or `Out-String -Width 400` for full values.
- **Stop** force-terminates the process tree immediately with `taskkill /T /F`; Windows has no `SIGTERM` equivalent for console programs, so they get no chance to clean up. A process whose parent has already exited is not found and must be stopped manually.
- Windows has no signals, so a command killed from outside is shown as `Exit <N>`, not `Signal <SIG>`.

### Stopping a running command (macOS)
- Clicking **Stop** sends `SIGTERM` to the run's process group (`-pid`) so both `/bin/zsh` and ordinary child processes it spawned are terminated.
- If the process group is still alive after 1.5 seconds (or if you click **Force Stop**), `SIGKILL` is sent to the process group.
- **Limitation:** Child processes that explicitly detach into a new session or process group (for example via `setsid` or daemonizing helpers) may not be terminated by the process-group signal and must be stopped manually.

### Output size limit & truncation
- Captured output is capped at **512 KiB** (UTF-8 byte-safe boundary so multibyte characters are never split mid-character).
- When output exceeds 512 KiB, the card displays a visible truncation warning banner.
- **Copy Output** always copies the exact captured text shown in the card (without the truncation banner, search highlights, or any UI labels).

### Opt-in local history & secrets warning
- Local history is **disabled by default**. While disabled, nothing is written to `history.json`.
- Separately from this setting, each executed command (never its output) is appended to your own shell history, as it would be in a terminal: `~/.zsh_history` on macOS, PSReadLine history on Windows.
- When enabled, completed runs (up to the most recent 100 runs) are saved locally inside Electron's `userData/terminal-notebook-data/history.json` with owner-only file permissions (`0600`). On Windows the file is protected by the access permissions of your user profile folder instead.
- **Secrets warning:** Commands and captured outputs may contain API keys, tokens, passwords, or private paths and are stored unencrypted on local disk when opt-in history is enabled. Use **History → Delete Local History** to remove the history file from disk at any time.

### Out of scope
- Full PTY emulation, raw-keystroke / TUI / full-screen terminal apps (`vim`, `less`, `top`, arrow-key menus), and TTY-only password prompts (`sudo` reading `/dev/tty`) are out of scope. Standard line-based interactive stdin prompts (such as Node `readline`, Python `input()`, `read`, and `Read-Host`) are supported via the running card's Interactive Input text box, and the app never answers prompts automatically.
- No Monica API, browser automation, remote execution, telemetry, or automatic sharing.

### Security, permissions, and `PATH` behavior
- **User permissions:** Commands run with your normal user account permissions. Reviewing a command in the editor is **not** sandboxing it.
- **Renderer isolation:** The Electron window loads only local app files with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, a strict Content-Security-Policy, and blocked external navigation/new windows. Captured output and search highlights are rendered strictly via text and `<mark>` DOM nodes (never raw HTML).
- **GUI `PATH` vs Terminal sessions:** Apps launched from Finder/Dock (GUI launch) may inherit a minimal `PATH` that differs from an interactive Terminal, and they cannot see environment variables exported only inside an existing Terminal session.
- **Checking `node`, `npm`, and optional `uv`:** Click **Environment** in the top bar to see whether `node`, `npm`, and `uv` are found on the app's inherited `PATH` (read-only filesystem scan; executes no commands). You can also click **Insert Version Check Command** to paste a diagnostic snippet into the editor and run it manually. The app **never** modifies your shell startup files (such as `~/.zshrc`).

---

## Manual Verification Checklist (UI & Clipboard)

Run `npm start` and verify each item manually. The commands below are for macOS; on Windows use `Ctrl` instead of `Cmd`, and `Start-Sleep 30` instead of `sleep 30 & wait`:

### Phase 1 checks
- [ ] **No auto-run on paste / folder change:** Choose a folder, paste a multiline command, and confirm nothing executes until you click **Run**. Confirm the editor clears automatically once **Run** starts.
- [ ] **Isolated Copy Output:** Run two commands with distinct outputs. Click **Copy Output** on the second card, paste into a text editor, and confirm the clipboard contains **only** the second run's captured output.
- [ ] **Spaces & Japanese folder path:** Select a folder containing spaces and Japanese characters (e.g., `テスト フォルダ`), run `pwd`, and verify the card prints that exact folder path.
- [ ] **UTF-8, stderr, nonzero exit, and Stop:** Verify Japanese/emoji output, stderr capture (`includes stderr`), non-zero exit badge, and stopping `sleep 30 & wait`.
- [ ] **Long output stream & card isolation:** Run `node -e 'for (let i = 1; i <= 30000; i++) console.log("line " + i + " " + "x".repeat(40))'`, verify the truncation banner appears, the UI stays responsive, and a subsequent short command stays separate.

### Phase 2 checks
- [ ] **`Cmd+F` scoped to selected run:** Run two commands where only one (or both) contain a target string (e.g., a known DOI such as `10.1038/s41586-020-2649-2`). Select a card, press `Cmd+F`, and verify matches highlight **only** in the selected card with accurate `current / total` count and **Prev** / **Next** (`Shift+Enter` / `Enter`) navigation. Switch selection to the other card and confirm highlights move only to the newly selected card.
- [ ] **Copy Command + Output vs Copy Output:** Click **Copy Command + Output** and confirm the clipboard has `=== COMMAND ===` and `=== OUTPUT ===` boundaries. Then click **Copy Output** and confirm it still copies **only** the output text.
- [ ] **Opt-in local history + restart + delete:**
  - Open **History**, confirm the secrets warning is visible and opt-in is initially off.
  - Enable local history, run a long command containing a known DOI, quit the app (`Cmd+Q`), and launch `npm start` again.
  - Confirm the same run reopens and `Cmd+F` finds that DOI inside it.
  - Open **History**, click **Delete Local History → Confirm Delete History**, confirm the cards and disk file are cleared, and restart to verify nothing reappears.

---

## Roadmap (Planned — Not Yet Implemented)

### Phase 3 — Everyday use
- **Saved project folders & path insertion:** Save named working directory presets and provide a native file picker that inserts a shell-quoted path into the editor.
- **Long-output performance:** Improve rendering/virtualization for very long outputs so the interface stays snappy even with higher capture limits.
- **PTY support (conditional):** Revisit PTY emulation only if interactive commands become a real day-to-day requirement.
