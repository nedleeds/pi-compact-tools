import assert from "node:assert/strict";
import test from "node:test";
import { AssistantMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Text, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { generateDiffString, generateUnifiedPatch } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/edit-diff.js";
import { theme } from "../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { colorizeRgb } from "../extensions/compact-tools-color.ts";
import {
	advance, announce, INDICATOR_INTERVAL_MS, loadExtension, makeRow, restoreClocks, shutdown, text, timerClock, type Harness,
} from "./indicator-harness.ts";

// The activity block follows tests/fixtures/herdr-style-comparison.md; detailed
// rows follow the earlier compact renderer reference. At 121 columns,
// each Pi line is Codex's line after one column of margin, with Pi's own key in the
// hint. Keep them independent of the generated golden recorder.
const CODEX_WIDTH = 120;
const PI_WIDTH = CODEX_WIDTH + 1;
const asPi = (lines: string[]) => lines.map((line) => ` ${line}`.replace("ctrl+t", "ctrl+o").trimEnd());
/** What a row draws, as text: Pi's spacer above it dropped, tinted rows' padding trimmed. */
const drawn = (lines: readonly string[]) => {
	const plain = lines.map((line) => stripTerminalSequences(line).trimEnd());
	while (plain[0] === "") plain.shift();
	return plain;
};
const WIDTHS = [8, 12, 20, 33, 44, 80, 120];

let sequence = 0;

/** A call run to its end as Pi runs it, `elapsed` ms after it started. */
function finished(harness: Harness, name: string, args: object, result: object, isError = false, elapsed = 0) {
	const id = `codex-${name}-${++sequence}`;
	announce(harness, id, name);
	const row = makeRow(name, id, args, harness.definitions.get(name));
	row.setArgsComplete();
	harness.handlers.get("tool_execution_start")!({ toolCallId: id, toolName: name, args });
	row.markExecutionStarted();
	advance(elapsed);
	harness.handlers.get("tool_execution_end")!({ toolCallId: id, isError });
	row.updateResult({ ...result, isError } as never, false);
	return row;
}

const bash = (harness: Harness, command: string, output: string, isError = false, elapsed = 0) =>
	finished(harness, "bash", { command }, text(output), isError, elapsed);

/** At every width a pane might have, no row runs past its edge. */
function fits(row: { render(width: number): readonly string[] }, label: string): void {
	for (const width of WIDTHS) {
		for (const line of row.render(width)) assert.ok(visibleWidth(line) <= width, `${label} at ${width}: ${JSON.stringify(stripTerminalSequences(line))}`);
	}
}

const SEQ = Array.from({ length: 12 }, (_, index) => String(index + 1)).join("\n");
const LONG = "aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff gggggggggg hhhhhhhhhh iiiiiiiiii jjjjjjjjjj kkkkkkkkkk llllllllll mmmmmmmmmm nnnnnnnnnn";

test("Codex 0.165.0 commands, collapsed, match the pinned compact reference", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const seq = bash(harness, "seq 1 12", SEQ);
		assert.deepEqual(drawn(seq.render(PI_WIDTH)), asPi([
			"• Ran seq 1 12", "  └ 10", "    11", "    12", "    + 9 lines (ctrl+t to expand)",
		]));
		assert.deepEqual(drawn(bash(harness, "true", "(no output)").render(PI_WIDTH)), asPi(["• Ran true", "  └ (no output)"]));
		const failed = bash(harness, "sh -c 'echo fixture failure >&2; exit 2'", "fixture failure\n\n\nCommand exited with code 2", true);
		assert.deepEqual(drawn(failed.render(PI_WIDTH)), asPi([
			"• Exited (status 2) sh -c 'echo fixture failure >&2; exit 2'", "  └ fixture failure",
		]));
		// A header and an output line too wide for the row are cut with "…", and the cut line counts as hidden.
		const wide = bash(harness, `echo ${LONG}`, LONG);
		assert.deepEqual(drawn(wide.render(PI_WIDTH)), asPi([
			"• Ran echo aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff gggggggggg hhhhhhhhhh iiiiiiiiii jjjjjjjjj…",
			"  └ aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff gggggggggg hhhhhhhhhh iiiiiiiiii jjjjjjjjjj kkkkk…",
			"    + 1 line (ctrl+t to expand)",
		]));
		for (const [row, label] of [[seq, "seq"], [failed, "failed"], [wide, "wide"]] as const) fits(row, label);
	} finally { shutdown(harness); }
});

test("Codex 0.165.0 commands, opened, read as its transcript", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const wide = bash(harness, `echo ${LONG}`, LONG);
		wide.setExpanded(true);
		assert.deepEqual(drawn(wide.render(PI_WIDTH)), asPi([
			"$ echo aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff gggggggggg hhhhhhhhhh iiiiiiiiii jjjjjjjjjj",
			"    kkkkkkkkkk llllllllll mmmmmmmmmm nnnnnnnnnn",
			"aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff gggggggggg hhhhhhhhhh iiiiiiiiii jjjjjjjjjj kkkkkkkkkk",
			"llllllllll mmmmmmmmmm nnnnnnnnnn",
			"✓ • 0ms",
			"    − Show less",
		]));
		const seq = bash(harness, "seq 1 12", SEQ);
		seq.setExpanded(true);
		assert.deepEqual(drawn(seq.render(PI_WIDTH)), asPi(["$ seq 1 12", ...SEQ.split("\n"), "✓ • 0ms", "    − Show less"]));
		const failed = bash(harness, "sh -c 'seq 1 5; exit 2'", "1\n2\n3\n4\n5\n\nCommand exited with code 2", true, 12);
		failed.setExpanded(true);
		assert.deepEqual(drawn(failed.render(PI_WIDTH)), asPi(["$ sh -c 'seq 1 5; exit 2'", "1", "2", "3", "4", "5", "✗ (2) • 12ms", "    − Show less"]));
		const timed = bash(harness, "make", SEQ, false, 75_000);
		timed.setExpanded(true);
		assert.ok(drawn(timed.render(PI_WIDTH)).includes(" ✓ • 1m 15s"), "Codex's minutes");
		// In the live reference, Enter on `• Ran true` or a short failure changes nothing: Codex opens only a call
		// whose preview leaves something out. Pi's Ctrl+O opens every row, so these keep their preview.
		const quiet = [
			[bash(harness, "true", "(no output)"), ["• Ran true", "  └ (no output)"]],
			[bash(harness, "sh -c 'echo fixture failure >&2; exit 2'", "fixture failure\n\nCommand exited with code 2", true),
				["• Exited (status 2) sh -c 'echo fixture failure >&2; exit 2'", "  └ fixture failure"]],
			[bash(harness, "cat README.md", "# Lab\n\nA tiny fixture project.\n"), ["• Ran cat README.md", "  └ # Lab", "", "    A tiny fixture project."]],
		] as const;
		for (const [row, lines] of quiet) {
			row.setExpanded(true);
			assert.deepEqual(drawn(row.render(PI_WIDTH)), asPi([...lines]), lines[0]);
		}
		// What a narrow pane cuts is left out, so there it opens.
		assert.equal(drawn(quiet[1][0].render(30))[0], " $ sh -c 'echo fixture failure");
		for (const [row, label] of [[wide, "wide"], [seq, "seq"], [failed, "failed"], [quiet[2][0], "readme"]] as const) fits(row, label);
		// A click on the result closes it again, as on any of Pi's rows.
		wide.setExpanded(false);
		assert.equal(drawn(wide.render(PI_WIDTH))[0], " • Ran echo aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff gggggggggg hhhhhhhhhh iiiiiiiiii jjjjjjjjj…");
	} finally { shutdown(harness); }
});

test("Codex 0.180.0 summarizes successful exploration and retains failed exits", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		harness.chat.children = [
			bash(harness, "sed -n 1,200p README.md", "# Lab"),
			bash(harness, "cat docs/notes.md", "Notes line 1"),
			finished(harness, "read", { path: "src/util.ts" }, text("x")),
			bash(harness, "rg -n 'export' src", "src/app.ts:1:export"),
			finished(harness, "ls", { path: "docs" }, text("notes.md")),
		];
		assert.deepEqual(drawn(harness.chat.render(PI_WIDTH)), asPi([
			"▸ Explored files · 0ms",
		]));
		for (const width of WIDTHS) {
			for (const line of harness.chat.render(width)) assert.ok(visibleWidth(line) <= width, `group at ${width}`);
		}
		// Numeric exits keep a neutral count in the folded row, including search exit 1.
		harness.chat.children = [
			bash(harness, "rg missing src", "\n\nCommand exited with code 1", true),
			bash(harness, "cat gone.txt", "cat: gone.txt: No such file\n\nCommand exited with code 2", true),
			bash(harness, "cat nope.txt", "cat: nope.txt: No such file\n\nCommand exited with code 1", true),
		];
		const failed = harness.chat.render(PI_WIDTH);
		assert.deepEqual(drawn(failed), asPi([
			"▸ 3 tool calls · 3 nonzero exits · Read nope.txt (exit 1) · 0ms",
		]));
	} finally { shutdown(harness); }
});

test("Codex retains the open disclosure above each call's transcript", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const rows = [
			bash(harness, "cat README.md", "# Lab\n\nA tiny fixture project.\n"),
			bash(harness, "cat docs/notes.md", "Notes line 1\nNotes line 2\n"),
			bash(harness, "cat src/util.ts", "export const clamp = 1;\n// TODO: add lerp\n"),
		];
		harness.chat.children = rows;
		const click = (label: string) => {
			const lines = harness.chat.render(PI_WIDTH);
			const y = lines.findIndex((line) => stripTerminalSequences(line).includes(label));
			assert.ok(y >= 0, label);
			const handled = (harness.chat as unknown as { handleMouse(event: object): { handled?: boolean } | undefined })
				.handleMouse({ type: "click", button: "left", x: 6, y, width: PI_WIDTH, height: lines.length });
			assert.equal(handled?.handled, true, label);
		};
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).join("\n");
		click("▸ Explored files");
		assert.deepEqual(draw().split("\n"), asPi([
			"▾ Explored files · 0ms", "  ✓ Read README.md · 0ms", "  ✓ Read notes.md · 0ms", "  ✓ Read util.ts · 0ms",
		]));
		const first = harness.chat.render(PI_WIDTH).find(line => line.includes("README.md"));
		assert.doesNotMatch(first ?? "", /[▸▾]/u, "grouped calls do not display separate toggles");
		click("✓ Read README.md");
		assert.match(draw(), /\n   ✓ Read README.md[\s\S]*A tiny fixture project\./u);
		assert.doesNotMatch(draw(), /Notes line 1|TODO: add lerp|Show less/u);
		click("▾ Explored files");
		assert.deepEqual(drawn(harness.chat.render(PI_WIDTH)), asPi(["▸ Explored files · 0ms"]));
		assert.ok(rows.every((row) => !(row as unknown as { expanded: boolean }).expanded), "local disclosures do not change global tool expansion");
		for (const row of rows) row.setExpanded(true);
		assert.match(draw(), /A tiny fixture project\.[\s\S]*Notes line 1[\s\S]*TODO: add lerp/u, "Ctrl+O opens every output");
		click("✓ Read README.md");
		assert.doesNotMatch(draw(), /A tiny fixture project\./u, "a click folds one call while Ctrl+O is on");
		assert.match(draw(), /Notes line 1[\s\S]*TODO: add lerp/u, "sibling calls stay open");
		assert.ok(rows.every(row => (row as unknown as { expanded: boolean }).expanded), "local toggles do not mutate Pi's Ctrl+O state");
		click("✓ Read README.md");
		assert.match(draw(), /A tiny fixture project\./u, "clicking again reopens the call");
		click("✓ Read README.md");
		for (const row of rows) row.setExpanded(false);
		assert.doesNotMatch(draw(), /Notes line 1/u, "a later Ctrl+O closes all calls");
		for (const row of rows) row.setExpanded(true);
		assert.match(draw(), /A tiny fixture project\./u, "a new Ctrl+O clears the local override");
	} finally { shutdown(harness); }
});

test("executable commands are not described as exploration and their originals remain available", async () => {
	for (const style of ["codex", "claude"] as const) {
		const harness = await loadExtension({ style }, { tui: true, idle: true });
		try {
			harness.chat.children = [
				bash(harness, "cat README.md", "# Lab"),
				bash(harness, "cat README.md | xargs rm -f", "(no output)"),
				bash(harness, "find . -name '*.log' -delete", "(no output)"),
				bash(harness, "rg ';' src", "src/a.ts:1: ;"),
			];
			if (style === "codex") {
				assert.deepEqual(drawn(harness.chat.render(PI_WIDTH)), asPi(["▸ Explored files · ran 2 commands · 0ms"]));
				for (const row of harness.chat.children as ReturnType<typeof makeRow>[]) row.setExpanded(true);
			}
			const lines = drawn(harness.chat.render(PI_WIDTH)).join("\n");
			for (const command of ["cat README.md | xargs rm -f", "find . -name '*.log' -delete"]) {
				assert.ok(lines.includes(style === "codex" ? `$ ${command}` : `Bash(${command})`), `${style}: ${command} is shown\n${lines}`);
			}
		} finally { shutdown(harness); }
	}
});

test("Codex shows the current search with a stable activity marker while it runs", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const id = `codex-running-${++sequence}`;
		announce(harness, id, "bash");
		const row = makeRow("bash", id, { command: "rg -n TODO src" }, harness.definitions.get("bash"));
		row.setArgsComplete();
		harness.handlers.get("tool_execution_start")!({ toolCallId: id, toolName: "bash", args: {} });
		row.markExecutionStarted();
		harness.chat.children = [row];
		const frames = new Set<string>();
		for (let frame = 0; frame < 8; frame++) {
			const lines = harness.chat.render(PI_WIDTH);
			assert.deepEqual(drawn(lines), asPi(["▸ Searching for TODO in src"]));
			frames.add(lines.find((line) => line.includes("Searching for"))!);
			timerClock.tick(INDICATOR_INTERVAL_MS);
		}
		assert.equal(frames.size, 1, "the transcript marker stays dim instead of pulsing");
		harness.handlers.get("tool_execution_end")!({ toolCallId: id, isError: false });
		row.updateResult({ ...text("src/a.ts:1: TODO"), isError: false } as never, false);
		assert.deepEqual(drawn(harness.chat.render(PI_WIDTH)), asPi(["▸ ✓ Searched for TODO in src · 0ms"]));
	} finally { shutdown(harness); }
});

test("Codex 0.165.0 commands read 'Running' with the tail of their live output, then 'Ran'", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const id = `codex-live-${++sequence}`;
		const command = "for i in 1 2 3 4 5 6; do echo tick $i; sleep 1; done";
		announce(harness, id, "bash");
		const row = makeRow("bash", id, { command }, harness.definitions.get("bash"));
		row.setArgsComplete();
		harness.handlers.get("tool_execution_start")!({ toolCallId: id, toolName: "bash", args: {} });
		row.markExecutionStarted();
		assert.deepEqual(drawn(row.render(PI_WIDTH)), [` • Running ${command}`]);
		row.updateResult({ ...text("tick 1\ntick 2"), isError: false } as never, true);
		assert.deepEqual(drawn(row.render(PI_WIDTH)), asPi([`• Running ${command}`, "  └ tick 1", "    tick 2"]));
		row.updateResult({ ...text("tick 1\ntick 2\ntick 3\ntick 4"), isError: false } as never, true);
		assert.deepEqual(drawn(row.render(PI_WIDTH)), asPi([`• Running ${command}`, "  └ tick 2", "    tick 3", "    tick 4", "    + 1 line (ctrl+t to expand)"]));
		harness.handlers.get("tool_execution_end")!({ toolCallId: id, isError: false });
		row.updateResult({ ...text("tick 1\ntick 2\ntick 3\ntick 4\ntick 5\ntick 6"), isError: false } as never, false);
		assert.deepEqual(drawn(row.render(PI_WIDTH)), asPi([`• Ran ${command}`, "  └ tick 4", "    tick 5", "    tick 6", "    + 3 lines (ctrl+t to expand)"]));
	} finally { shutdown(harness); }
});

test("Codex's full-screen live tail streams output only while the command is open", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const id = "stream-single";
		const command = "printf first; sleep 4; printf second";
		announce(harness, id, "bash");
		const row = makeRow("bash", id, { command }, harness.definitions.get("bash"));
		row.markExecutionStarted();
		const prompt = new UserMessageComponent("Check the streamed output.");
		const reply = new AssistantMessageComponent({ content: [{ type: "toolCall", id }], stopReason: "toolUse" } as never);
		harness.chat.children = [prompt, reply, row];
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).slice(1).join("\n").replace(/^\n+/u, "");
		const click = (label: string) => {
			const lines = harness.chat.render(PI_WIDTH);
			const y = lines.findIndex((line) => stripTerminalSequences(line).includes(label));
			assert.ok(y >= 0, label);
			const chat = harness.chat as unknown as { handleMouse(event: object): { handled?: boolean } | undefined };
			assert.equal(chat.handleMouse({ type: "click", button: "left", x: 1, y, width: PI_WIDTH, height: lines.length })?.handled, true);
		};
		const update = (output: string, partial: boolean) => row.updateResult({ ...text(output), isError: false } as never, partial);
		assert.equal(draw(), ` ▸ Running ${command}`);
		update("first chunk", true);
		assert.equal(draw(), ` ▸ Running ${command}`, "stdout does not move the collapsed transcript");
		click("▸ Running");
		assert.match(draw(), /▾ Running[^\n]*\n[\s\S]*first chunk/u);
		update("first chunk\nsecond chunk", true);
		assert.match(draw(), /\n {3}first chunk\n {3}second chunk/u);
		click("▾ Running");
		assert.equal(draw(), ` ▸ Running ${command}`);
		update("first chunk\nsecond chunk", false);
		assert.equal(draw(), ` ▸ ✓ Ran ${command} · 0ms`);
		click("▸ ✓ Ran");
		harness.chat.children.push(bash(harness, "printf later", "later output"));
		assert.match(draw(), /▾ Ran 2 commands[\s\S]*\n   ✓ Ran printf first[\s\S]*second chunk[\s\S]*  ✓ Ran printf later/u);
		assert.doesNotMatch(draw(), /later output/u, "a new member doesn't open just because the first command was open");
	} finally { shutdown(harness); }
});

test("Codex keeps streamed prose separate and updates a mixed tool block in place", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const prose = (text: string) => new AssistantMessageComponent({ content: [{ type: "text", text }], stopReason: "stop" } as never);
		const search = bash(harness, "rg 'Codex|Claude' README.md", "match");
		const read = finished(harness, "read", { path: "package.json" }, text("package content"));
		harness.chat.children = [prose("Checking both files."), read, search];
		const render = () => drawn(harness.chat.render(PI_WIDTH)).join("\n");
		assert.match(render(), / • Checking both files\.\n ▸ Explored files/u);
		const id = "mixed-live";
		const command = "printf preview; sleep 12";
		announce(harness, id, "bash");
		const shell = makeRow("bash", id, { command }, harness.definitions.get("bash"));
		shell.setArgsComplete();
		harness.handlers.get("tool_execution_start")!({ toolCallId: id, toolName: "bash", args: { command } });
		shell.markExecutionStarted();
		harness.chat.children.push(shell);
		shell.updateResult({ ...text("streamed stdout"), isError: false } as never, true);
		assert.match(render(), /▸ 3 tool calls · Running printf preview; sleep 12/u);
		assert.doesNotMatch(render(), /streamed stdout|2 tool calls/u);
		for (const row of [read, search, shell]) row.setExpanded(true);
		assert.match(render(), /streamed stdout/u);
		for (const row of [read, search, shell]) row.setExpanded(false);
		harness.handlers.get("tool_execution_end")!({ toolCallId: id, isError: false });
		shell.updateResult({ ...text("complete stdout"), isError: false } as never, false);
		harness.chat.children.push(prose("Shell completed."), finished(harness, "read", { path: "later.md" }, text("later")));
		assert.match(render(), /▸ Explored files · ran 1 command[\s\S]*Shell completed\.[\s\S]*▸ ✓ Read later.md/u);
	} finally { shutdown(harness); }
});

test("Codex keeps prose bullets and live tool controls in the same column", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		for (const outputPad of [0, 1]) {
			for (const block of [
				{ type: "thinking", thinking: "**Verifying source branch**" },
				{ type: "text", text: "Verifying source branch" },
			]) {
				const id = `lead-in-${outputPad}-${block.type}`;
				announce(harness, id, "bash");
				const row = makeRow("bash", id, { command: "git branch --show-current" }, harness.definitions.get("bash"));
				(row as unknown as { outputPad: number }).outputPad = outputPad;
				row.markExecutionStarted();
				const leadIn = new AssistantMessageComponent(undefined, false, undefined, undefined, outputPad);
				leadIn.updateContent({ content: [block], stopReason: "toolUse" } as never, true);
				harness.chat.children = [new UserMessageComponent("Check the source branch."), leadIn, row];
				const column = (label: string) => drawn(harness.chat.render(PI_WIDTH))
					.find((line) => line.includes(label))?.indexOf(label);
				assert.equal(column(block.type === "text" ? "• " : "Verifying source branch"), outputPad);
				assert.equal(column("▸ Running"), outputPad);
				row.updateResult({ ...text("main"), isError: false } as never, false);
				assert.equal(column("▸ ✓ Ran"), outputPad);
			}
		}
	} finally { shutdown(harness); }
});

test("Codex puts a dim bullet on assistant prose, with a hanging indent while it streams", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const reply = new AssistantMessageComponent(undefined, false, undefined, undefined, 0);
		harness.chat.children = [reply];
		const update = (body: string) => reply.updateContent({ content: [
			{ type: "thinking", thinking: "Thinking first" }, { type: "text", text: body },
		], stopReason: "stop" } as never, true);
		update("First statement.");
		assert.deepEqual(drawn(harness.chat.render(24)), ["Thinking first", "", "• First statement."]);
		update("First statement continues to another line.");
		const wrapped = harness.chat.render(24);
		assert.ok(wrapped.some((line) => line.includes(theme.fg("dim", "• "))));
		assert.deepEqual(drawn(wrapped), ["Thinking first", "", "• First statement", "  continues to another", "  line."]);
		for (const line of wrapped) assert.ok(visibleWidth(line) <= 24);
	} finally { shutdown(harness); }
});

test("Codex rolls adjacent codemode calls into one live tool summary", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const first = finished(harness, "codemode", { code: "first()" }, text("first output"));
		const second = finished(harness, "codemode", { code: "second()" }, text("second output"));
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).join("\n");
		harness.chat.children = [first];
		assert.match(draw(), /▸ ✓ codemode/u);
		assert.doesNotMatch(draw(), /Called codemode|first output/u);
		const between = new AssistantMessageComponent({ content: [{ type: "thinking", thinking: "Checking another file" }], stopReason: "toolUse" } as never);
		harness.chat.children.push(between, second);
		assert.match(draw(), /▸ 2 tool calls/u);
		assert.doesNotMatch(draw(), /Called codemode|first output|second output/u);
		first.setExpanded(true);
		second.setExpanded(true);
		assert.match(draw(), /▾ 2 tool calls · 0ms\n   ✓ codemode[\s\S]*first output[\s\S]*\n Checking another file\n ▾ ✓ codemode[\s\S]*second output/u);
		const renderCaption = between.render.bind(between);
		between.render = width => renderCaption(width - 4).map(line => line.trim() ? `    ${line}` : line);
		assert.match(draw(), /\n     Checking another file\n     ✓ codemode[\s\S]*second output/u, "an indented caption and its tool share a column without a toggle glyph");
		const lines = harness.chat.render(PI_WIDTH);
		const y = lines.findIndex(line => stripTerminalSequences(line).startsWith("     ✓ codemode"));
		assert.ok(y >= 0);
		const handled = (harness.chat as unknown as { handleMouse(event: object): { handled?: boolean } | undefined })
			.handleMouse({ type: "click", button: "left", x: 6, y, width: PI_WIDTH, height: lines.length });
		assert.equal(handled?.handled, true);
		assert.doesNotMatch(draw(), /second output/u, "the indented tool still toggles during global expansion");
		assert.match(draw(), /first output/u);
	} finally { shutdown(harness); }
});

test("Codex keeps standalone intermediate thinking and activity at the left margin", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const thinking = new AssistantMessageComponent({ content: [{ type: "thinking", thinking: "Inspecting colorizeRgb import" }], stopReason: "toolUse" } as never);
		const edit = finished(harness, "edit", { path: "test.ts", edits: [] }, text("Edited"));
		const read = finished(harness, "read", { path: "codex-ui.test.ts" }, text("read output"));
		const answer = new AssistantMessageComponent({ content: [{ type: "text", text: "Final answer." }], stopReason: "stop" } as never);
		harness.chat.children = [new UserMessageComponent("Check details."), edit, thinking, read, answer];
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).join("\n");
		assert.match(draw(), /\n Inspecting colorizeRgb import\n ▸ ✓ Read codex-ui.test.ts[\s\S]*\n • Final answer\./u);
		thinking.setHiddenThinkingLabel("");
		const lines = harness.chat.render(PI_WIDTH);
		const y = lines.findIndex((line) => line.includes("Inspecting colorizeRgb import"));
		const chat = harness.chat as unknown as { handleMouse(event: object): { handled?: boolean } | undefined };
		assert.equal(chat.handleMouse({ type: "click", button: "left", x: 1, y, screenX: 1, screenY: y,
			width: PI_WIDTH, height: lines.length, shift: false, alt: false, ctrl: false })?.handled, true);
		assert.doesNotMatch(draw(), /Inspecting colorizeRgb import/u);
		assert.match(draw(), /\n\n ▸ ✓ Read codex-ui.test.ts/u, "a hidden thought leaves a top-level disclosure with its spacer");
	} finally { shutdown(harness); }
});

test("Codex picks the newest invocation even when an older parallel tool is still running", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const id = "parallel-older";
		announce(harness, id, "bash");
		const older = makeRow("bash", id, { command: "sleep 5" }, harness.definitions.get("bash"));
		older.setArgsComplete();
		older.markExecutionStarted();
		advance(100);
		const latest = finished(harness, "bash", { command: "printf first\nprintf second" }, text("firstsecond"), false, 230);
		advance(200);
		harness.chat.children = [older, latest];
		const draw = () => drawn(harness.chat.render(PI_WIDTH));
		assert.deepEqual(draw(), asPi(["▸ 2 tool calls · Ran printf first …"]));
		older.updateResult({ ...text("(no output)"), isError: false } as never, false);
		assert.deepEqual(draw(), asPi(["▸ Ran 2 commands · 530ms"]), "parallel calls use elapsed wall time, not the sum");
		harness.chat.children = [latest];
		assert.match(draw().join("\n"), / · 230ms$/u, "a single call uses its own duration");
		assert.match(drawn(harness.chat.render(20)).join("\n"), /… · 230ms$/u, "a clipped summary retains its duration when it fits");
	} finally { shutdown(harness); }
});

test("Codex bounds shell summaries even in a wide terminal", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const row = finished(harness, "bash", { command: `git log --format=${"x".repeat(90)}` }, text("log"), false, 230);
		harness.chat.children = [row];
		const lines = harness.chat.render(PI_WIDTH);
		const summary = drawn(lines).join("\n");
		assert.match(summary, /^ ▸ ✓ Ran git log --format=x+ … · 230ms$/u);
		const label = summary.slice(" ▸ ✓ ".length, -" · 230ms".length);
		assert.ok(lines.join("\n").includes(theme.fg("dim", label)), "the preview and its ellipsis share one foreground color");
		assert.ok(harness.chat.render(26).join("\n").includes(theme.fg("dim", " …")), "width clipping also paints the ellipsis like the summary");
		assert.ok(visibleWidth(summary) < 80, "long commands do not fill the terminal width");
	} finally { shutdown(harness); }
});

test("Codex reads saved Pi result timings without live execution events", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const saved = (id: string, timestamp: number, durationMs?: number) => {
			const row = makeRow("bash", id, { command: `printf ${id}` }, harness.definitions.get("bash"));
			row.updateResult({ ...text(id), isError: false, timestamp, durationMs } as never, false);
			return row;
		};
		const first = saved("first", 1_230, 230);
		const second = saved("second", 1_530, 430);
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).join("\n");
		harness.chat.children = [first];
		assert.match(draw(), / · 230ms$/u);
		harness.chat.children = [first, second];
		assert.match(draw(), / · 530ms$/u);
		harness.chat.children = [first, saved("older-format", 1_700)];
		assert.doesNotMatch(draw(), /ms$/u, "a timestamp alone does not give the call's execution time");
	} finally { shutdown(harness); }
});

for (const restored of [false, true]) test(`Codex keeps notices between independent tool groups (restored=${restored})`, async () => {
	const ids = ["before-one", "before-two", "after-one", "after-two"];
	const branch = [{ type: "message", message: { role: "assistant", stopReason: "toolUse",
		content: ids.map((id) => ({ type: "toolCall", id, name: "bash", arguments: {} })) } }];
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true, ...(restored ? { branch } : {}) });
	try {
		const rows = ids.map((id) => {
			const row = makeRow("bash", id, { command: `printf ${id}` }, harness.definitions.get("bash"));
			row.updateResult({ ...text(id), isError: false } as never, false);
			return row;
		});
		harness.chat.children = [...rows.slice(0, 2), new Text("Cache miss: 83k tokens re-billed", 1, 0), ...rows.slice(2)];
		const summary = restored ? "2 tool calls" : "Ran 2 commands";
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).filter(Boolean);
		assert.deepEqual(draw(), [` ▸ ${summary}`, " Cache miss: 83k tokens re-billed", ` ▸ ${summary}`]);
		rows[2]!.setExpanded(true);
		assert.doesNotMatch(draw().join("\n"), /printf before-/u);
		assert.match(draw().join("\n"), /printf after-one[\s\S]*printf after-two/u);
	} finally { shutdown(harness); }
});

for (const reason of ["startup", "reload"]) test(`Codex preserves prose while folding saved calls on ${reason}`, async () => {
	const withCalls = (text: string, ...ids: string[]) => ({
		role: "assistant", stopReason: ids.length ? "toolUse" : "stop",
		content: [{ type: "text", text }, ...ids.map((id) => ({ type: "toolCall", id, name: "bash", arguments: {} }))],
	});
	const first = withCalls("First intermediate update.", "old-shell", "old-write");
	const second = withCalls("Second intermediate update.", "old-read");
	const next = withCalls("Another intermediate update.", "old-other");
	const branch = [first, second, next].map((message) => ({ type: "message", message }));
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false, reason, branch });
	try {
		const message = (value: ReturnType<typeof withCalls>) => new AssistantMessageComponent(value as never);
		const saved = (id: string, name: string, args: object, output: string) => {
			const row = makeRow(name, id, args, harness.definitions.get(name));
			row.updateResult({ ...text(output), isError: false } as never, false);
			return row;
		};
		const shell = saved("old-shell", "bash", { command: "printf saved" }, "saved shell stdout");
		const write = saved("old-write", "write", { path: "note.txt", content: "saved write content" }, "Wrote note.txt");
		const read = saved("old-read", "read", { path: "old.md" }, "saved read content");
		const other = saved("old-other", "bash", { command: "printf other" }, "other saved stdout");
		announce(harness, "new-shell", "bash");
		const live = makeRow("bash", "new-shell", { command: "printf fresh" }, harness.definitions.get("bash"));
		live.markExecutionStarted();
		live.updateResult({ ...text("fresh live stdout"), isError: false } as never, true);
		harness.chat.children = [
			new UserMessageComponent("Earlier prompt"), message(first), shell, write, message(second), read,
			message(withCalls("Earlier final answer.")), new UserMessageComponent("Another prompt"), message(next), other,
			message(withCalls("Another final answer.")), new UserMessageComponent("New prompt"), live,
		];
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).join("\n");
		assert.match(draw(), /Earlier prompt[\s\S]*▸ 3 tool calls[\s\S]*Earlier final answer\.[\s\S]*Another prompt[\s\S]*▸ 1 tool call[\s\S]*Another final answer\./u);
		assert.match(draw(), /First intermediate update\.[\s\S]*Second intermediate update\.\n ▸ 3 tool calls/u);
		assert.match(draw(), /Another intermediate update\.\n ▸ 1 tool call/u);
		assert.doesNotMatch(draw(), /saved shell stdout|saved read content|saved write content|other saved stdout/u);
		assert.match(draw(), /▸ Running printf fresh/u);
		assert.doesNotMatch(draw(), /fresh live stdout/u);
		assert.match(draw(), /^ ▸ 3 tool calls$/mu, "saved top-level controls use the same margin");
		const click = (header: string) => {
			const lines = harness.chat.render(PI_WIDTH);
			const y = lines.findIndex((line) => stripTerminalSequences(line).includes(header));
			assert.ok(y >= 0);
			const chat = harness.chat as unknown as { handleMouse(event: object): { handled?: boolean } | undefined };
			assert.equal(chat.handleMouse({ type: "click", button: "left", x: 6, y, width: PI_WIDTH, height: lines.length })?.handled, true);
		};
		click("▸ 3 tool calls");
		assert.match(draw(), /First intermediate update\.[\s\S]*Second intermediate update\.\n ▾ 3 tool calls\n   ✓ Ran printf saved\n   ✓ write note.txt\n   ✓ Read old.md/u);
		assert.equal(draw().match(/First intermediate update\./gu)?.length, 1, "opening does not duplicate the saved prose");
		assert.doesNotMatch(draw(), /saved shell stdout|saved read content|saved write content|other saved stdout/u, "opening the group reveals only labels");
		click("✓ Ran printf saved");
		assert.match(draw(), /\n   ✓ Ran printf saved[\s\S]*saved shell stdout/u);
		assert.doesNotMatch(draw(), /saved read content|saved write content|other saved stdout/u);
		click("✓ Ran printf saved");
		assert.doesNotMatch(draw(), /saved shell stdout/u);
		click("▾ 3 tool calls");
		assert.match(draw(), /First intermediate update\.[\s\S]*Second intermediate update\.\n ▸ 3 tool calls/u);
		assert.doesNotMatch(draw(), /saved shell stdout/u);
	} finally { shutdown(harness); }
});

for (const reason of ["live", "startup", "reload"]) test(`Codex keeps progress visible above Worked for on ${reason}`, async () => {
	const command = "printf saved";
	const assistant = (content: unknown[], stopReason: string) => ({ role: "assistant", content, stopReason });
	const progress = assistant([{ type: "text", text: "Checking." }, { type: "toolCall", id: "timed-work", name: "bash", arguments: { command } }], "toolUse");
	const final = assistant([{ type: "text", text: "Done." }], "stop");
	const entry = (timestamp: string, message: object) => ({ type: "message", timestamp, message });
	const branch = [entry("2026-01-01T12:00:00Z", { role: "user" }), entry("2026-01-01T12:00:04Z", progress), entry("2026-01-01T12:00:15Z", final)];
	const harness = await loadExtension({ style: "codex" }, reason === "live"
		? { tui: true, idle: false }
		: { tui: true, idle: true, reason, branch });
	try {
		const row = makeRow("bash", "timed-work", { command }, harness.definitions.get("bash"));
		row.updateResult({ ...text("timed stdout"), isError: false } as never, false);
		harness.chat.children = [new UserMessageComponent("Run it."), new AssistantMessageComponent(progress as never), row];
		const lines = () => drawn(harness.chat.render(PI_WIDTH));
		const draw = () => lines().join("\n");
		const click = (label: string, handled = true) => {
			const y = harness.chat.render(PI_WIDTH).findIndex((line) => stripTerminalSequences(line).includes(label));
			assert.ok(y >= 0, label);
			const chat = harness.chat as unknown as { handleMouse(event: object): { handled?: boolean } | undefined };
			assert.equal(chat.handleMouse({ type: "click", button: "left", x: 5, y, width: PI_WIDTH, height: lines().length + 2 })?.handled === true, handled);
		};
		if (reason === "live") {
			assert.match(draw(), / • Checking\.\n ▸ ✓ Ran printf saved/u);
			assert.doesNotMatch(draw(), /timed stdout/u, "the live transcript keeps a settled command folded");
			click("▸ ✓ Ran printf saved");
			assert.match(draw(), /timed stdout/u);
		}
		harness.chat.children.push(new AssistantMessageComponent(final as never));
		if (reason === "live") harness.handlers.get("agent_end")!({}, { sessionManager: { getBranch: () => branch } });
		const focused = (label: string) => {
			const row = harness.chat.render(PI_WIDTH).find((line) => stripTerminalSequences(line).includes(label));
			assert.ok(row, label);
			if (label.includes("Ran printf saved")) {
				assert.ok(stripTerminalSequences(row).startsWith(` ${label[0]} ✓ `), "focus preserves the first call toggle");
				assert.ok(row.includes(theme.fg("success", "✓")), "focus preserves the status glyph color");
			}
			return row.includes(theme.bold(colorizeRgb(theme, { r: 99, g: 168, b: 248 }, "")).split("\x1b[39m")[0]!);
		};
		const collapsed = /Checking\.\n +▸ Worked for 15s • .*\n[\s\S]*Done\./u;
		assert.match(draw(), collapsed);
		assert.doesNotMatch(draw(), /timed stdout|1 tool call/u);
		const beforeHeader = lines().slice(0, lines().findIndex((line) => line.includes("▸ Worked for")));
		click("▸ Worked for");
		assert.deepEqual(lines().slice(0, lines().findIndex((line) => line.includes("▾ Worked for"))), beforeHeader, "opening does not move the progress or add a gap");
		assert.equal(focused("▾ Worked for"), true);
		if (reason === "live") {
			assert.match(draw(), /▾ ✓ Ran printf saved[\s\S]*timed stdout/u, "the saved call retains its local open state, not the outer turn");
			click("▾ ✓ Ran printf saved");
		}
		assert.match(draw(), / • Checking\.\n ▾ Worked for 15s • .*\n ▸ ✓ Ran printf saved/u);
		assert.equal(draw().match(/Checking\./gu)?.length, 1, "opening does not duplicate progress");
		assert.doesNotMatch(draw(), /timed stdout|1 tool call/u);
		assert.equal(focused("▸ ✓ Ran printf saved"), reason === "live");
		click("▾ Worked for");
		assert.match(draw(), collapsed);
		assert.equal(focused("▸ Worked for"), false, "folding the completed turn restores the normal color");
		click("▸ Worked for");
		assert.equal(focused("▾ Worked for"), true);
		click("▸ ✓ Ran printf saved");
		assert.match(draw(), /▾ ✓ Ran printf saved[\s\S]*timed stdout/u);
		assert.equal(focused("▾ ✓ Ran printf saved"), true);
		assert.equal(focused("▾ Worked for"), false);
		click("Done.", false);
		assert.equal(focused("▾ ✓ Ran printf saved"), false, "clicking outside a disclosure clears focus");
		click("▾ ✓ Ran printf saved");
		assert.doesNotMatch(draw(), /timed stdout/u);
		assert.equal(focused("▸ ✓ Ran printf saved"), true, "focus stays on the collapsed tool");
		row.setExpanded(true);
		assert.match(draw(), /Checking\.\n +▾ Worked for 15s[\s\S]*timed stdout/u, "Pi's global expand opens details without moving the progress");
		click("▾ ✓ Ran printf saved");
		assert.match(draw(), /▾ Worked for 15s[^\n]*\n ▸ ✓ Ran printf saved/u, "clicking a replayed tool closes only that tool during Ctrl+O");
		assert.doesNotMatch(draw(), /timed stdout/u);
		click("▸ ✓ Ran printf saved");
		assert.match(draw(), /timed stdout/u, "the replayed tool can reopen without changing global expansion");
		row.setExpanded(false);
		assert.match(draw(), collapsed);
		assert.doesNotMatch(draw(), /timed stdout/u);
	} finally { shutdown(harness); }
});

test("Codex replays commentary between separate collapsed activity blocks", async () => {
	const step = (id: string, command: string, prose?: string) => ({ role: "assistant", stopReason: "toolUse", content: [
		...(prose ? [{ type: "text", text: prose }] : []), { type: "toolCall", id, name: "bash", arguments: { command } },
	] });
	const search = step("search", "rg test README.md", "Checking the files.");
	const node = step("node", "node check.js");
	const shell = step("shell", "printf first; sleep 4; printf second", "Checking the output order.");
	const final = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Finished." }] };
	const branch = [{ role: "user" }, search, node, shell, final].map((message, index) => ({
		type: "message", message, timestamp: new Date(index * 1000).toISOString(),
	}));
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true, reason: "reload", branch });
	try {
		const make = (message: ReturnType<typeof step>, output: string, isError = false) => {
			const call = message.content.at(-1) as { id: string; arguments: { command: string } };
			const row = makeRow("bash", call.id, call.arguments, harness.definitions.get("bash"));
			row.updateResult({ ...text(output), isError } as never, false);
			return row;
		};
		const a = make(search, "search output\nCommand exited with code 1", true);
		const b = make(node, "node output\nCommand exited with code 1", true);
		const c = make(shell, "shell output");
		harness.chat.children = [new UserMessageComponent("Run the comparison."), new AssistantMessageComponent(search as never), a,
			new AssistantMessageComponent(node as never), b, new AssistantMessageComponent(shell as never), c, new AssistantMessageComponent(final as never)];
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).join("\n");
		const click = (label: string) => {
			const lines = harness.chat.render(PI_WIDTH);
			const y = lines.findIndex((line) => stripTerminalSequences(line).includes(label));
			assert.ok(y >= 0, label);
			const chat = harness.chat as unknown as { handleMouse(event: object): { handled?: boolean } | undefined };
			assert.equal(chat.handleMouse({ type: "click", button: "left", x: 5, y, width: PI_WIDTH, height: lines.length })?.handled, true);
		};
		assert.match(draw(), /Checking the files\.\n ▸ Worked for 4s[\s\S]*Finished\./u);
		assert.doesNotMatch(draw(), /Checking the output order|tool calls|shell output/u);
		click("▸ Worked for");
		assert.match(draw(), / • Checking the files\.\n ▾ Worked for 4s.*\n ▸ 2 tool calls · Ran node check\.js \(exit 1\)\n\n • Checking the output order\.\n ▸ ✓ Ran printf first; sleep 4; printf second[\s\S]*Finished\./u);
		assert.doesNotMatch(draw(), /3 tool calls|1 tool call|Searched for test|search output|node output|shell output/u);
		click("▸ 2 tool calls");
		assert.match(draw(), /▾ 2 tool calls[^\n]*\n   ✗ Searched for test[^\n]*\n   ✗ Ran node check\.js[^\n]*\n\n • Checking the output order\./u);
		assert.doesNotMatch(draw(), /search output|node output|shell output/u);
		click("  ✗ Ran node check.js");
		assert.match(draw(), /\n   ✗ Ran node check\.js \(exit 1\)\n {3}\$ node check\.js\n {3}node output\n {3}✗ \(1\)\n/u);
		assert.doesNotMatch(draw(), /search output|shell output/u);
		for (const width of WIDTHS) for (const line of harness.chat.render(width)) {
			assert.ok(visibleWidth(line) <= width, `open call at width ${width}`);
		}
		click("▸ ✓ Ran printf first");
		assert.match(draw(), /▾ ✓ Ran printf first[\s\S]*shell output/u, "a single command opens its output directly");
		click("▾ 2 tool calls");
		assert.doesNotMatch(draw(), /node output/u);
		assert.match(draw(), /Checking the output order\.[\s\S]*shell output/u, "folding one block does not fold the other");
	} finally { shutdown(harness); }
});

test("Codex aligns the first and later thoughts inside replayed work", async () => {
	const step = (id: string, description: string) => ({ role: "assistant", stopReason: "toolUse", content: [
		{ type: "thinking", thinking: description }, { type: "toolCall", id, name: "bash", arguments: { command: `printf ${id}` } },
	] });
	const first = step("first", "First thought");
	const second = step("second", "Later thought");
	const final = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] };
	const branch = [{ role: "user" }, first, second, final].map((message, index) => ({
		type: "message", message, timestamp: new Date(index * 1000).toISOString(),
	}));
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true, reason: "reload", branch });
	try {
		const make = (id: string) => {
			const row = makeRow("bash", id, { command: `printf ${id}` }, harness.definitions.get("bash"));
			row.updateResult({ ...text(id), isError: false } as never, false);
			return row;
		};
		const a = make("first");
		const b = make("second");
		harness.chat.children = [new UserMessageComponent("Run both."), new AssistantMessageComponent(first as never), a,
			new AssistantMessageComponent(second as never), b, new AssistantMessageComponent(final as never)];
		const draw = () => drawn(harness.chat.render(PI_WIDTH)).join("\n");
		assert.doesNotMatch(draw(), /First thought|Later thought/u);
		a.setExpanded(true);
		b.setExpanded(true);
		assert.match(draw(), /\n ▾ Worked for 3s.*\n ▾ Ran 2 commands[\s\S]*\n First thought\n ▾ ✓ Ran printf first[\s\S]*\n Later thought\n ▾ ✓ Ran printf second[\s\S]*\n • Done\./u);
	} finally { shutdown(harness); }
});

const OLD_FILE = "export function greet(name: string): string {\n\treturn `Hello, ${name}!`;\n}\n";
const NEW_FILE = OLD_FILE.replace("Hello", "Hi");
const editResult = () => text("Successfully replaced 1 block(s) in src/app.ts.", {
	diff: generateDiffString(OLD_FILE, NEW_FILE).diff,
	patch: generateUnifiedPatch("src/app.ts", OLD_FILE, NEW_FILE),
});

test("Codex replay shows colored edit line counts only when a successful result has a diff", async () => {
	const ids = ["saved-edit", "failed-edit"];
	const branch = [{ type: "message", message: { role: "assistant", stopReason: "toolUse", content:
		ids.map(id => ({ type: "toolCall", id, name: "edit", arguments: {} })) } }];
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true, reason: "reload", branch });
	try {
		const rows = ids.map((id, index) => {
			const row = makeRow("edit", id, { path: `src/${id}.ts` }, harness.definitions.get("edit"));
			row.updateResult({ ...editResult(), isError: index === 1 } as never, false);
			return row;
		});
		harness.chat.children = rows;
		const closed = harness.chat.render(PI_WIDTH);
		const y = closed.findIndex(line => stripTerminalSequences(line).includes("2 tool calls"));
		assert.ok(y >= 0);
		const chat = harness.chat as unknown as { handleMouse(event: object): { handled?: boolean } | undefined };
		assert.equal(chat.handleMouse({ type: "click", button: "left", x: 6, y, width: PI_WIDTH, height: closed.length })?.handled, true);
		const lines = harness.chat.render(PI_WIDTH);
		const success = lines.find(line => line.includes("src/saved-edit.ts"))!;
		assert.match(stripTerminalSequences(success), /✓ edit \(\+1 -1\) src\/saved-edit\.ts/u);
		assert.ok(success.includes(theme.fg("toolDiffAdded", "+1")));
		assert.ok(success.includes(theme.fg("toolDiffRemoved", "-1")));
		assert.ok(success.includes(theme.fg("dim", "(")) && success.includes(theme.fg("dim", ")")), "parentheses inherit the replay label color");
		assert.match(drawn(lines).join("\n"), /✗ edit src\/failed-edit\.ts \(failed\)/u);
	} finally { shutdown(harness); }
});

test("Codex 0.165.0 patches preview their changed lines and open to the whole diff", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const edit = finished(harness, "edit", { path: "src/app.ts", edits: [{ oldText: "Hello", newText: "Hi" }] }, editResult());
		assert.deepEqual(drawn(edit.render(PI_WIDTH)), asPi([
			"• Edited src/app.ts (+1 -1)", "    2 -    return `Hello, ${name}!`;", "    2 +    return `Hi, ${name}!`;", "    + Show details",
		]));
		edit.setExpanded(true);
		assert.deepEqual(drawn(edit.render(PI_WIDTH)), asPi([
			"• Edited src/app.ts (+1 -1)",
			"    1  export function greet(name: string): string {",
			"    2 -    return `Hello, ${name}!`;",
			"    2 +    return `Hi, ${name}!`;",
			"    3  }",
			"    − Show less",
		]));
		// A changed row is tinted across the whole width, gutter and margin included.
		const tinted = edit.render(PI_WIDTH).filter((line) => /^\x1b\[48;/u.test(line));
		assert.equal(tinted.length, 2);
		for (const line of tinted) assert.equal(visibleWidth(line), PI_WIDTH);
		// Pi does not say whether the file existed, so a write reads "Wrote" where Codex says "Added".
		const content = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n");
		const write = finished(harness, "write", { path: "docs/new.md", content }, text("Successfully wrote to docs/new.md"));
		assert.deepEqual(drawn(write.render(PI_WIDTH)), asPi([
			"• Added docs/new.md (+12 -0)", "     1 +line 1", "     2 +line 2", "     3 +line 3", "    + Show details",
		]).map((line) => line.replace("Added", "Wrote")));
		for (const [row, label] of [[edit, "edit"], [write, "write"]] as const) fits(row, label);
	} finally { shutdown(harness); }
});

test("Codex 0.165.0 patches in progress and failed name their file", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: false });
	try {
		const id = `codex-editing-${++sequence}`;
		announce(harness, id, "edit");
		const editing = makeRow("edit", id, { path: "src/app.ts" }, harness.definitions.get("edit"));
		assert.deepEqual(drawn(editing.render(PI_WIDTH)), [" • Editing src/app.ts"]);
		const failed = finished(harness, "edit", { path: "src/app.ts", edits: [] },
			text("Could not find the exact text in src/app.ts. The old text must match exactly including all whitespace and newlines."), true);
		// Codex wraps the reason within the width less its four-column prefix.
		assert.deepEqual(drawn(failed.render(80)), [
			" ✘ Failed to edit src/app.ts",
			"   └ Could not find the exact text in src/app.ts. The old text must match",
			"     exactly including all whitespace and newlines.",
			"     + Show details",
		]);
		fits(failed, "failed edit");
	} finally { shutdown(harness); }
});

test("custom tools read as Codex's MCP calls: the last lines, then the call with its arguments", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const result = Array.from({ length: 6 }, (_, index) => `result ${index + 1}`).join("\n");
		const called = finished(harness, "web_search", { query: "pi tui", limit: 3 }, text(result));
		assert.deepEqual(drawn(called.render(100)), [" • Called web_search", "   └ result 4", "     result 5", "     result 6", "     + Show details"]);
		called.setExpanded(true);
		assert.deepEqual(drawn(called.render(100)), [
			' • Called web_search({"query":"pi tui","limit":3})',
			...Array.from({ length: 6 }, (_, index) => `${index === 0 ? "   └ " : "     "}result ${index + 1}`),
			"     − Show less",
		]);
		// Too long to sit beside the verb, the call moves beneath it and the result follows four columns in.
		const narrow = drawn(called.render(30));
		assert.deepEqual(narrow.slice(0, 2), [" • Called", '   └ web_search({"query":"pi']);
		assert.equal(narrow[3], "     result 1");
		// A tool's own view of its result, once opened, hangs from "└" like any result, without its opening blank lines.
		const author = { name: "codemode", renderResult: () => ({ render: () => ["", "", "hello from codemode"], invalidate() {} }) };
		const id = `codex-author-${++sequence}`;
		announce(harness, id, "codemode");
		const authored = makeRow("codemode", id, { code: "console.log(1)" }, author);
		authored.updateResult({ ...text("Output:\n\nhello from codemode"), isError: false } as never, false);
		assert.deepEqual(drawn(authored.render(100)), [" ✓ codemode", "   └ Output:", "", "     hello from codemode", "     + Show details"]);
		authored.setExpanded(true);
		assert.deepEqual(drawn(authored.render(100)), [' • Called codemode({"code":"console.log(1)"})', "   └ hello from codemode", "     − Show less"]);
		const failed = finished(harness, "web_search", { query: "x" }, text("Search provider unavailable"), true);
		assert.deepEqual(drawn(failed.render(100)), [" • Failed web_search", "   └ Error: Search provider unavailable", "     + Show details"]);
		for (const [row, label] of [[called, "called"], [failed, "failed"]] as const) fits(row, label);
	} finally { shutdown(harness); }
});

test("lone reads, searches, and listings head their rows with Codex's exploration verbs", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const read = finished(harness, "read", { path: "src/app.ts" }, text(Array.from({ length: 5 }, (_, index) => `line ${index + 1}`).join("\n")));
		assert.deepEqual(drawn(read.render(100)), [" • Read src/app.ts", "   └ line 3", "     line 4", "     line 5", "     + 2 lines (ctrl+o to expand)"]);
		read.setExpanded(true);
		assert.deepEqual(drawn(read.render(100)).slice(-3), [" line 5", " ✓ • 0ms", "     − Show less"]);
		const grep = finished(harness, "grep", { pattern: "TODO", path: "src" }, text("src/a.ts:1: TODO"));
		assert.equal(drawn(grep.render(100))[0], " • Search TODO in src");
		const ls = finished(harness, "ls", {}, text("a.ts"));
		assert.equal(drawn(ls.render(100))[0], " • List .");
		const missing = finished(harness, "read", { path: "gone.ts" }, text("ENOENT: no such file"), true);
		assert.deepEqual(drawn(missing.render(100)), [" • Read gone.ts", "   └ ENOENT: no such file"]);
		for (const [row, label] of [[read, "read"], [grep, "grep"], [missing, "missing"]] as const) fits(row, label);
	} finally { shutdown(harness); }
});

test("Codex bullets are Codex's: green on success, neutral on shell exit, green on a patch, never Pi's own dot", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const bulletOf = (lines: readonly string[]) => lines.find((line) => line.includes("•"))!;
		const ok = bulletOf(bash(harness, "true", "ok").render(100));
		const bad = bulletOf(bash(harness, "false", "Command exited with code 1", true).render(100));
		const custom = bulletOf(finished(harness, "web_search", {}, text("unavailable"), true).render(100));
		const unknown = bulletOf(bash(harness, "sleep 10", "Command aborted", true).render(100));
		const patch = bulletOf(finished(harness, "edit", { path: "src/app.ts", edits: [] }, editResult()).render(100));
		assert.ok(ok.includes(theme.fg("success", "•")), "a command that succeeded");
		assert.ok(bad.includes(theme.bold("•")), "a nonzero shell exit is bold without a color");
		assert.ok(!bad.includes(theme.fg("error", "•")), "compact shell exits are not red");
		assert.ok(custom.includes(theme.fg("error", "•")), "a custom tool failure stays red (mcp_preview.rs)");
		assert.ok(unknown.includes(theme.fg("error", "•")), "Pi's failure without an exit code stays red");
		assert.equal(stripTerminalSequences(unknown), " • Failed sleep 10", "do not invent an exit status");
		assert.ok(patch.includes(theme.fg("success", "•")), "a patch");
		for (const line of [ok, bad, custom, unknown, patch]) assert.ok(!line.includes("⦁"), "never Pi's own dot");
	} finally { shutdown(harness); }
});

test("compact disclosure measures the Exited title and counts clipped tail lines", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const failed = bash(harness, "false", "Command exited with code 7", true);
		const header = " • Exited (status 7) false";
		failed.setExpanded(true);
		assert.deepEqual(drawn(failed.render(visibleWidth(header))), [header, "   └ (no output)"]);
		assert.equal(drawn(failed.render(visibleWidth(header) - 1))[0], " $ false", "a clipped title can open");
		const long = "x".repeat(40);
		const tail = bash(harness, "printf output", `hidden 1\nhidden 2\n${long}\nok\n${long}`);
		assert.deepEqual(drawn(tail.render(25)), [
			" • Ran printf output", `   └ ${"x".repeat(19)}…`, "     ok", `     ${"x".repeat(19)}…`, "     + 4 lines",
		]);
		const multiline = bash(harness, "echo first\necho second", "first\nsecond");
		assert.deepEqual(drawn(multiline.render(100)), [" • Ran echo first …", "   └ first", "     second", "     + Show details"]);
		multiline.setExpanded(true);
		assert.deepEqual(drawn(multiline.render(100)), [" $ echo first", "     echo second", " first", " second", " ✓ • 0ms", "     − Show less"]);
		const custom = finished(harness, "web_search", {}, text("hidden\nlast 1\nlast 2\nlast 3"), true);
		assert.deepEqual(drawn(custom.render(100)), [" • Failed web_search", "   └ last 1", "     last 2", "     last 3", "     + Show details"],
			"a long custom failure keeps the last three lines without an invented Error prefix");
	} finally { shutdown(harness); }
});

test("Codex exploration separates neutral numeric exits from red Pi failures", async () => {
	const harness = await loadExtension({ style: "codex" }, { tui: true, idle: true });
	try {
		const numeric = bash(harness, "rg missing src", "Command exited with code 1", true);
		const numeric2 = finished(harness, "powershell", { command: "cat gone.txt" }, text("Command exited with code 2"), true);
		const ok = finished(harness, "read", { path: "ok.ts" }, text("ok"));
		const readError = finished(harness, "read", { path: "gone.ts" }, text("ENOENT"), true);
		const grepError = finished(harness, "grep", { pattern: "x" }, text("Command exited with code 2"), true);
		const aborted = bash(harness, "cat aborted.txt", "Command aborted", true);
		const header = (rows: unknown[]) => {
			harness.chat.children = rows;
			return harness.chat.render(PI_WIDTH).find((line) => /tool calls|Explored files · ran/u.test(stripTerminalSequences(line)))!;
		};
		const singular = header([numeric, ok]);
		assert.match(stripTerminalSequences(singular), /2 tool calls · 1 nonzero exit · Read ok.ts/u);
		assert.ok(singular.includes(theme.fg("dim", " · 1 nonzero exit")), "numeric exit count is neutral, including search exit 1");
		assert.ok(stripTerminalSequences(singular).startsWith(" ▸ 2 tool calls"), "the group keeps its disclosure");
		harness.chat.children = [numeric2];
		const failedCall = harness.chat.render(PI_WIDTH).join("\n");
		assert.ok(failedCall.includes(theme.fg("error", "✗")), "a nonzero command exit gets a red status glyph");
		assert.match(stripTerminalSequences(header([numeric, numeric2])), /2 tool calls · 2 nonzero exits/u);
		const mixed = header([numeric, readError, grepError, aborted]);
		assert.match(stripTerminalSequences(mixed), /4 tool calls · 1 nonzero exit · 3 failed/u);
		assert.ok(mixed.includes(theme.fg("error", " · 3 failed")), "unknown and dedicated-tool failures stay red");
		assert.match(stripTerminalSequences(header([readError, aborted])), /2 tool calls · 2 failed/u, "unknown failures never imply a nonzero exit");
	} finally { shutdown(harness); }
});

test.after(restoreClocks);
