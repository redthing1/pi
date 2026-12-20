import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { ToolExecutionComponent } from "./tool-execution.ts";

/** Consecutive calls keep their execution components, even when only their summaries are visible. */
export abstract class ToolGroup implements Component {
	protected abstract readonly canJoin: boolean;
	readonly tools: ToolExecutionComponent[] = [];
	protected expanded = false;
	private cached?: { width: number; lines: string[] };

	addTool(tool: ToolExecutionComponent): void {
		this.tools.push(tool);
		this.refresh();
	}

	get isExpanded(): boolean {
		return this.expanded;
	}

	canMerge(other: ToolGroup): boolean {
		return this.expanded === other.expanded && this.canJoin && other.canJoin;
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.refresh();
	}

	setShowImages(show: boolean): void {
		for (const tool of this.tools) tool.setShowImages(show);
		this.refresh();
	}

	setImageWidthCells(width: number): void {
		for (const tool of this.tools) tool.setImageWidthCells(width);
		this.refresh();
	}

	setOutputPad(pad: number): void {
		for (const tool of this.tools) tool.setOutputPad(pad);
		this.refresh();
	}

	refresh(): void {
		this.cached = undefined;
	}

	invalidate(): void {
		for (const tool of this.tools) tool.invalidate();
		this.refresh();
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left" || event.y < 1) return;
		this.setExpanded(!this.expanded);
		return { handled: true };
	}

	render(width: number): string[] {
		if (width <= 0 || this.tools.length === 0) return [];
		if (this.cached?.width === width) return this.cached.lines;
		const pad = Math.min(this.tools[0].padding, Math.floor((width - 1) / 2));
		const lines = this.renderGroup(width - pad * 2);
		if (pad) {
			const indent = " ".repeat(pad);
			for (let i = 1; i < lines.length; i++) lines[i] = indent + lines[i];
		}
		if (this.tools.every((tool) => !tool.getPresentationSnapshot().isPartial)) this.cached = { width, lines };
		return lines;
	}

	protected abstract renderGroup(width: number): string[];
}
