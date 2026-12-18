import { safeTerminalText, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { replaceTabs } from "../../../core/tools/render-utils.ts";
import { theme } from "../theme/theme.ts";
import { ToolGroup } from "./tool-group.ts";

function append(lines: string[], width: number, prefix: string, text: string): void {
	if (!text.includes("\n") && visibleWidth(prefix + text) <= width) {
		lines.push(prefix + text);
		return;
	}
	const indent = "    ";
	const wrapped = wrapTextWithAnsi(text, Math.max(1, width - 4));
	for (const [i, line] of wrapped.entries()) lines.push(truncateToWidth((i === 0 ? prefix : indent) + line, width));
}

export class CommandGroupComponent extends ToolGroup {
	get canJoin(): boolean {
		const { isPartial, result } = this.tools[0].getPresentationSnapshot();
		return !isPartial && !!result && !result.isError;
	}

	protected renderGroup(width: number): string[] {
		const lines = [""];
		const multiple = this.tools.length > 1;
		const muted = (text: string) => theme.fg("muted", text);
		const heading = (verb: string, failed = false) =>
			theme.fg(failed ? "error" : "muted", "• ") + theme.fg("toolTitle", theme.bold(verb));
		if (multiple) lines.push(truncateToWidth(`${heading("Ran")} ${this.tools.length} commands`, width));
		for (const [i, tool] of this.tools.entries()) {
			const { args, isPartial, result, toolName } = tool.getPresentationSnapshot();
			const failed = !!result?.isError;
			const info = tool.shellResult;
			const time = info?.time;
			const { exitCode } = (result?.details ?? {}) as { exitCode?: unknown };
			const verb = failed ? "Failed" : isPartial ? (tool.started ? "Running" : "Run") : "Ran";
			const prompt = toolName === "powershell" ? "PS>" : "$";
			const label = multiple ? muted(prompt) : heading(verb, failed);
			const { command: raw, timeout } = (args ?? {}) as { command?: unknown; timeout?: unknown };
			let status = "";
			if (typeof exitCode === "number" && exitCode) status += theme.fg("error", ` · exit ${exitCode}`);
			if (time && (isPartial || (result?.durationMs ?? 0) >= (this.expanded ? 100 : 1000)))
				status += muted(` · ${time}`);
			if ((isPartial || this.expanded) && typeof timeout === "number") status += muted(` · timeout ${timeout}s`);
			let command = typeof raw === "string" && raw ? replaceTabs(safeTerminalText(raw)) : "…";
			if (!this.expanded) {
				const budget = Math.max(width, 2 * (width - 4) - visibleWidth(label + status) - 1);
				const newline = command.indexOf("\n");
				if (newline >= 0) command = `${command.slice(0, newline)} …`;
				command = truncateToWidth(command, budget, "…");
			}
			append(lines, width, multiple ? (i === 0 ? "  └ " : "    ") : "", `${label} ${command}${status}`);
			const output = info?.output;
			if (output && (this.expanded || output !== "(no output)")) {
				const prefix = multiple ? "      " : "  └ ";
				const indent = " ".repeat(prefix.length);
				const available = Math.max(1, width - indent.length);
				let body = this.expanded ? wrapTextWithAnsi(output, available) : output.split("\n").filter((s) => s.trim());
				const limit = this.expanded ? body.length : failed ? 3 : 1;
				if (!this.expanded && failed && body.length < limit) {
					const wrapped = wrapTextWithAnsi(body.join("\n"), available);
					if (wrapped.length <= limit) body = wrapped;
				}
				const hidden = Math.max(0, body.length - limit);
				for (let j = hidden; j < body.length; j++) {
					const start = j === hidden ? prefix : indent;
					const text =
						(j === hidden && hidden ? muted("… ") : "") + theme.fg(failed ? "error" : "toolOutput", body[j]);
					lines.push(truncateToWidth(start + text, width, "…"));
				}
			}
			for (const warning of info?.warnings ?? []) append(lines, width, "    ", theme.fg("warning", warning));
		}
		return lines;
	}
}
