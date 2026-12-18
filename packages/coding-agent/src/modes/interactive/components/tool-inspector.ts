import {
	type Component,
	getKeybindings,
	SelectList,
	safeTerminalLabel,
	Text,
	type TuiMouseEvent,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { fitLabel, formatReadLineRange, getTextOutput, str } from "../../../core/tools/render-utils.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";
import { DiffView } from "./diff.ts";
import { keyText } from "./keybinding-hints.ts";
import type { ToolExecutionSnapshot } from "./tool-execution.ts";

function label({ toolName, args: raw, result }: ToolExecutionSnapshot): string {
	const args = raw as Record<string, unknown> | undefined;
	const path = str(args?.file_path ?? args?.path);
	const target = str(args?.command) || [str(args?.pattern), path].filter(Boolean).join(" ");
	const range = toolName === "read" ? formatReadLineRange(args?.offset, args?.limit) : "";
	return safeTerminalLabel(`${toolName} ${target}${range}${result?.isError ? " · failed" : ""}`.trimEnd());
}

/** Inspect retained results without changing scrollback or accessing the workspace. */
export class ToolInspector implements Component {
	readonly capturesViewportInput = true;
	private readonly close: () => void;
	private readonly height: () => number;
	private readonly tools: ToolExecutionSnapshot[];
	private list?: SelectList;
	private visible = 0;
	private body?: Component;
	private title = "Tool results";
	private top = 0;
	private page = 1;

	constructor(tools: ToolExecutionSnapshot[], height: () => number, close: () => void) {
		this.close = close;
		this.height = height;
		this.tools = tools;
		if (tools.length === 1) this.open(tools[0]);
	}

	private selector(): SelectList {
		const visible = Math.max(1, Math.min(10, this.height() - 3));
		if (this.list && this.visible === visible) return this.list;
		const selected = this.list?.getSelectedItem();
		this.visible = visible;
		this.list = new SelectList(
			this.tools.map((tool, i) => ({ label: label(tool), value: String(i) })),
			visible,
			getSelectListTheme(),
			{ truncatePrimary: ({ text, maxWidth }) => fitLabel(text, maxWidth) },
		);
		if (selected) this.list.setSelectedIndex(Number(selected.value));
		this.list.onSelect = (item) => this.open(this.tools[Number(item.value)]);
		return this.list;
	}

	private open(tool: ToolExecutionSnapshot): void {
		this.title = label(tool);
		const details = tool.result?.details;
		this.body =
			tool.toolName === "edit" &&
			!tool.result?.isError &&
			details &&
			typeof details === "object" &&
			"diff" in details &&
			typeof details.diff === "string" &&
			details.diff
				? new DiffView(details.diff)
				: new Text(getTextOutput(tool.result, false).trimEnd() || "(no output)", 0, 0);
		this.top = 0;
	}

	invalidate(): void {
		this.body?.invalidate();
		this.list?.invalidate();
	}

	handleInput(data: string): void {
		const kb = getKeybindings();
		if (kb.matches(data, "app.tools.inspect") || kb.matches(data, "tui.select.cancel")) {
			this.close();
			return;
		}
		if (!this.body) {
			this.selector().handleInput(data);
			return;
		}
		if (kb.matches(data, "tui.select.up")) this.top--;
		if (kb.matches(data, "tui.select.down")) this.top++;
		if (kb.matches(data, "tui.select.pageUp")) this.top -= this.page;
		if (kb.matches(data, "tui.select.pageDown")) this.top += this.page;
	}

	handleMouse(event: TuiMouseEvent) {
		if (!this.body) return this.selector().handleMouse({ ...event, y: event.y - 1, x: event.x - 1 });
		if (event.type === "wheel" && event.wheelDelta) {
			this.top += event.wheelDelta;
			return { handled: true };
		}
		return undefined;
	}

	render(width: number): string[] {
		if (width <= 0) return [];
		const inner = Math.max(1, width - 2);
		this.page = Math.max(1, this.height() - 2);
		const lines = this.body?.render(inner) ?? this.selector().render(inner);

		this.top = Math.max(0, Math.min(this.top, lines.length - this.page));
		const end = Math.min(lines.length, this.top + this.page);
		const hint = this.body ? `${this.top + 1}–${end} / ${lines.length}` : `${keyText("tui.select.confirm")} inspect`;
		const frame = (text: string) => theme.bg("toolPendingBg", truncateToWidth(` ${text}`, width, "…", true));
		return [
			frame(theme.fg("accent", theme.bold(fitLabel(this.title, inner)))),
			...lines.slice(this.top, end).map(frame),
			frame(theme.fg("muted", `${hint} · ${keyText("tui.select.cancel")} close`)),
		];
	}
}
