import {
	AssistantMessageComponent,
	ToolExecutionComponent,
	type AgentToolResult,
	type ExtensionContext,
	type SessionEntry,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text, stripTerminalSequences, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { CLAUDE_RESULT_PREFIX, claudeFailure, lookHint, lookKind, pathOf, type LookKind } from "./compact-tools-claude.ts";
import {
	CODEX_MARGIN,
	codexActivityLabel,
	exploreActions,
	formatCodexChangeCount,
	formatCodexDuration,
	openExplorations,
	shellOutcome,
	type ExploreAction,
} from "./compact-tools-codex.ts";
import { colorizeRgb, isDark } from "./compact-tools-color.ts";
import { formatDurationMs, type RowStatus } from "./compact-tools-core.ts";
import { hookMethod } from "./compact-tools-hook.ts";
import { countEditChanges, getTextResult } from "./compact-tools-invocation.ts";
import { outputPadLines } from "./compact-tools-layout.ts";
import type { NestedCallSummaries } from "./compact-tools-nested.ts";
import { chromePainter, completionPainter, paintIndicator } from "./compact-tools-palette.ts";
import type { ToolRuntime } from "./compact-tools-runtime.ts";
import { findChat, isKind, isSilent } from "./compact-tools-silent.ts";
import { captureViewport } from "./compact-tools-viewport.ts";
import { toolExpandKey, type RenderContext, type ToolArgs } from "./compact-tools-types.ts";

const WIDGET_KEY = "compact-tools-groups";
type DisclosureKind = "group" | "list" | "call";
type CaptionLayout = { indent?: number };

// Child calls keep the disclosure column as whitespace; groups own the visible toggle.
const DISCLOSURE_GUTTER = `${CODEX_MARGIN}  `;

function groupDisclosure(theme: Theme, expanded: boolean): string {
	return `${CODEX_MARGIN}${chromePainter(theme)(expanded ? "▾" : "▸")} `;
}

function toolStatus(theme: Theme, status: RowStatus): string {
	if (status === "success") return theme.fg("success", "✓") + " ";
	if (status === "error") return theme.fg("error", "✗") + " ";
	return "";
}

/** Codex v0.180.0 style.rs and transcript_view/disclosure.rs: bold blue, not a background fill. */
function highlightDisclosure(theme: Theme, text: string): string {
	const blue = isDark(theme) ? { r: 99, g: 168, b: 248 } : { r: 28, g: 100, b: 200 };
	return theme.bold(colorizeRgb(theme, blue, text));
}

/** Claude Code's words for each way of looking around, in the order it lists them. */
const PHRASES: ReadonlyArray<{ kind: LookKind; running: string; done: string; singular: string; plural: string }> = [
	{ kind: "search", running: "searching for", done: "searched for", singular: "pattern", plural: "patterns" },
	{ kind: "read", running: "reading", done: "read", singular: "file", plural: "files" },
	{ kind: "list", running: "listing", done: "listed", singular: "directory", plural: "directories" },
];

/** Mouse disclosure still works when the host has no keyboard binding. */
export const EXPAND_HINT = "(click to expand)";

/** The fields of Pi's tool row a group summary reads. */
export interface ToolRowLike {
	toolName: string;
	toolCallId: string;
	args: unknown;
	result?: AgentToolResult<unknown> & { isError?: boolean; durationMs?: number; timestamp?: number };
	isPartial: boolean;
	expanded: boolean;
	/** Present on Pi 1.1+ tool components, absent on legacy hosts. */
	outputPad?: number;
	getRenderContext?(lastComponent: undefined): Pick<RenderContext, "keyText">;
	render(width: number): readonly string[];
	handleMouse?(event: unknown): unknown;
	invalidate(): void;
	setExpanded?(expanded: boolean): void;
}

/** Whether a call without its result can still get one; the row itself answers the same way. */
export type CanRun = (row: ToolRowLike) => boolean;

const ALWAYS_RUNS: CanRun = () => true;

/**
 * A call with no result yet runs, unless it can no longer get one: restored from
 * the session without it, or left without it when its run ended. Then it waits,
 * as its row shows.
 */
export function memberStatus(row: ToolRowLike, canRun: CanRun = ALWAYS_RUNS): RowStatus {
	if (!row.result || row.isPartial) return canRun(row) ? "running" : "pending";
	return row.result.isError ? "error" : "success";
}

function argsOf(row: ToolRowLike): ToolArgs {
	return typeof row.args === "object" && row.args !== null ? row.args as ToolArgs : {};
}

// Keyed by the row and checked against its arguments, which stream in: a command is
// parsed once rather than on every frame the whole transcript repaints.
const kinds = new WeakMap<object, { args: unknown; kind: LookKind | undefined }>();

function kindOf(row: ToolRowLike): LookKind | undefined {
	const cached = kinds.get(row);
	if (cached && cached.args === row.args) return cached.kind;
	const kind = lookKind(row.toolName, argsOf(row));
	kinds.set(row, { args: row.args, kind });
	return kind;
}

// Codex parses a command into what it does, once for each set of arguments as they stream in.
const explorations = new WeakMap<object, { args: unknown; actions: ExploreAction[] | undefined }>();

function exploreOf(row: ToolRowLike): ExploreAction[] | undefined {
	const cached = explorations.get(row);
	if (cached && cached.args === row.args) return cached.actions;
	const actions = exploreActions(row.toolName, argsOf(row));
	explorations.set(row, { args: row.args, actions });
	return actions;
}

function lastRunning(rows: readonly ToolRowLike[], canRun: CanRun): ToolRowLike | undefined {
	for (let index = rows.length - 1; index >= 0; index--) {
		if (memberStatus(rows[index]!, canRun) === "running") return rows[index];
	}
	return undefined;
}

/**
 * How many patterns, files, and directories a group covers, counted as Claude Code
 * counts them: files by distinct path, and reads by command only when no file was read.
 */
export function countGroup(rows: readonly ToolRowLike[]): Record<LookKind, number> {
	const counts: Record<LookKind, number> = { search: 0, read: 0, list: 0 };
	const paths = new Set<string>();
	let readCommands = 0;
	for (const row of rows) {
		const kind = kindOf(row);
		if (kind === "read" && row.toolName === "read") paths.add(pathOf(argsOf(row)));
		else if (kind === "read") readCommands++;
		else if (kind) counts[kind]++;
	}
	counts.read = paths.size > 0 ? paths.size : readCommands;
	return counts;
}

/**
 * "Searched for 2 patterns, read 3 files". While any call in the group still runs,
 * every verb reads in progress. `bold` marks the counts, as Claude Code does.
 */
export function summarizeGroup(
	rows: readonly ToolRowLike[],
	bold: (text: string) => string = (text) => text,
	canRun: CanRun = ALWAYS_RUNS,
): string {
	const counts = countGroup(rows);
	const running = lastRunning(rows, canRun) !== undefined;
	const text = PHRASES.filter((phrase) => counts[phrase.kind] > 0)
		.map((phrase) => {
			const count = counts[phrase.kind];
			return `${running ? phrase.running : phrase.done} ${bold(String(count))} ${count === 1 ? phrase.singular : phrase.plural}`;
		})
		.join(", ");
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** While a call runs, the line under its group names what it looks at. */
export function groupHint(rows: readonly ToolRowLike[], canRun: CanRun = ALWAYS_RUNS): string | undefined {
	const running = lastRunning(rows, canRun);
	if (!running) return undefined;
	return lookHint(running.toolName, argsOf(running)) || undefined;
}

/** Claude Code keeps a failure in view beneath the folded group. */
export function groupFailures(rows: readonly ToolRowLike[]): string[] {
	return rows.filter((row) => memberStatus(row) === "error")
		.map((row) => claudeFailure(row.toolName, getTextResult(row.result!)).headline);
}

/**
 * A finished group's lines, and everything they were drawn from. Only a group with
 * no running row is kept, so every row in it has its final result.
 */
type HeaderCache = {
	paint: string;
	width: number;
	expanded: boolean;
	hostExpanded: boolean;
	rows: readonly ToolRowLike[];
	args: unknown[];
	results: unknown[];
	partials: boolean[];
	nestedRevisions?: (object | undefined)[];
	lines: string[];
};

type DisclosureState = { expanded: boolean; lastHostExpanded: boolean };
type GroupState = DisclosureState & { header?: HeaderCache };

/** The colors a group line is drawn in, resolved once per frame rather than once per group. */
type Paint = { theme: Theme; chrome: (text: string) => string; key: string };

/** Theme colors a group line uses; a theme that changes any of them draws the lines anew. */
const PAINT_COLORS = ["toolTitle", "error", "success", "muted", "dim", "text", "borderMuted", "accent"] as const;

function headerStill(cache: HeaderCache, rows: readonly ToolRowLike[], paint: string, width: number, expanded: boolean): boolean {
	if (cache.paint !== paint || cache.width !== width || cache.expanded !== expanded
		|| cache.hostExpanded !== rows[0]?.expanded || cache.rows.length !== rows.length) return false;
	return rows.every((row, index) => row === cache.rows[index] && row.args === cache.args[index]
		&& row.result === cache.results[index] && row.isPartial === cache.partials[index]);
}

/** A run of tool rows drawn as one summary line, which a click or Ctrl+O opens into the rows themselves. */
export class ToolGroupComponent extends Container {
	constructor(
		readonly rows: readonly ToolRowLike[],
		/** Every child the group folded, in order: its tool rows and the thinking between them. */
		members: readonly unknown[],
		private readonly state: GroupState,
		private readonly draw: (rows: readonly ToolRowLike[], width: number, expanded: boolean) => string[],
		private readonly onToggle: (expanded: boolean) => void,
		/** Saved assistant prose stays above the header in both disclosure states. */
		proseAbove: readonly Component[] = [],
	) {
		super();
		// Ctrl+O expands every tool row in Pi; the group follows it both ways.
		const hostExpanded = rows[0]!.expanded;
		if (state.lastHostExpanded !== hostExpanded) {
			state.lastHostExpanded = hostExpanded;
			state.expanded = hostExpanded;
		}
		const handleMouse = (event: { type?: string; button?: string }) => {
			if (event.type !== "click" || event.button !== "left") return undefined;
			captureViewport();
			this.state.expanded = !this.state.expanded;
			this.onToggle(this.state.expanded);
			return { handled: true };
		};
		for (const prose of proseAbove) this.addChild(prose);
		this.addChild({ render: (width) => this.draw(this.rows, width, this.state.expanded), invalidate() {}, handleMouse } as Component);
		if (!state.expanded) return;
		for (const member of members) this.addChild(member as Component);
	}
}

/** Claude folds exploration; Codex also folds neighboring command activity. */
export type GroupStyle = "claude" | "codex";

function isShell(row: ToolRowLike): boolean {
	return row.toolName === "bash" || row.toolName === "powershell";
}

function isCodemode(row: ToolRowLike): boolean {
	return row.toolName === "codemode";
}

function isGroupable(child: unknown, style: GroupStyle = "claude"): child is ToolRowLike {
	if (!isKind(child, ToolExecutionComponent)) return false;
	const row = child as ToolRowLike;
	return style === "codex" ? exploreOf(row) !== undefined || isShell(row) || isCodemode(row) : kindOf(row) !== undefined;
}

type AssistantLike = Component & {
	lastMessage?: { content?: Array<{ type: string; text?: string; id?: string }> };
	contentContainer?: { children: Component[] };
	outputPad?: number;
};

function isInlineImage(line: string): boolean {
	return line.includes("\x1b_G") || line.includes("\x1b]1337;File=");
}

/** Codex prefixes each assistant Markdown cell once, with a hanging gutter for the rest. */
function makeBulletedProse(assistant: AssistantLike, theme: () => Theme | undefined): Component {
	return {
		render(width) {
			const content = assistant.contentContainer;
			const pad = assistant.outputPad ?? 1;
			if (!content || width < 3 + 2 * pad) return assistant.render(width);
			const children = content.children;
			const bullet = theme()?.fg("dim", "• ") ?? "• ";
			const margin = " ".repeat(pad);
			let first = true;
			content.children = children.map((child): Component => !isKind(child, Markdown) ? child : ({
				render: (width) => child.render(width - 2).map((line) => {
					// Inline image payloads remain at the terminal origin Pi chose for them.
					if (isInlineImage(line)) return line;
					if (!first || !stripTerminalSequences(line).trim()) return `  ${line}`;
					first = false;
					return line.startsWith(margin) ? margin + bullet + line.slice(margin.length) : bullet + line;
				}),
				invalidate: () => child.invalidate(),
				handleMouse: (event) => event.x >= margin.length + 2
					? child.handleMouse?.({ ...event, x: event.x - 2, width: event.width - 2 }) : undefined,
			}));
			try { return assistant.render(width); }
			finally { content.children = children; }
		},
		invalidate: () => assistant.invalidate(),
		handleMouse: (event) => assistant.handleMouse?.(event),
	};
}

function isRestoredToolMessage(child: unknown, wasRestored: (id: string) => boolean): boolean {
	return isKind(child, AssistantMessageComponent) && ((child as AssistantLike).lastMessage?.content ?? [])
		.some((block) => block.type === "toolCall" && block.id !== undefined && wasRestored(block.id));
}

function isAssistantProse(child: unknown): child is AssistantLike {
	return isKind(child, AssistantMessageComponent) && !isThinkingOnly(child);
}

/** No text for the reader: the step only thought or handed off to tools. */
function isThinkingOnly(child: unknown): boolean {
	if (!isKind(child, AssistantMessageComponent)) return false;
	const content = (child as AssistantLike).lastMessage?.content ?? [];
	return !content.some((block) => block.type === "text" && block.text?.trim());
}

/**
 * What may sit between calls. In Codex a standalone transcript notice ends
 * the activity block; in Claude keep the existing treatment of Pi status rows.
 */
function isFoldable(child: unknown, style: GroupStyle): boolean {
	return isThinkingOnly(child) || isKind(child, Spacer) || (style === "claude" && isKind(child, Text));
}

/**
 * Live activity folds across textless assistant steps. Replayed Codex activity
 * also folds tool-use messages and other tool types, but never the turn answer
 * or standalone notices.
 */
export function groupChildren(
	children: readonly unknown[],
	makeGroup: (rows: ToolRowLike[], members: unknown[], restored: boolean, previousAssistant: Component | undefined) => Component,
	style: GroupStyle = "claude",
	wasRestored: (id: string) => boolean = () => false,
): unknown[] {
	const grouped: unknown[] = [];
	let rows: ToolRowLike[] = [];
	let members: unknown[] = [];
	let pending: unknown[] = [];
	let restored = false;
	const flush = () => {
		if (rows.length > 0) {
			const previous = grouped.at(-1);
			const previousAssistant = style === "codex" && !restored && isKind(previous, AssistantMessageComponent) ? previous as Component : undefined;
			grouped.push(makeGroup(rows, members, restored, previousAssistant));
		}
		rows = [];
		members = [];
	};
	for (const child of children) {
		if (style === "codex" && isRestoredToolMessage(child, wasRestored)) {
			if (rows.length > 0 && !restored) { flush(); grouped.push(...pending); pending = []; }
			pending.push(child);
			continue;
		}
		const historical = style === "codex" && isKind(child, ToolExecutionComponent) && wasRestored((child as ToolRowLike).toolCallId);
		if (historical || isGroupable(child, style)) {
			if (rows.length > 0 && restored !== historical) { flush(); grouped.push(...pending); pending = []; }
			restored = historical;
			rows.push(child as ToolRowLike);
			members.push(...pending, child);
			pending = [];
			continue;
		}
		if (rows.length > 0 && isFoldable(child, style)) {
			pending.push(child);
			continue;
		}
		flush();
		grouped.push(...pending, child);
		pending = [];
	}
	flush();
	grouped.push(...pending);
	return grouped;
}

/** Owns the transcript's style-specific tool groups and their disclosure state. */
export class ToolGroupController {
	private context: ExtensionContext | undefined;
	private readonly restoredCalls = new Set<string>();
	private readonly completedWork = new Map<string, { label: string; count: number }>();
	private readonly replayCalls = new WeakMap<ToolRowLike, DisclosureState>();
	private readonly editCounts = new WeakMap<AgentToolResult<unknown>, ReturnType<typeof countEditChanges>>();
	private readonly replayLists = new WeakMap<ToolRowLike, DisclosureState>();
	private readonly states = new WeakMap<object, GroupState>();
	private readonly workStates = new WeakMap<ToolRowLike, GroupState>();
	private readonly bulletedProse = new WeakMap<AssistantLike, Component>();
	private focused: { row: ToolRowLike; kind: DisclosureKind } | undefined;
	/** This frame's colors, set as the chat starts drawing. */
	private paint: Paint | undefined;
	/** Asks the runtime, which knows which run each call belongs to, as the call's own row does. */
	private readonly canRun: CanRun = (row) => this.runtime.canRun(row.toolCallId);

	constructor(private readonly runtime: ToolRuntime, private readonly nestedSummaries?: NestedCallSummaries) {}

	restoreBranch(branch: readonly SessionEntry[]): void {
		this.restoredCalls.clear();
		this.completedWork.clear();
		const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
		let started = NaN;
		let calls: string[] = [];
		for (const entry of branch) {
			if (entry.type !== "message") continue;
			if (entry.message.role === "user") {
				started = Date.parse(entry.timestamp);
				calls = [];
			}
			if (entry.message.role !== "assistant") continue;
			for (const block of entry.message.content) if (block.type === "toolCall") {
				this.restoredCalls.add(block.id);
				calls.push(block.id);
			}
			if (entry.message.stopReason !== "stop" || !entry.message.content.some((block) => block.type === "text" && block.text.trim())) continue;
			const ended = Date.parse(entry.timestamp);
			if (calls.length && Number.isFinite(started) && ended >= started) {
				const seconds = Math.round((ended - started) / 1000);
				const duration = seconds < 60 ? `${seconds}s` : formatDurationMs(seconds * 1000);
				const time = clock.format(ended);
				const label = `Worked for ${duration} • ${time}`;
				const work = { label, count: calls.length };
				for (const id of calls) this.completedWork.set(id, work);
			}
			started = NaN;
			calls = [];
		}
	}

	bind(ctx: ExtensionContext): void {
		this.dispose();
		this.context = ctx;
		// An invisible widget is the extension API's way to reach Pi's TUI and its chat.
		ctx.ui.setWidget(WIDGET_KEY, (tui) => {
			const chat = findChat(tui);
			if (chat) {
				hookMethod(chat, "handleMouse", "codex.groups.focus", (self, args, original) => {
					const before = this.focused;
					const result = original.apply(self, args);
					const event = args[0];
					if (before && this.focused === before && event?.type === "click" && event.button === "left") {
						this.focused = undefined;
						tui.requestRender();
					}
					return result;
				});
				hookMethod(chat, "render", "claude.groups", (self, args, original) => {
					const style = this.runtime.config.style;
					if (!this.context || isSilent() || (style !== "claude" && style !== "codex")) return original.apply(self, args);
					const children = self.children as unknown[];
					this.paint = this.resolvePaint();
					openExplorations.clear();
					const present = (child: unknown) => style === "codex" && isAssistantProse(child)
						? this.presentProse(child) : child;
					self.children = groupChildren(children, (rows, members, restored, previous) =>
						this.makeGroup(rows, members, tui, restored, present(previous) as Component | undefined, present),
					style, (id) => this.restoredCalls.has(id)).map(present);
					try {
						return original.apply(self, args);
					} finally {
						self.children = children;
						this.paint = undefined;
					}
				});
			}
			return { render: () => [], invalidate() {} };
		}, { placement: "belowEditor" });
	}

	dispose(): void {
		const context = this.context;
		this.context = undefined;
		this.focused = undefined;
		context?.ui.setWidget(WIDGET_KEY, undefined, { placement: "belowEditor" });
	}

	private presentProse(assistant: AssistantLike): Component {
		let prose = this.bulletedProse.get(assistant);
		if (!prose) {
			prose = makeBulletedProse(assistant, () => this.paint?.theme ?? this.context?.ui.theme);
			this.bulletedProse.set(assistant, prose);
		}
		return prose;
	}

	private makeGroup(rows: ToolRowLike[], members: unknown[], tui: { requestRender(): void }, restored: boolean,
		previousAssistant: Component | undefined, present: (child: unknown) => unknown): Component {
		const key = rows[0]!;
		const completed = restored ? this.completedWork.get(key.toolCallId) : undefined;
		const work = completed?.count === rows.length ? completed.label : undefined;
		// Opening a live command must not pre-open the completed turn's outer disclosure.
		const states = work ? this.workStates : this.states;
		let state = states.get(key);
		if (!state) {
			state = { expanded: key.expanded, lastHostExpanded: key.expanded };
			states.set(key, state);
		}
		const groupState = state;
		const replayProse = restored ? members.filter(isAssistantProse) : [];
		// Keep the opening update in place; subsequent updates delimit activity inside the turn.
		const opening = work ? members.slice(0, members.indexOf(key)).find(isAssistantProse) : undefined;
		const proseAbove = (work ? (opening ? [opening] : []) : replayProse).map((prose) => this.presentProse(prose));
		const codex = this.runtime.config.style === "codex";
		const draw = (group: readonly ToolRowLike[], width: number, expanded: boolean) => {
			const pad = group[0]?.outputPad;
			// A lead-in affects the gap, not the column: top-level markers share the left margin.
			const adjacent = proseAbove.length > 0 || previousAssistant?.render(width).some((line) => stripTerminalSequences(line).trim());
			const focused = codex && (!work || expanded) && this.focused?.row === key && this.focused.kind === "group";
			const lines = this.drawCached(group, width + (pad === 0 ? 1 : 0), expanded, groupState, restored, work, focused);
			return outputPadLines(adjacent ? lines.slice(1) : lines, width, pad);
		};
		if (!codex) return new ToolGroupComponent(rows, members, state, draw, () => tui.requestRender());
		const focusGroup = (expanded: boolean) => {
			this.focused = work && !expanded ? undefined : { row: key, kind: "group" };
		};
		if (restored) {
			const rowSet = new Set<unknown>(rows);
			const replay = work ? this.replaySections(members, rowSet, opening, tui)
				: this.replayMembers(members.filter((member) => !isAssistantProse(member)), rowSet, tui, rows.length === 1);
			return new ToolGroupComponent(rows, replay, state, draw, (expanded) => {
				focusGroup(expanded);
				tui.requestRender();
			}, proseAbove);
		}
		// Codex's live tail uses the same disclosure layout as its committed cells.
		// A single call opens its output; a multi-call block first reveals its members.
		const rowSet = new Set<unknown>(rows);
		const live = rows.length === 1
			? members.map(member => rowSet.has(member) ? this.callOutput(key) : present(member))
			: this.replayMembers(members, rowSet, tui, false, this.canRun);
		return new ToolGroupComponent(rows, live, state, draw, (expanded) => {
			focusGroup(expanded);
			if (rows.length === 1) {
				// Keep the selected command open if subsequent calls join its activity block.
				this.replayCallState(key).expanded = expanded;
			}
			tui.requestRender();
		});
	}

	/** A visible assistant caption controls the first following call, not the whole group. */
	private replayMembers(members: readonly unknown[], rowSet: ReadonlySet<unknown>, tui: { requestRender(): void },
		showDisclosure: boolean, canRun?: CanRun): unknown[] {
		let captions: CaptionLayout[] = [];
		return members.map(member => {
			if (!rowSet.has(member)) {
				if (!isKind(member, AssistantMessageComponent)) return member;
				const assistant = member as Component;
				const caption: CaptionLayout = {};
				captions.push(caption);
				return {
					render(width) {
						const lines = assistant.render(width);
						const first = lines.map(stripTerminalSequences).find(line => line.trim());
						caption.indent = first === undefined ? undefined : first.length - first.trimStart().length;
						return lines;
					},
					invalidate: () => assistant.invalidate(),
					handleMouse: event => assistant.handleMouse?.(event),
				} satisfies Component;
			}
			const preceding = captions;
			captions = [];
			return this.replayCall(member as ToolRowLike, tui, showDisclosure, canRun, preceding);
		});
	}

	/** Like Codex's TurnDetails index, visible prose breaks a run of tool calls. */
	private replaySections(members: readonly unknown[], rowSet: ReadonlySet<unknown>, opening: Component | undefined,
		tui: { requestRender(): void }): unknown[] {
		const replay: unknown[] = [];
		let segment: unknown[] = [];
		let calls: ToolRowLike[] = [];
		const flush = () => {
			const group = calls;
			const first = group[0];
			let expanded = true;
			if (first && group.length > 1) {
				const state = this.replayLists.get(first) ?? { expanded: first.expanded, lastHostExpanded: first.expanded };
				if (state.lastHostExpanded !== first.expanded) state.expanded = state.lastHostExpanded = first.expanded;
				this.replayLists.set(first, state);
				expanded = state.expanded;
				const summary: Component = {
					render: (width) => this.replayListTitle(group, width, state.expanded),
					invalidate() {},
					handleMouse: (event) => {
						if (event.type !== "click" || event.button !== "left") return undefined;
						captureViewport();
						this.focused = { row: first, kind: "list" };
						state.expanded = !state.expanded;
						tui.requestRender();
						return { handled: true };
					},
				};
				replay.push(summary);
			}
			if (expanded) {
				replay.push(...this.replayMembers(segment, rowSet, tui, group.length === 1));
			}
			segment = [];
			calls = [];
		};
		for (const member of members) {
			if (member === opening) continue;
			if (isAssistantProse(member)) {
				flush();
				replay.push(this.presentProse(member));
			} else {
				segment.push(member);
				if (rowSet.has(member)) calls.push(member as ToolRowLike);
			}
		}
		flush();
		return replay;
	}

	private replayListTitle(rows: readonly ToolRowLike[], width: number, expanded: boolean): string[] {
		const theme = this.paint?.theme ?? this.context?.ui.theme;
		if (!theme) return [];
		const pad = rows[0]?.outputPad;
		const available = width + (pad === 0 ? 1 : 0);
		const latest = this.replayLabel(rows.at(-1)!);
		const explored = rows.filter((row) => exploreOf(row)).length;
		const ran = rows.filter((row) => !exploreOf(row) && isShell(row)).length;
		const successful = explored + ran === rows.length && rows.every((row) => memberStatus(row, () => false) === "success");
		const commands = `${ran} ${ran === 1 ? "command" : "commands"}`;
		const summary = successful
			? explored === 0 ? `Ran ${commands}` : ran === 0 ? "Explored files" : `Explored files · ran ${commands}`
			: `${rows.length} tool calls · ${latest}`;
		const focused = this.focused?.row === rows[0] && this.focused?.kind === "list";
		const line = groupDisclosure(theme, expanded)
			+ (focused ? highlightDisclosure(theme, summary) : theme.fg("dim", summary));
		return outputPadLines([this.fitCodexSummary(line, available, theme, this.codexDuration(rows), focused)], width, pad);
	}

	private replayLabel(row: ToolRowLike, canRun: CanRun = () => false): string {
		const args = argsOf(row);
		const actions = exploreOf(row);
		const status = memberStatus(row, canRun);
		const exit = status === "error" && isShell(row) && row.result ? shellOutcome(getTextResult(row.result)).exitCode : undefined;
		const path = pathOf(args);
		const label = actions || isShell(row) ? codexActivityLabel(actions, args.command, status).text : `${row.toolName}${path ? ` ${path}` : ""}`;
		return label + (exit !== undefined ? ` (exit ${exit})` : status === "error" ? " (failed)" : "");
	}

	private paintReplayLabel(row: ToolRowLike, status: RowStatus, theme: Theme, focused: boolean, canRun?: CanRun): string {
		const paint = (text: string) => focused ? highlightDisclosure(theme, text) : theme.fg("dim", text);
		const result = row.result;
		if (row.toolName === "edit" && status === "success" && result) {
			if (!this.editCounts.has(result)) this.editCounts.set(result, countEditChanges(result));
			const changes = this.editCounts.get(result);
			if (changes) {
				const path = pathOf(argsOf(row));
				return paint("edit ") + formatCodexChangeCount(theme, changes.added, changes.removed, paint) + (path ? paint(` ${path}`) : "");
			}
		}
		return paint(this.replayLabel(row, canRun));
	}

	private codexDuration(rows: readonly ToolRowLike[]): string | undefined {
		let firstStart = Infinity;
		let lastEnd = -Infinity;
		for (const row of rows) {
			if (!row.result || row.isPartial) return undefined;
			const timing = this.runtime.timing(row.toolCallId);
			const savedDuration = row.result.durationMs;
			const duration = timing?.durationMs ?? (savedDuration !== undefined && Number.isFinite(savedDuration) && savedDuration >= 0 ? savedDuration : undefined);
			if (rows.length === 1 && duration !== undefined) return formatCodexDuration(duration);
			// A replayed Pi result carries its completion timestamp and measured duration.
			const end = timing?.endedAt ?? row.result.timestamp;
			if (end === undefined || !Number.isFinite(end)) return undefined;
			const start = timing?.endedAt !== undefined ? timing.startedAt : duration === undefined ? undefined : end - duration;
			if (start === undefined) return undefined;
			firstStart = Math.min(firstStart, start);
			lastEnd = Math.max(lastEnd, end);
		}
		return firstStart === Infinity ? undefined : formatCodexDuration(lastEnd - firstStart);
	}

	private fitCodexSummary(line: string, width: number, theme: Theme, duration?: string, focused = false): string {
		const ellipsis = focused ? highlightDisclosure(theme, " …") : theme.fg("dim", " …");
		const suffix = duration === undefined ? "" : ` · ${duration}`;
		const space = width - visibleWidth(suffix);
		if (suffix && space >= 8) return truncateToWidth(line, space, ellipsis) + completionPainter(theme)(suffix);
		return truncateToWidth(line, Math.max(1, width), ellipsis);
	}

	private codexCompletion(row: ToolRowLike, status: RowStatus, theme: Theme, focused: boolean): string | undefined {
		if (!isCodemode(row) || (status !== "success" && status !== "error")) return undefined;
		return this.nestedSummaries?.codexHeader(row.toolCallId, theme, status === "error", undefined, focused ? (title) => highlightDisclosure(theme, title) : undefined);
	}

	private replayCallState(row: ToolRowLike): DisclosureState {
		let state = this.replayCalls.get(row);
		if (!state) {
			state = { expanded: row.expanded, lastHostExpanded: row.expanded };
			this.replayCalls.set(row, state);
		} else if (state.lastHostExpanded !== row.expanded) {
			// Follow a new Ctrl+O transition, not every draw while it stays on.
			state.expanded = state.lastHostExpanded = row.expanded;
		}
		return state;
	}

	private replayCall(row: ToolRowLike, tui: { requestRender(): void }, showDisclosure: boolean, canRun?: CanRun, captions: readonly CaptionLayout[] = []): Component {
		const state = this.replayCallState(row);
		const header: Component = {
			render: (width) => {
				const theme = this.paint?.theme ?? this.context?.ui.theme;
				if (!theme) return [];
				const available = width + (row.outputPad === 0 ? 1 : 0);
				const status = memberStatus(row, canRun ?? (() => false));
				const focused = this.focused?.row === row && this.focused.kind === "call";
				const completion = this.codexCompletion(row, status, theme, focused);
				const marker = state.expanded ? "▾" : "▸";
				let prefix = showDisclosure ? `${CODEX_MARGIN}${theme.fg("dim", marker)} ` : DISCLOSURE_GUTTER;
				for (let index = captions.length - 1; index >= 0; index--) {
					const captionIndent = captions[index]?.indent;
					if (captionIndent === undefined) continue;
					const indent = captionIndent + (row.outputPad === 0 ? 1 : 0);
					prefix = " ".repeat(indent) + (indent <= CODEX_MARGIN.length ? theme.fg("dim", marker) + " " : "");
					break;
				}
				const line = prefix
					+ (completion ?? (toolStatus(theme, status) + this.paintReplayLabel(row, status, theme, focused, canRun)));
				return outputPadLines([this.fitCodexSummary(line, available, theme, this.codexDuration([row]), focused)], width, row.outputPad);
			},
			invalidate() {},
			handleMouse: (event) => {
				if (event.type !== "click" || event.button !== "left") return undefined;
				captureViewport();
				this.focused = { row, kind: "call" };
				state.expanded = !state.expanded;
				tui.requestRender();
				return { handled: true };
			},
		};
		if (!state.expanded) return header;
		const detail = new Container();
		detail.addChild(header);
		detail.addChild(this.callOutput(row));
		return detail;
	}

	private callOutput(row: ToolRowLike): Component {
		return {
			render: (width) => {
				// A local click must not change the host's global expansion state (Ctrl+O).
				const hostExpanded = row.expanded;
				openExplorations.add(row.toolCallId);
				try {
					if (!hostExpanded) row.setExpanded?.(true);
					// Leave the toggle at the margin; tuck its payload under the label.
					const inset = Math.min(2, Math.max(0, width - 1));
					const prefix = " ".repeat(inset);
					const lines = row.render(width - inset);
					return lines.slice(lines[0] === "" ? 1 : 0)
						.map((line) => line && !isInlineImage(line) ? prefix + line : line);
				} finally {
					if (!hostExpanded) row.setExpanded?.(false);
					openExplorations.delete(row.toolCallId);
				}
			},
			invalidate() {},
		};
	}

	private resolvePaint(): Paint | undefined {
		const theme = this.context?.ui.theme;
		if (!theme) return undefined;
		const chrome = chromePainter(theme);
		// The style is part of the key: a group drawn in one style is never reused in another.
		const key = this.runtime.config.style + PAINT_COLORS.map((color) => theme.fg(color, "x")).join("") + theme.bold("x") + chrome("x");
		return { theme, chrome, key };
	}

	/**
	 * A finished group draws the same lines until one of its rows, the width, the
	 * expansion, or the theme changes, so those lines are kept. A running group's
	 * line pulses and counts time, so it is drawn every frame.
	 */
	private drawCached(rows: readonly ToolRowLike[], width: number, expanded: boolean, state: GroupState, restored: boolean, work: string | undefined, focused: boolean): string[] {
		const paint = this.paint ?? this.resolvePaint();
		if (!paint) return [];
		const expandKey = this.runtime.config.style === "claude" && !expanded
			? toolExpandKey(rows[0]?.getRenderContext?.(undefined) ?? {}) : "";
		const duration = this.runtime.config.style === "codex" && !work ? this.codexDuration(rows) : undefined;
		const cacheKey = `${paint.key}|${expandKey}|${restored}|${work ?? ""}|${focused}|${duration ?? ""}`;
		const draw = () => {
			if (restored) return this.drawRestored(rows, width, expanded, paint.theme, work, focused, duration);
			if (this.runtime.config.style === "codex") {
				return this.drawCodex(rows, width, expanded, paint, focused, duration);
			}
			return this.drawClaude(rows, width, expanded, paint, expandKey);
		};
		if (!restored && lastRunning(rows, this.canRun)) return draw();
		const nestedRevisions = this.runtime.config.style === "codex" && rows.some(isCodemode)
			? rows.map(row => this.nestedSummaries?.revision(row.toolCallId)) : undefined;
		if (state.header && headerStill(state.header, rows, cacheKey, width, expanded)
			&& (!nestedRevisions || nestedRevisions.every((revision, index) => revision === state.header?.nestedRevisions?.[index]))) return state.header.lines;
		const lines = draw();
		state.header = {
			paint: cacheKey,
			width,
			expanded,
			hostExpanded: rows[0]!.expanded,
			rows: [...rows],
			args: rows.map((row) => row.args),
			results: rows.map((row) => row.result),
			partials: rows.map((row) => row.isPartial),
			nestedRevisions,
			lines,
		};
		return lines;
	}

	/** Claude's quiet completed exploration; active and interrupted calls keep a status cue. */
	private drawClaude(rows: readonly ToolRowLike[], width: number, expanded: boolean, paint: Paint, expandKey: string): string[] {
		// Ctrl+O replaces the summary with individual calls, as Claude's transcript
		// does. A locally clicked group retains its header as a collapse target.
		if (expanded && rows[0]?.expanded) return [];
		const { theme, chrome } = paint;
		const fit = (line: string) => truncateToWidth(line, Math.max(1, width), "…");
		const running = lastRunning(rows, this.canRun);
		const statuses = rows.map((row) => memberStatus(row, this.canRun));
		// A call that waits for a result it will never get leaves the group waiting too.
		const status: RowStatus = running ? "running" : statuses.includes("error") ? "error"
			: statuses.includes("pending") ? "pending" : "success";
		const summary = summarizeGroup(rows, (count) => theme.bold(count), this.canRun);
		let title = status === "success"
			? `   ${chrome(summary)}`
			: ` ${paintIndicator(theme, status, this.runtime.frame)} ${theme.fg("toolTitle", summary)}`;
		if (running) {
			// The folded row is not drawn, so its group keeps the animation clock going.
			this.runtime.keepAnimating(running.toolCallId);
			const started = this.runtime.timing(running.toolCallId)?.startedAt;
			const elapsed = started === undefined ? 0 : Date.now() - started;
			title += `${elapsed >= 2000 ? chrome(` · ${formatDurationMs(elapsed)}`) : ""}…`;
		}
		if (!expanded) title += chrome(` ${expandKey ? `(${expandKey} to expand)` : EXPAND_HINT}`);
		const lines = ["", fit(title)];
		const hintText = groupHint(rows, this.canRun);
		if (hintText) lines.push(fit(chrome(`${CLAUDE_RESULT_PREFIX}${hintText}`)));
		if (!expanded) for (const failure of groupFailures(rows)) lines.push(fit(chrome(CLAUDE_RESULT_PREFIX) + theme.fg("error", failure)));
		return lines;
	}

	/** Replayed work opens on demand; keep turn answers and notices outside the disclosure. */
	private drawRestored(rows: readonly ToolRowLike[], width: number, expanded: boolean, theme: Theme, work: string | undefined, focused: boolean, duration?: string): string[] {
		if (work) {
			const label = `${CODEX_MARGIN}${expanded ? "▾" : "▸"} ${work}`;
			return ["", truncateToWidth(focused ? highlightDisclosure(theme, label) : theme.fg("dim", label), Math.max(1, width), "…")];
		}
		const failed = rows.filter((row) => row.result?.isError && !row.isPartial).length;
		const count = `${rows.length} tool ${rows.length === 1 ? "call" : "calls"}`;
		const line = groupDisclosure(theme, expanded)
			+ (focused ? highlightDisclosure(theme, count) : theme.fg("dim", count))
			+ (failed ? theme.fg("error", ` · ${failed} failed`) : "");
		return ["", this.fitCodexSummary(line, width, theme, duration, focused)];
	}

	/** Codex 0.180.0's full-screen tool summary (transcript_view/turn_details.rs). */
	private drawCodex(rows: readonly ToolRowLike[], width: number, expanded: boolean, { theme }: Paint, focused: boolean, duration?: string): string[] {
		const latest = rows.at(-1)!;
		const latestStatus = memberStatus(latest, this.canRun);
		const completion = rows.length === 1 ? this.codexCompletion(latest, latestStatus, theme, focused) : undefined;
		if (completion) return ["", this.fitCodexSummary(groupDisclosure(theme, expanded) + completion, width, theme, duration, focused)];
		const label = isCodemode(latest)
			? { pending: "Pending codemode", running: "Calling codemode", error: "codemode", success: "Called codemode" }[latestStatus]
			: codexActivityLabel(exploreOf(latest), argsOf(latest).command, latestStatus).text;
		const prefix = groupDisclosure(theme, expanded) + (rows.length === 1 ? toolStatus(theme, latestStatus) : "");
		let explored = 0;
		let ran = 0;
		let called = 0;
		let nonzeroExits = 0;
		let failed = 0;
		let latestExit: number | undefined;
		for (const row of rows) {
			const status = memberStatus(row, this.canRun);
			if (status === "success") {
				if (exploreOf(row)) explored++;
				else if (isCodemode(row)) called++;
				else ran++;
			} else if (status === "error" && row.result) {
				const exitCode = isShell(row) ? shellOutcome(getTextResult(row.result)).exitCode : undefined;
				if (exitCode !== undefined && exitCode !== 0) {
					nonzeroExits++;
					if (row === latest) latestExit = exitCode;
				} else failed++;
			}
		}
		let summary: string;
		if (called > 0 && explored + ran + called === rows.length) {
			summary = theme.fg("dim", `${rows.length} tool ${rows.length === 1 ? "call" : "calls"}`);
		} else if (rows.length > 1 && explored + ran === rows.length) {
			const commands = `${ran} ${ran === 1 ? "command" : "commands"}`;
			summary = theme.fg("dim", explored === 0 ? `Ran ${commands}` : ran === 0 ? "Explored files" : `Explored files · ran ${commands}`);
		} else {
			// Keep earlier failures visible even if the latest operation was unrelated.
			const count = rows.length > 1 ? `${rows.length} tool calls` : "";
			const errors = (nonzeroExits && rows.length > 1 ? theme.fg("dim", ` · ${nonzeroExits} nonzero ${nonzeroExits === 1 ? "exit" : "exits"}`) : "")
				+ (failed ? theme.fg("error", count ? ` · ${failed} failed` : "Failed · ") : "");
			const detail = `${label}${latestExit === undefined ? "" : ` (exit ${latestExit})`}`;
			summary = theme.fg("dim", count) + errors + theme.fg("dim", `${count ? " · " : ""}${detail}`);
		}
		return ["", this.fitCodexSummary(prefix + (focused ? highlightDisclosure(theme, stripTerminalSequences(summary)) : summary), width, theme, duration, focused)];
	}
}
