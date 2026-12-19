import { safeTerminalLabel, truncateToWidth } from "@earendil-works/pi-tui";
import { formatReadLineRange, invalidArgText, shortenPath, str } from "../../../core/tools/render-utils.ts";
import { findRenderers, grepRenderers, lsRenderers, readRenderers } from "../../../core/tools/renderers/index.ts";
import { theme } from "../theme/theme.ts";
import { formatBashExplorationSummary, parseReadonlyShellExploration } from "./shell-exploration-summary.ts";
import type { ToolExecutionSnapshot } from "./tool-execution.ts";

export const explorationRenderers = { read: readRenderers, grep: grepRenderers, find: findRenderers, ls: lsRenderers };

type ObjectArgs = Record<string, unknown>;

export function isExplorationToolName(toolName: string): toolName is keyof typeof explorationRenderers {
	return Object.hasOwn(explorationRenderers, toolName);
}

export function isExplorationToolSnapshot(snapshot: ToolExecutionSnapshot): boolean {
	if (isExplorationToolName(snapshot.toolName)) return true;
	if (snapshot.toolName !== "bash" || snapshot.result?.isError) return false;
	if (!snapshot.argsComplete && (!snapshot.result || snapshot.isPartial)) return false;
	return parseReadonlyShellExploration(str(objectArgs(snapshot.args)?.command) ?? "") !== undefined;
}

export function formatExplorationHeader(snapshots: ToolExecutionSnapshot[], width: number): string {
	const hasActiveTool = snapshots.some((snapshot) => !snapshot.result || snapshot.isPartial);
	const hasError = snapshots.some((snapshot) => snapshot.result?.isError);
	const bullet = hasError ? theme.fg("error", "•") : theme.fg("muted", "•");
	const label = hasActiveTool ? "Exploring" : "Explored";
	return truncateToWidth(`${bullet} ${theme.fg("toolTitle", theme.bold(label))}`, width);
}

/** Add parent directories only while distinct reads would have the same label. */
function compactReadLabels(paths: (string | null)[]): Map<string, string> {
	const pending = new Map<string, string[]>();
	for (const path of paths) {
		if (path) pending.set(path, path.replace(/\\/g, "/").replace(/\/+$/g, "").split("/"));
	}
	const labels = new Map<string, string>();
	for (let depth = 1; pending.size; depth++) {
		const groups = Map.groupBy(pending, ([, parts]) => parts.slice(-depth).join("/"));
		for (const [suffix, matches] of groups) {
			for (const [path, parts] of matches) {
				if (matches.length > 1 && depth < parts.length) continue;
				labels.set(path, matches.length > 1 || !suffix ? path : suffix);
				pending.delete(path);
			}
		}
	}
	return labels;
}

export function formatExplorationRows(snapshots: ToolExecutionSnapshot[], expanded = false): string[] {
	const shells = snapshots.map((snapshot) =>
		snapshot.toolName === "bash" && !expanded ? formatBashToolSummary(snapshot) : undefined,
	);
	const paths = snapshots.map((snapshot, i) => {
		if (snapshot.toolName !== "read") return shells[i]?.readPath ?? null;
		const args = objectArgs(snapshot.args);
		return str(args?.file_path ?? args?.path);
	});
	const labels = expanded ? undefined : compactReadLabels(paths);
	return snapshots.map((snapshot, i) => {
		const path = paths[i];
		let row: string;
		if (snapshot.toolName === "read" || (path && !expanded)) {
			row = formatReadLabel(snapshot, path && (labels?.get(path) ?? path));
			if (snapshot.toolName === "bash") row = `${formatAction("Read")} ${row}`;
		} else row = shells[i]?.row ?? formatNonReadSummary(snapshot, expanded);
		const info = details(snapshot);
		if (expanded && snapshot.toolName !== "read") {
			const args = objectArgs(snapshot.args);
			const options = ["ignoreCase", "literal", "context", "limit", "timeout"].flatMap((key) => {
				const value = args?.[key];
				return value === true ? [key] : typeof value === "number" ? [`${key}=${value}`] : [];
			});
			if (options.length) row += theme.fg("muted", ` · ${options.join(" ")}`);
		}
		if (objectArgs(info?.truncation)?.truncated || info?.linesTruncated) row += theme.fg("warning", " · truncated");
		if (info?.fullOutputError) row += theme.fg("warning", " · full output unavailable");
		if (expanded && typeof info?.fullOutputPath === "string")
			row += theme.fg("muted", ` · ${safeTerminalLabel(info.fullOutputPath)}`);
		if (typeof info?.imageUnsupportedByModel === "string")
			row += theme.fg("warning", ` · ${safeTerminalLabel(info.imageUnsupportedByModel)} cannot view images`);
		if (snapshot.result?.isError) {
			const diagnostic = textOutput(snapshot).trim().split("\n", 1)[0];
			if (diagnostic) row += theme.fg("error", ` · ${truncateToWidth(safeTerminalLabel(diagnostic), 120)}`);
		}
		return row;
	});
}

function formatNonReadSummary(snapshot: ToolExecutionSnapshot, expanded: boolean): string {
	switch (snapshot.toolName) {
		case "grep":
			return formatGrepSummary(snapshot, expanded);
		case "find":
			return formatFindSummary(snapshot, expanded);
		case "ls":
			return formatLsSummary(snapshot, expanded);
		case "bash":
			return (
				formatAction("$") +
				" " +
				safeTerminalLabel(argString(objectArgs(snapshot.args), "command") ?? "") +
				formatStatusSuffix(snapshot)
			);
		default:
			return `${formatAction(snapshot.toolName)}${formatStatusSuffix(snapshot)}`;
	}
}

function formatBashToolSummary(snapshot: ToolExecutionSnapshot) {
	const args = objectArgs(snapshot.args);
	const command = argString(args, "command");
	if (!command) return undefined;
	return formatBashExplorationSummary({
		command,
		output: textOutput(snapshot),
		status: snapshot.result ? (snapshot.result.isError ? "error" : "complete") : "running",
	});
}

function formatGrepSummary(snapshot: ToolExecutionSnapshot, expanded: boolean): string {
	const args = objectArgs(snapshot.args);
	const pattern = argString(args, "pattern");
	const path = argString(args, "path");
	const glob = argString(args, "glob");
	let text =
		`${formatAction("Search")} ` +
		(pattern === null ? invalidArgText(theme) : theme.fg("accent", safeTerminalLabel(`/${pattern || ""}/`))) +
		theme.fg("toolOutput", ` in ${formatPath(path, ".", expanded)}`);
	if (glob) {
		text += theme.fg("toolOutput", ` (${safeTerminalLabel(glob)})`);
	}

	const matchLimit = numberDetail(snapshot, "matchLimitReached");
	if (matchLimit !== undefined) {
		text += theme.fg("warning", ` limit ${matchLimit}`);
	}
	if (textOutput(snapshot).trim() === "No matches found") {
		text += theme.fg("muted", " no matches");
	}
	return text + formatStatusSuffix(snapshot);
}

function formatFindSummary(snapshot: ToolExecutionSnapshot, expanded: boolean): string {
	const args = objectArgs(snapshot.args);
	const pattern = argString(args, "pattern");
	const path = argString(args, "path");
	let text =
		`${formatAction("Find")} ` +
		(pattern === null ? invalidArgText(theme) : theme.fg("accent", safeTerminalLabel(pattern || ""))) +
		theme.fg("toolOutput", ` in ${formatPath(path, ".", expanded)}`);

	const resultLimit = numberDetail(snapshot, "resultLimitReached");
	if (resultLimit !== undefined) {
		text += theme.fg("warning", ` limit ${resultLimit}`);
	}
	if (textOutput(snapshot).trim() === "No files found matching pattern") {
		text += theme.fg("muted", " no files");
	}
	return text + formatStatusSuffix(snapshot);
}

function formatLsSummary(snapshot: ToolExecutionSnapshot, expanded: boolean): string {
	const args = objectArgs(snapshot.args);
	const path = argString(args, "path");
	let text = `${formatAction("List")} ${formatPath(path, ".", expanded)}`;

	const entryLimit = numberDetail(snapshot, "entryLimitReached");
	if (entryLimit !== undefined) {
		text += theme.fg("warning", ` limit ${entryLimit}`);
	}
	if (textOutput(snapshot).trim() === "(empty directory)") {
		text += theme.fg("muted", " empty");
	}
	return text + formatStatusSuffix(snapshot);
}

function formatReadLabel(snapshot: ToolExecutionSnapshot, path: string | null): string {
	const args = objectArgs(snapshot.args);
	let label = path === null ? invalidArgText(theme) : theme.fg("accent", safeTerminalLabel(path || "..."));

	const range = formatReadLineRange(args?.offset, args?.limit);
	if (range) label += theme.fg("warning", range);

	return label + formatStatusSuffix(snapshot);
}

function formatStatusSuffix(snapshot: ToolExecutionSnapshot): string {
	if (snapshot.result?.isError) {
		return theme.fg("error", " failed");
	}
	return "";
}

function formatAction(action: string): string {
	return theme.fg("toolTitle", theme.bold(action));
}

function formatPath(value: string | null, fallback: string, expanded: boolean): string {
	if (value === null) return invalidArgText(theme);
	return theme.fg("accent", formatDisplayPath(value || fallback, fallback, expanded));
}

function formatDisplayPath(value: string | undefined, fallback: string, expanded: boolean): string {
	return safeTerminalLabel(expanded ? value || fallback : basename(value || fallback));
}

function basename(value: string): string {
	const shortened = shortenPath(value);
	const normalized = shortened.replace(/\\/g, "/").replace(/\/+$/g, "");
	const label = normalized.split("/").filter(Boolean).pop();
	return label ?? (shortened || value || "...");
}

function objectArgs(args: unknown): ObjectArgs | undefined {
	if (typeof args !== "object" || args === null || Array.isArray(args)) return undefined;
	return args as ObjectArgs;
}

function argString(args: ObjectArgs | undefined, key: string): string | null {
	return str(args?.[key]);
}

function details(snapshot: ToolExecutionSnapshot): ObjectArgs | undefined {
	const value = snapshot.result?.details;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as ObjectArgs;
}

function numberDetail(snapshot: ToolExecutionSnapshot, key: string): number | undefined {
	const value = details(snapshot)?.[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function textOutput(snapshot: ToolExecutionSnapshot): string {
	const content = snapshot.result?.content ?? [];
	return content
		.filter((content) => content.type === "text")
		.map((content) => content.text ?? "")
		.join("\n");
}
