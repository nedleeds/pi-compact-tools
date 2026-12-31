// Pi's syntax highlighter emits the pinned dark theme's text color explicitly on
// newer hosts. For snapshots, treat that foreground as the terminal default;
// keep syntax colors, diff backgrounds, and other styling intact.
export function normalizeSnapshotForeground(line: string): string {
	let foreground: "default" | "explicit-default" | "other" = "default";
	return line.replace(/\x1b\[(?:0|39|[39][0-7]|38;[0-9;]+)m/gu, (code) => {
		const previous = foreground;
		if (code === "\x1b[38;2;212;212;212m") {
			foreground = "explicit-default";
			return previous === "other" ? "\x1b[39m" : "";
		}
		foreground = code === "\x1b[39m" || code === "\x1b[0m" ? "default" : "other";
		return previous === "explicit-default" && code === "\x1b[39m" ? "" : code;
	});
}
