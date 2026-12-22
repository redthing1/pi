import { pathToFileURL } from "node:url";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import {
	type Component,
	getCapabilities,
	getImageDimensions,
	hyperlink,
	imageFallback,
	safeTerminalLabel,
	safeTerminalText,
	sliceByColumn,
	Text,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../utils/ansi.ts";
import { resolvePath, shortenHomePath } from "../../utils/paths.ts";
import { sanitizeBinaryOutput } from "../../utils/shell.ts";
import type { ToolRenderContext } from "../extensions/types.ts";

export function shortenPath(path: unknown): string {
	if (typeof path !== "string") return "";
	return safeTerminalLabel(shortenHomePath(path));
}

/** Keep the tool or path prefix and the distinguishing filename or arguments. */
export function fitLabel(text: string, width: number): string {
	const columns = visibleWidth(text);
	if (columns <= width) return text;
	if (width < 8) return truncateToWidth(text, width, "…");
	// Prefer whole directory names when there is room for both ends of a path.
	const first = text.search(/[/\\]/);
	if (first >= 0) {
		const prefix = text.slice(0, first + 1);
		const room = width - visibleWidth(prefix) - 1;
		if (room >= width / 2) {
			const tail = sliceByColumn(text, columns - room, room, true);
			const slash = tail.search(/[/\\]/);
			if (slash >= 0) return `${prefix}…${tail.slice(slash)}`;
		}
	}
	const start = Math.floor(width / 3);
	const end = width - start - 1;
	return `${sliceByColumn(text, 0, start, true)}…${sliceByColumn(text, columns - end, end, true)}`;
}

export function linkPath(styledText: string, rawPath: string, cwd: string): string {
	if (!getCapabilities().hyperlinks) return styledText;
	const absolutePath = resolvePath(rawPath, cwd);
	return hyperlink(styledText, pathToFileURL(absolutePath).href);
}

export function str(value: unknown): string | null {
	if (typeof value === "string") return value;
	if (value == null) return "";
	return null;
}

interface CommandLayout {
	label: string;
	expanded: boolean;
	status?: string;
	prefix?: string;
	indent?: number;
}

/** Keep the status with a folded command, even when it needs a second row. */
export function formatCommandLines(command: string, width: number, layout: CommandLayout): string[] {
	const { label, expanded, status = "", prefix = "", indent = 4 } = layout;
	const pad = " ".repeat(indent);
	const room = Math.max(1, width - indent);
	let text = replaceTabs(safeTerminalText(command || "…"));
	if (!expanded) {
		const newline = text.indexOf("\n");
		if (newline >= 0) text = `${text.slice(0, newline)} …`;
		text = truncateToWidth(text, 2 * width, "…");
	}
	const line = `${label} ${text}${status}`;
	if (!line.includes("\n") && visibleWidth(prefix + line) <= width) return [prefix + line];
	const tailRoom = room - visibleWidth(status);
	if (!expanded && tailRoom > 0 && visibleWidth(label) <= room) {
		const [first, second, ...rest] = wrapTextWithAnsi(`${label} ${text}`, room);
		if (!second || visibleWidth(text) <= tailRoom)
			return [prefix + label.trimEnd(), pad + truncateToWidth(text, tailRoom, "…") + status];
		const tail = rest.length ? `${second.trimEnd()}…` : second;
		return [prefix + first, pad + truncateToWidth(tail, tailRoom, "…") + status];
	}
	return wrapTextWithAnsi(line, room).map((part, i) => truncateToWidth((i === 0 ? prefix : pad) + part, width));
}

/** Keep a shell command readable, with continuations aligned after its prompt. */
export function renderShellCommand(command: string, prompt: string, theme: Theme): Component {
	const prefix = `${theme.fg("toolTitle", theme.bold(prompt))} `;
	const text = new Text(theme.fg("text", safeTerminalText(command)), 0, 0);
	return {
		invalidate: () => text.invalidate(),
		render(width) {
			const indent = Math.min(visibleWidth(prefix), Math.max(0, width - 1));
			return text
				.render(Math.max(1, width - indent))
				.map((line, index) => truncateToWidth(`${index === 0 ? prefix : " ".repeat(indent)}${line}`, width));
		},
	};
}

function parseLineNumber(value: unknown): number | undefined {
	if (typeof value === "string" && value.trim() !== "") value = Number(value);
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Format finite numbers or numeric strings as a read line range, omitting malformed ranges. */
export function formatReadLineRange(offset: unknown, limit: unknown): string {
	// Strict schemas represent omitted optional arguments as null.
	if (offset == null && limit == null) return "";
	const start = offset == null ? 1 : parseLineNumber(offset);
	if (start === undefined) return "";
	if (limit == null) return `:${start}`;
	const count = parseLineNumber(limit);
	if (count === undefined) return "";
	const end = start + count - 1;
	return `:${start}${end ? `-${end}` : ""}`;
}

export function replaceTabs(text: string): string {
	return text.replace(/\t/g, "   ");
}

export function normalizeDisplayText(text: string): string {
	return safeTerminalText(text.replace(/\r/g, ""));
}

export function getTextOutput(
	result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> } | undefined,
	showImages: boolean,
): string {
	if (!result) return "";

	const textBlocks = result.content.filter((c) => c.type === "text");
	const imageBlocks = result.content.filter((c) => c.type === "image");

	let output = textBlocks
		.map((c) => safeTerminalText(sanitizeBinaryOutput(stripAnsi(c.text || "")).replace(/\r/g, "")))
		.join("\n");

	const caps = getCapabilities();
	if (imageBlocks.length > 0 && (!caps.images || !showImages)) {
		const imageIndicators = imageBlocks
			.map((img) => {
				const mimeType = img.mimeType ?? "image/unknown";
				const dims =
					img.data && img.mimeType ? (getImageDimensions(img.data, img.mimeType) ?? undefined) : undefined;
				return imageFallback(mimeType, dims);
			})
			.join("\n");
		output = output ? `${output}\n${imageIndicators}` : imageIndicators;
	}

	return output;
}

export type ToolRenderResultLike<TDetails> = {
	content: (TextContent | ImageContent)[];
	details: TDetails;
};

const COLLAPSED_ARGS_CHARS = 100;

/**
 * Generic tool call header: the title followed by the arguments. Collapsed, they are `key=value`
 * pairs on the title line, cut to {@link COLLAPSED_ARGS_CHARS}. Expanded, each is a `key: value`
 * line below the title, with strings shown raw and continuation lines indented.
 */
export function formatToolCallWithArgs(title: string, args: unknown, theme: Theme, expanded: boolean): string {
	const header = theme.fg("toolTitle", theme.bold(safeTerminalLabel(title)));
	if (args == null) return header;
	const entries =
		typeof args === "object" && !Array.isArray(args)
			? Object.entries(args)
			: ([["args", args]] as [string, unknown][]);
	if (entries.length === 0) return header;
	if (expanded) {
		const lines = entries.map(([key, value]) => {
			const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
			return `  ${safeTerminalLabel(key)}: ${replaceTabs(safeTerminalText(text)).split("\n").join("\n    ")}`;
		});
		return `${header}\n${theme.fg("muted", lines.join("\n"))}`;
	}
	const pairs = entries.map(([key, value]) => `${key}=${JSON.stringify(value) ?? String(value)}`).join(" ");
	const preview = safeTerminalLabel(
		pairs.length > COLLAPSED_ARGS_CHARS ? `${pairs.slice(0, COLLAPSED_ARGS_CHARS - 3)}...` : pairs,
	);
	return `${header} ${theme.fg("muted", preview)}`;
}

/** Duration as `4.2s` below a minute, then `1m 30s` and `2h 3m 4s`. */
export function formatToolDuration(ms: number): string {
	const seconds = ms / 1000;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;

	const totalSeconds = Math.floor(seconds);
	const minutes = Math.floor(totalSeconds / 60);
	const remainder = totalSeconds % 60;
	if (minutes < 60) return `${minutes}m ${remainder}s`;

	return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
}

/** Renderer state of {@link startToolTimer} and {@link toolTimerText}, kept in `ToolRenderContext.state`. */
interface ToolTimerState {
	startedAt?: number;
	endedAt?: number;
	interval?: ReturnType<typeof setInterval>;
}

/** Start the row's clock once execution starts. Call from `renderCall`. */
export function startToolTimer(context: ToolRenderContext<ToolTimerState>): void {
	const state = context.state;
	if (context.executionStarted && state.startedAt === undefined) {
		state.startedAt = Date.now();
		state.endedAt = undefined;
	}
}

/**
 * The row's timing line, from `renderResult`: `Elapsed 4.2s` while the result is partial, redrawn
 * every second, and `Took 4.2s` once it is final. Undefined when the row has no start time and no
 * recorded duration.
 */
export function toolTimerText(context: ToolRenderContext<ToolTimerState>, isPartial: boolean): string | undefined {
	const state = context.state;
	if (state.startedAt !== undefined && isPartial && !state.interval) {
		state.interval = setInterval(() => context.invalidate(), 1000);
	}
	if (!isPartial || context.isError) {
		state.endedAt ??= Date.now();
		if (state.interval) {
			clearInterval(state.interval);
			state.interval = undefined;
		}
	}
	// A final result's recorded duration wins: it is monotonic and survives reloads. The renderer's own clock is the
	// fallback for live progress and for results stored without one.
	if (!isPartial && context.durationMs !== undefined) return `Took ${formatToolDuration(context.durationMs)}`;
	if (state.startedAt === undefined) return undefined;
	const endTime = state.endedAt ?? Date.now();
	return `${isPartial ? "Elapsed" : "Took"} ${formatToolDuration(endTime - state.startedAt)}`;
}

export function invalidArgText(theme: Theme): string {
	return theme.fg("error", "[invalid arg]");
}

export function renderToolPath(
	rawPath: string | null,
	theme: Theme,
	cwd: string | undefined,
	options?: { emptyFallback?: string; maxWidth?: number },
): string {
	if (rawPath === null) return invalidArgText(theme);
	const value = rawPath || options?.emptyFallback;
	if (!value) return theme.fg("toolOutput", "...");
	const path = shortenPath(value);
	const label = theme.fg("accent", options?.maxWidth === undefined ? path : fitLabel(path, options.maxWidth));
	return cwd === undefined ? label : linkPath(label, value, cwd);
}
