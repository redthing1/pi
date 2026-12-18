/**
 * Presentation for the shell tools.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `bash.ts` spreads these into the shell
 * tool definition, so the tool's public shape is unchanged.
 */

import { Box, Spacer, safeTerminalText, Text } from "@earendil-works/pi-tui";
import { keyHint } from "../../../modes/interactive/components/keybinding-hints.ts";
import { VisualLinePreview } from "../../../modes/interactive/components/visual-truncate.ts";
import { theme } from "../../../modes/interactive/theme/theme.ts";
import type { ToolRenderers, ToolRenderResultOptions } from "../../extensions/types.ts";
import type { BashToolDetails } from "../bash.ts";
import {
	getTextOutput,
	invalidArgText,
	renderShellCommand,
	replaceTabs,
	startToolTimer,
	str,
	toolTimerText,
} from "../render-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize } from "../truncate.ts";

const BASH_PREVIEW_LINES = 5;
export const BASH_UPDATE_THROTTLE_MS = 100;

// A decorator may replace either slot (e.g. with a background job receipt).
// Only native pairs can also be presented as compact shell commands.
export class ShellCall extends Box {}

export class ShellResult extends Box {
	output = "";
	warnings: string[] = [];
	time = "";
}

function rebuildBashResultRenderComponent(
	component: ShellResult,
	result: {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: BashToolDetails;
	},
	options: ToolRenderResultOptions,
	showImages: boolean,
	timerText: string | undefined,
	isError: boolean,
): void {
	component.clear();

	const exitCode = result.details?.exitCode;
	const content = exitCode ? result.content.slice(0, 1) : result.content;
	let output = getTextOutput({ content }, showImages).trim();
	const truncation = result.details?.truncation;
	const fullOutputPath = result.details?.fullOutputPath;
	const fullOutputError = result.details?.fullOutputError;
	// The model's footer names the file or why it could not be saved; the warning below says the same.
	const footerMarker = fullOutputPath ?? fullOutputError;
	if (!options.isPartial && truncation?.truncated && footerMarker && output.endsWith("]")) {
		const footerStart = output.lastIndexOf("\n\n[");
		if (footerStart !== -1 && output.slice(footerStart).includes(footerMarker)) {
			output = output.slice(0, footerStart).trimEnd();
		}
	}

	component.output = replaceTabs(output);
	component.warnings = [];
	component.time = timerText?.replace(/^(?:Took|Elapsed) /, "") ?? "";
	if (output) {
		const styledOutput = output
			.split("\n")
			.map((line) => theme.fg("text", line))
			.join("\n");
		const body = new Box(2, 0);
		component.addChild(body);

		if (options.expanded) {
			body.addChild(new Text(styledOutput, 0, 0));
		} else {
			body.addChild(
				new VisualLinePreview({
					text: styledOutput,
					maxVisualLines: BASH_PREVIEW_LINES,
					keep: "end",
					formatHint: (hidden) =>
						theme.fg("muted", `… ${hidden} earlier lines · `) + keyHint("app.tools.expand", "to expand"),
				}),
			);
		}
	}

	if (truncation?.truncated || fullOutputPath || fullOutputError) {
		const warnings = component.warnings;
		if (fullOutputPath) {
			warnings.push(`full output: ${safeTerminalText(fullOutputPath)}`);
		} else if (fullOutputError) {
			warnings.push(`Could not save the full output: ${safeTerminalText(fullOutputError)}`);
		}
		if (truncation?.truncated) {
			if (truncation.truncatedBy === "lines") {
				warnings.push(`truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines`);
			} else {
				warnings.push(
					`truncated: ${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)`,
				);
			}
		}
		component.addChild(new Text(theme.fg("muted", warnings.join(" · ")), 2, 0));
	}

	const outcome = options.isPartial ? "" : isError ? theme.fg("error", "✗") : theme.fg("success", "✓");
	if (timerText || outcome) {
		const time = timerText
			? theme.fg(isError ? "error" : "muted", timerText.replace(/^Took /, "").toLowerCase())
			: "";
		const exit = exitCode ? theme.fg("muted", ` · exit ${exitCode}`) : "";
		component.addChild(new Text([outcome, time].filter(Boolean).join(" ") + exit, 2, 0));
	}
	component.addChild(new Spacer(1));
}

/** Shell renderers are shared by bash and powershell, which differ only in the prompt they display. */
export function createShellRenderers(prompt: string): ToolRenderers {
	return {
		renderShell: "self",
		renderCall(rawArgs, theme, context) {
			const args = rawArgs as { command?: unknown; timeout?: unknown } | undefined;
			startToolTimer(context);
			const component = new ShellCall(context.outputPad, 0, (line) => theme.bg("toolPendingBg", line));
			component.addChild(new Spacer(1));
			const command = str(args?.command);
			component.addChild(
				command === null
					? new Text(invalidArgText(theme), 0, 0)
					: renderShellCommand(command || "…", prompt, theme),
			);
			if (context.isPartial && args?.timeout)
				component.addChild(
					new Text(
						theme.fg(
							"muted",
							`timeout ${typeof args.timeout === "number" && Number.isFinite(args.timeout) ? args.timeout : "[invalid arg]"}s`,
						),
						2,
						0,
					),
				);
			return component;
		},
		renderResult(result, options, _theme, context) {
			const timerText = toolTimerText(context, options.isPartial);
			const component =
				context.lastComponent instanceof ShellResult
					? context.lastComponent
					: new ShellResult(0, 0, (line) => theme.bg("toolPendingBg", line));
			component.setPaddingX(context.outputPad);
			rebuildBashResultRenderComponent(
				component,
				result as any,
				options,
				context.showImages,
				timerText,
				context.isError,
			);
			component.invalidate();
			return component;
		},
	};
}
