# Herdr style comparison — Codex 0.180.0 and Claude Code 2.1.358

Two panes on the right: Codex above Claude. Both received the same read-only tasks: post a progress sentence, search README.md for Codex and Claude, read the Pi requirements in package.json, run a staggered `printf` command, and report a short summary. The first run printed three lines separated by three-second pauses. The second printed `preview-01` through `preview-05`, slept for 12 seconds, then printed `preview-06` and `preview-07`.

Codex ran against its live model. Claude Code rejected the live attempt because its login had expired. For Claude UI parity only, a loopback Anthropic Messages SSE fixture streamed a progress sentence, `Grep` and `Read` inputs, a `Bash` input, and final text. The actual Claude CLI executed those tools. This capture verifies CLI rendering and local execution, not what an authenticated Claude model would independently choose to call.

## Codex 0.180.0

In the default TUI, the progress sentence stayed visible while the tool block grew in place:

```text
    ⌕ 2 tool calls · Searched for Codex|Claude in README.md
    ▸ 3 tool calls · Running printf "preview-01\n…
```

These are successive frames, not two rows. Collapsed mode showed the working status and background-terminal count, not the command's stdout. When the turn ended, the TUI replaced this block with a disclosure labeled `▸ Worked for 22s • 1:30 PM` and showed the answer. In a separate run using `--no-alt-screen`, Codex showed `• Explored`, then `• Running` with recent output and `• Ran` with the completed output. These are distinct views of the same CLI; do not infer the default collapsed layout from its inline-terminal mode.

The pinned [`turn_details.rs`](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/transcript_view/turn_details.rs) and [`exec_cell/render.rs`](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/exec_cell/render.rs) define the default full-screen layout. The newest invocation supplies the summary label, even if an older parallel call is still running. A search label gets `⌕`; other labels get `▸`. A single invocation has no count prefix. Once every call in a multi-call block succeeds, the label switches to `Explored files`, `Ran N commands`, or a combination of both. A compound shell call is labeled as one command; a multiline label shows its first line and `…`. The header stays visible with `▾` after expansion.

Pi collapses a completed turn to `Worked for …` when its saved prompt and final-message timestamps give an elapsed time. Otherwise it uses an `N tool calls` header without inventing a timestamp. For a timed turn, the opening progress message stays above `Worked for …`. Opening the turn reveals later progress messages in their original positions, each delimiting a new tool block as in Codex's `TurnDetails::index_turn`. Multi-call blocks start collapsed and open to tool labels; a standalone call opens straight to its output. Untimed replay retains its fallback count and keeps progress messages visible. As in Codex’s [`disclosure.rs`](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/transcript_view/disclosure.rs), the last clicked control is bold blue, and clicking elsewhere in the transcript clears that focus. Pi makes one exception: `Worked for …` returns to its normal color when folded. Pi’s global tool-expansion key still opens everything. User prompts, final answers and standalone notices remain visible. While a turn runs, Pi follows Codex’s [owned transcript](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/app/owned_transcript.rs): the live activity line is dim and stable, and stdout does not grow the transcript until its command is opened. A multi-call block opens to member labels first. Edit, write, and other custom-tool rows remain independent. Pi still owns assistant Markdown streaming and its native working indicator; Codex style adds the [dim `•` and hanging text gutter](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/history_cell/messages.rs) to assistant prose. Adjacent codemode calls join the live activity summary without repeating their output previews. Thinking between calls is indented to the activity gutter; the group immediately after a visible assistant step doesn't add a second separator. Pi does not add Codex background-terminal controls.

## Claude Code 2.1.358

The progress sentence and final answer were visible as assistant text. Exploration progressed from `Searching for 1 pattern…` to `Searching for 1 pattern, reading 1 file…`; its `⎿` detail followed the pattern and then the file name as the tool inputs arrived. It settled to a muted, dotless `Searched for 1 pattern, read 1 file (ctrl+o to expand)`. In the detailed transcript Ctrl+O revealed individual search and read rows, including the Read range and result count.

Bash initially showed `⎿ Running…`. During the long run the collapsed view showed all five emitted rows and an elapsed line such as `(8s)`, followed by a background-action hint. Completion previewed the first three of the seven rows, then `… +4 lines (ctrl+o to expand)`. Pi previews up to five wrapped live rows and follows the tail for longer output. It shows elapsed time with streamed output, uses the host's configured expansion key, and doesn't advertise Claude's background shortcut.

Neither style changes the model's tool loadout, arguments, results or prose streaming.
