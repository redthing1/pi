import {
	type Component,
	Container,
	getCapabilities,
	Image,
	MouseRegion,
	Text,
	type TUI,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { ToolDefinition, ToolRenderContext, ToolRenderers } from "../../../core/extensions/types.ts";

/** What this component needs from a tool: how to draw it, without executing it. */
export type { ToolRenderers };

import { formatToolCallWithArgs, getTextOutput as getRenderedTextOutput } from "../../../core/tools/render-utils.ts";
import { ShellCall, ShellResult } from "../../../core/tools/renderers/bash.ts";
import { readRenderers } from "../../../core/tools/renderers/read.ts";
import { ensurePngTranscoder } from "../../../utils/image-convert.ts";
import { theme } from "../theme/theme.ts";
import { keyHint, keyText } from "./keybinding-hints.ts";

const FALLBACK_PREVIEW_LINES = 10;

export interface ToolExecutionOptions {
	showImages?: boolean;
	imageWidthCells?: number;
	outputPad?: number;
	argsComplete?: boolean;
}

export interface ToolExecutionResultSnapshot {
	content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
	isError: boolean;
	details?: unknown;
	structuredContent?: unknown;
	durationMs?: number;
}

export interface ToolExecutionSnapshot {
	toolName: string;
	toolCallId: string;
	args: unknown;
	result?: ToolExecutionResultSnapshot;
	isPartial: boolean;
	argsComplete: boolean;
}

export class ToolExecutionComponent extends Container {
	onInvalidate?: () => void;
	private contentHeight = 0;
	private framed?: { source: readonly string[]; width: number; lines: string[] };
	private callRendererComponent?: Component;
	private resultRendererComponent?: Component;
	private rendererState: any = {};
	private imageComponents: Image[] = [];
	/** Inputs of imageComponents, so updateDisplay can reuse images and keep their converted PNG data. */
	private imageSources: Array<{ data: string; mimeType: string; widthCells: number }> = [];
	private toolName: string;
	private toolCallId: string;
	private args: any;
	private expanded = false;
	private showImages: boolean;
	private imageWidthCells: number;
	private outputPad: number;
	private isPartial = true;
	private toolDefinition?: ToolRenderers;
	private ui: TUI;
	private cwd: string;
	private executionStarted = false;
	private argsComplete = false;
	/** `updateArgs()` ran since the last display update; the next render applies it. */
	private argsPending = false;
	private result?: ToolExecutionResultSnapshot;

	constructor(
		toolName: string,
		toolCallId: string,
		args: any,
		options: ToolExecutionOptions = {},
		toolDefinition: ToolRenderers | ToolDefinition<any, any, any> | undefined,
		ui: TUI,
		cwd: string,
	) {
		super();
		this.toolName = toolName;
		this.toolCallId = toolCallId;
		this.args = args;
		this.toolDefinition = toolDefinition;
		this.showImages = options.showImages ?? true;
		this.imageWidthCells = options.imageWidthCells ?? 60;
		this.argsComplete = options.argsComplete ?? false;
		this.outputPad = options.outputPad ?? 1;
		this.ui = ui;
		this.cwd = cwd;

		this.updateDisplay();
	}

	private getCallRenderer(): ToolDefinition<any, any>["renderCall"] | undefined {
		return this.toolDefinition?.renderCall;
	}

	private getResultRenderer(): ToolDefinition<any, any>["renderResult"] | undefined {
		return this.toolDefinition?.renderResult;
	}

	private get displayArgs() {
		// Image reads ignore line ranges. Keep the original call intact, including for custom renderers.
		if (
			this.toolName === "read" &&
			this.usesRenderers(readRenderers) &&
			this.result?.content.some((block) => block.type === "image")
		) {
			return { ...this.args, offset: undefined, limit: undefined };
		}
		return this.args;
	}

	private getRenderContext(lastComponent: Component | undefined): ToolRenderContext {
		return {
			args: this.displayArgs,
			toolCallId: this.toolCallId,
			invalidate: () => {
				this.invalidate();
				this.ui.requestRender();
			},
			lastComponent,
			state: this.rendererState,
			cwd: this.cwd,
			executionStarted: this.executionStarted,
			argsComplete: this.argsComplete,
			isPartial: this.isPartial,
			expanded: this.expanded,
			showImages: this.showImages,
			isError: this.result?.isError ?? false,
			durationMs: this.isPartial ? undefined : this.result?.durationMs,
			outputPad: this.outputPad,
			keyText,
			keyHint,
		};
	}

	private createCallFallback(): Component {
		return new Text(formatToolCallWithArgs(this.toolName, this.args, theme, this.expanded), 0, 0);
	}

	private createResultFallback(): Component | undefined {
		const output = this.getTextOutput();
		if (!output) {
			return undefined;
		}

		const lines = output.split("\n");
		const displayLines = this.expanded ? lines : lines.slice(0, FALLBACK_PREVIEW_LINES);
		const remaining = lines.length - displayLines.length;
		let text = displayLines.map((line) => theme.fg("toolOutput", line)).join("\n");
		if (remaining > 0) {
			text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
		}
		return new Text(text, 0, 0);
	}

	private toggleResult(event: TuiMouseEvent) {
		if (!this.result || event.type !== "click" || event.button !== "left") return undefined;
		this.setExpanded(!this.expanded);
		return { handled: true };
	}

	private createResultRegion(component: Component): MouseRegion {
		return new MouseRegion(component, (event) => this.toggleResult(event));
	}

	/**
	 * Show new partial arguments. Applied at the next render, so a call streaming many argument deltas between two
	 * frames runs its renderer once per frame, not once per delta (#9265).
	 */
	updateArgs(args: any): void {
		this.argsComplete = false;
		this.args = args;
		this.argsPending = true;
		this.ui.requestRender();
	}

	markExecutionStarted(): void {
		this.executionStarted = true;
		this.updateDisplay();
		this.ui.requestRender();
	}

	setArgsComplete(): void {
		this.argsComplete = true;
		this.updateDisplay();
		this.ui.requestRender();
	}

	updateResult(result: ToolExecutionResultSnapshot, isPartial = false): void {
		this.result = result;
		this.isPartial = isPartial;
		this.updateDisplay();
	}

	setExpanded(expanded: boolean): void {
		if (this.expanded === expanded) return;
		this.expanded = expanded;
		this.updateDisplay();
	}

	setOutputPad(outputPad: number): void {
		this.outputPad = outputPad;
		this.updateDisplay();
	}

	setShowImages(show: boolean): void {
		this.showImages = show;
		this.updateDisplay();
	}

	setImageWidthCells(width: number): void {
		this.imageWidthCells = Math.max(1, Math.floor(width));
		this.updateDisplay();
	}

	get nativeShell(): boolean {
		const outcome = this.result?.structuredContent;
		if (outcome !== undefined && (typeof outcome !== "object" || outcome === null || !("exit_code" in outcome)))
			return false;
		return this.callRendererComponent instanceof ShellCall && (!this.result || this.shellResult !== undefined);
	}

	get shellResult(): ShellResult | undefined {
		return this.resultRendererComponent instanceof ShellResult ? this.resultRendererComponent : undefined;
	}

	usesRenderers(renderers: ToolRenderers): boolean {
		return this.getCallRenderer() === renderers.renderCall && this.getResultRenderer() === renderers.renderResult;
	}

	get padding(): number {
		return this.outputPad;
	}

	get inlineImages(): readonly Image[] {
		return this.imageComponents;
	}

	get started(): boolean {
		return this.executionStarted;
	}

	getPresentationSnapshot(): ToolExecutionSnapshot {
		return {
			toolName: this.toolName,
			toolCallId: this.toolCallId,
			args: this.displayArgs,
			result: this.result,
			isPartial: this.isPartial,
			argsComplete: this.argsComplete,
		};
	}

	override invalidate(): void {
		super.invalidate();
		for (const image of this.imageComponents) image.invalidate();
		this.updateDisplay();
		this.onInvalidate?.();
	}

	private layout(width: number) {
		const self = this.toolDefinition?.renderShell === "self";
		const pad = self ? 0 : Math.min(this.outputPad, Math.floor((width - 1) / 2));
		const marker = !self && width - pad * 2 >= 3 ? 2 : 0;
		return { pad, marker, inner: width - pad * 2 - marker };
	}

	override render(width: number): readonly string[] {
		if (this.argsPending) this.updateDisplay();
		if (width < 1) return [];
		const { pad, marker, inner } = this.layout(width);
		const content = super.render(inner);
		this.contentHeight = content.length;
		if (this.framed?.source === content && this.framed.width === width) return this.framed.lines;

		const lines: string[] = [];
		if (content.length) {
			lines.push("");
			const status = this.isPartial
				? theme.fg("accent", "◦ ")
				: this.result?.isError
					? theme.fg("error", "✗ ")
					: theme.fg("muted", "• ");
			const first = " ".repeat(pad) + (marker ? status : "");
			const indent = " ".repeat(pad + marker);
			for (const [i, line] of content.entries()) lines.push((i ? indent : first) + line);
		}
		// Inline images cache their own lines and can change when the transcoder loads.
		for (const image of this.imageComponents) {
			lines.push("");
			for (const line of image.render(width)) lines.push(line);
		}
		if (!this.imageComponents.length) this.framed = { source: content, width, lines };
		return lines;
	}

	override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		if (event.y <= 0 || event.y > this.contentHeight) return undefined;
		const { pad, marker, inner } = this.layout(event.width);
		if (event.x < pad || event.x >= event.width - pad) return undefined;
		if (event.x < pad + marker) {
			if (!this.toggleResult(event)) return undefined;
			return {
				handled: true,
				target: {
					component: this,
					originX: event.screenX - event.x,
					originY: event.screenY - event.y,
					width: event.width,
					height: event.height,
				},
			};
		}
		return super.handleMouse({
			...event,
			x: event.x - pad - marker,
			y: event.y - 1,
			width: inner,
			height: this.contentHeight,
		});
	}

	private updateDisplay(): void {
		this.argsPending = false;
		this.framed = undefined;
		this.clear();

		const callRenderer = this.getCallRenderer();
		try {
			const context = this.getRenderContext(this.callRendererComponent);
			this.callRendererComponent = callRenderer?.(context.args, theme, context);
		} catch {
			this.callRendererComponent = undefined;
		}
		this.addChild(this.createResultRegion(this.callRendererComponent ?? this.createCallFallback()));

		if (this.result) {
			const resultRenderer = this.getResultRenderer();
			try {
				this.resultRendererComponent = resultRenderer?.(
					{ content: this.result.content as any, details: this.result.details },
					{ expanded: this.expanded, isPartial: this.isPartial },
					theme,
					this.getRenderContext(this.resultRendererComponent),
				);
			} catch {
				this.resultRendererComponent = undefined;
			}
			const result = this.resultRendererComponent ?? this.createResultFallback();
			if (result) this.addChild(this.createResultRegion(result));
		}

		const previousImages = this.imageComponents;
		const previousSources = this.imageSources;
		this.imageComponents = [];
		this.imageSources = [];

		if (this.result) {
			const imageBlocks = this.result.content.filter((c) => c.type === "image");
			const caps = getCapabilities();
			for (const img of imageBlocks) {
				if (caps.images && this.showImages && img.data && img.mimeType) {
					const source = { data: img.data, mimeType: img.mimeType, widthCells: this.imageWidthCells };
					const index = this.imageComponents.length;
					const previous = previousSources[index];
					const imageComponent =
						previous?.data === source.data &&
						previous.mimeType === source.mimeType &&
						previous.widthCells === source.widthCells
							? previousImages[index]
							: new Image(
									source.data,
									source.mimeType,
									{ fallbackColor: (s: string) => theme.fg("toolOutput", s) },
									{ maxWidthCells: source.widthCells },
								);
					if (source.mimeType !== "image/png") {
						ensurePngTranscoder(() => {
							this.invalidate();
							this.ui.requestRender();
						});
					}
					this.imageComponents.push(imageComponent);
					this.imageSources.push(source);
				}
			}
		}
	}

	private getTextOutput(): string {
		return getRenderedTextOutput(this.result, this.showImages);
	}
}
