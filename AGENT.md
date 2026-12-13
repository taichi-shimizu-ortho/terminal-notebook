# Build Terminal Notebook for macOS

## Assignment

Build a small, local-first macOS desktop app that makes it easy to run commands copied from Monica and return the output of exactly one run. Use Electron and Node.js. Implement Phase 1 first; document Phases 2 and 3 without implementing them unless asked.

The motivating problem is not how to run shell commands. It is how to tell where one command's output ends, find relevant text in long output, and copy the right result without manually selecting terminal scrollback.

## Workspace boundaries

- Create or use a separate `terminal-notebook` project. Do not scaffold inside `article-ingest`. If the intended workspace is unclear, ask before creating files.
- The article import is already complete. Do not rerun the import, update its corpus, or modify its source or production Dropbox data.
- No Monica API, browser automation, remote execution, telemetry, or automatic sharing. The clipboard is the integration.

## Phase 1 — Run and copy

### User workflow

1. Choose a working directory with the native folder picker.
2. Paste a command or multiline shell script into a plain-text editor.
3. Review the full command and working directory, then click **Run**. Pasting, opening the app, and changing folders must never execute anything.
4. Show each execution in a separate card. A card contains the exact command, working directory, captured output, and status or exit code.
5. Click **Copy Output** on that card. Put only that run's captured output on the clipboard as plain text. Do not include previous runs, UI labels, or metadata.

### Implementation requirements

- Use Node.js `child_process.spawn` in the Electron main process. Execute the submitted text with a documented shell, such as `/bin/zsh` with `-c`, and pass the working directory through `cwd`, not by interpolating its path into the script. Support paths with spaces and Japanese characters.
- Keep the window on local app content. Disable renderer Node integration, enable context isolation, and expose only narrow, validated methods through the preload bridge. Do not render command output as HTML; treat it as untrusted text.
- Allow only one active run at a time. Capture stdout and stderr and associate both with the correct run. Do not promise exact cross-stream ordering. Finalize the card after the streams close, and make launch failures, nonzero exits, and signal termination distinguishable.
- Provide **Stop**. Verify that it stops a test command and its ordinary child processes; document any limitations. Set a reasonable output limit and visibly indicate truncation. Copy the same captured text that the card presents.
- Interactive input, PTY support, `sudo` prompts, and full-screen terminal programs are out of scope. Do not send input or answer prompts automatically.
- Document that commands run with the user's permissions: reviewing a command is not sandboxing it. Also document that GUI-launched apps may inherit a different `PATH` and cannot see shell variables set only in an existing Terminal session. Check `node` and `npm` from the app; `uv` is optional. Do not silently modify shell startup files.
- Keep Phase 1 history in memory. Do not save commands or output to disk or upload them.

### Acceptance tests

- Paste a multiline command and confirm it does not run until **Run** is clicked.
- Run two commands with distinct outputs. Copy the second card's output and verify that the clipboard contains only the second result.
- Use a test folder with spaces and Japanese characters and verify that `pwd` reports the selected folder.
- Verify UTF-8 output, stderr capture, a nonzero exit, and stopping a long-running command.
- Generate a long, harmless output stream and verify that its card remains usable and separate from other runs.
- Optional manual smoke test, only if the user selects the existing `article-ingest` folder: run `npm run corpus -- --update --dry-run`. Never remove `--dry-run`. If the project is unavailable, use generated output instead.

## Phase 2 — Search and history

- Implement `Cmd+F` for the selected run only, with match count and next/previous navigation.
- Add **Copy Command + Output**, with clear boundaries between the command and its result. Keep **Copy Output** unchanged.
- Add opt-in local history with a clear way to delete it. Warn that commands and output may contain secrets.
- Acceptance test: find a known DOI in a long result and reopen that same run after restarting the app when history is enabled.

## Phase 3 — Everyday use

- Save named project working directories and add a native file picker that inserts a shell-quoted path.
- Improve handling of long results without making the interface sluggish.
- Revisit PTY support only if interactive commands become a real requirement.

## Deliverables

- A runnable Phase 1 app, dependency lockfile, and README with macOS setup, launch instructions, shell behavior, and limitations.
- Automated tests where practical and a short manual verification checklist for the UI and clipboard.
- A final handoff summarizing what changed, which checks actually ran and passed, and what remains. Do not claim checks you could not run.
- Stop after Phase 1 and ask for review before starting Phase 2.