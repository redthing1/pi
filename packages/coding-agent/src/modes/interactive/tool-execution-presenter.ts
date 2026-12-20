import type { Container } from "@earendil-works/pi-tui";
import { editRenderers, localEditRenderers } from "../../core/tools/renderers/edit.ts";
import { CommandGroupComponent } from "./components/command-group.ts";
import { ExplorationGroupComponent } from "./components/exploration-group.ts";
import {
	explorationRenderers,
	isExplorationToolName,
	isExplorationToolSnapshot,
} from "./components/exploration-summary.ts";
import { ToolExecutionComponent, type ToolExecutionSnapshot } from "./components/tool-execution.ts";
import { ToolGroup } from "./components/tool-group.ts";

type ToolResult = Parameters<ToolExecutionComponent["updateResult"]>[0];

function groupType(tool: ToolExecutionComponent, compactExploration: boolean) {
	const snapshot = tool.getPresentationSnapshot();
	const { toolName } = snapshot;
	if (toolName !== "read" && snapshot.result?.content.some((block) => block.type === "image")) return;
	if (isExplorationToolName(toolName)) {
		return compactExploration && tool.usesRenderers(explorationRenderers[toolName])
			? ExplorationGroupComponent
			: undefined;
	}
	if ((toolName !== "bash" && toolName !== "powershell") || !tool.nativeShell) return;
	if (isExplorationToolSnapshot(snapshot)) return compactExploration ? ExplorationGroupComponent : undefined;
	return CommandGroupComponent;
}

interface ToolExecutionPresenterOptions {
	createComponent: (
		toolName: string,
		toolCallId: string,
		args: unknown,
		argsComplete: boolean,
	) => ToolExecutionComponent;
	toolsExpanded: () => boolean;
	compactExploration: boolean;
	inspect?: (tool: ToolExecutionComponent) => void;
}

export class ToolExecutionPresenter {
	private readonly container: Container;
	private readonly createComponent: ToolExecutionPresenterOptions["createComponent"];
	private readonly toolsExpanded: ToolExecutionPresenterOptions["toolsExpanded"];
	private readonly pending = new Map<string, ToolExecutionComponent>();
	private compactExploration: boolean;
	private readonly groups = new WeakMap<ToolExecutionComponent, ToolGroup>();
	private readonly inspect: ToolExecutionPresenterOptions["inspect"];

	constructor(container: Container, options: ToolExecutionPresenterOptions) {
		this.container = container;
		this.inspect = options.inspect;
		this.createComponent = options.createComponent;
		this.toolsExpanded = options.toolsExpanded;
		this.compactExploration = options.compactExploration;
	}

	setCompactExploration(enabled: boolean): void {
		this.compactExploration = enabled;
	}

	reset(): void {
		this.pending.clear();
	}

	track(toolName: string, toolCallId: string, args: unknown, argsComplete = false): ToolExecutionComponent {
		let component = this.pending.get(toolCallId);
		if (component) {
			component.updateArgs(args);
			if (argsComplete) {
				component.setArgsComplete();
				this.place(component);
			}
			return component;
		}

		component = this.createComponent(toolName, toolCallId, args, argsComplete);
		// A preview can finish loading after the result has settled and its group has been cached.
		component.onInvalidate = () => this.groups.get(component)?.refresh();
		this.pending.set(toolCallId, component);
		this.container.addChild(component);
		this.place(component, this.toolsExpanded());
		return component;
	}

	completePendingArguments(): void {
		for (const component of this.pending.values()) {
			component.setArgsComplete();
			this.place(component);
		}
	}

	start(toolName: string, toolCallId: string, args: unknown): void {
		this.track(toolName, toolCallId, args, true).markExecutionStarted();
	}

	update(toolCallId: string, result: ToolResult, isPartial: boolean): void {
		const component = this.pending.get(toolCallId);
		if (!component) return;
		component.updateResult(result, isPartial);
		if (!isPartial || !component.nativeShell) this.place(component);
	}

	finish(toolCallId: string, result: ToolResult): void {
		this.update(toolCallId, result, false);
		this.pending.delete(toolCallId);
	}

	failPending(message: string): void {
		for (const toolCallId of this.pending.keys()) {
			this.finish(toolCallId, {
				content: [{ type: "text", text: message }],
				isError: true,
			});
		}
	}

	setShowImages(show: boolean): void {
		for (const child of this.container.children)
			if (child instanceof ToolGroup || child instanceof ToolExecutionComponent) child.setShowImages(show);
	}

	setImageWidthCells(width: number): void {
		for (const child of this.container.children)
			if (child instanceof ToolGroup || child instanceof ToolExecutionComponent) child.setImageWidthCells(width);
	}

	private place(tool: ToolExecutionComponent, expanded = tool.isExpanded): void {
		const kind = groupType(tool, this.compactExploration);
		let current = this.groups.get(tool);
		const children = this.container.children;
		if (current && (!kind || !(current instanceof kind))) {
			// A pending search may finish as a custom result. Restore its position before regrouping.
			const index = children.indexOf(current);
			if (index < 0) return;
			children.splice(index, 1, ...current.tools);
			for (const member of current.tools) this.groups.delete(member);
			for (const member of current.tools) this.place(member, current.isExpanded);
			return;
		}
		if (!kind) {
			tool.setExpanded(expanded);
			return;
		}
		current?.refresh();
		if (current && current.tools[0] !== tool) return;
		let index = children.lastIndexOf(current ?? tool);
		if (index < 0) return;
		if (!current) {
			current = new kind(this.inspect);
			current.setExpanded(expanded);
			current.addTool(tool);
			this.groups.set(tool, current);
			children[index] = current;
		}
		// Either neighbour can already be complete when calls finish out of order.
		const before = children[index - 1];
		if (before instanceof kind && current.canMerge(before)) {
			this.merge(before, current);
			current = before;
			index--;
		}
		const after = children[index + 1];
		if (after instanceof kind && current.canMerge(after)) this.merge(current, after);
	}

	private merge(left: ToolGroup, right: ToolGroup): void {
		for (const member of right.tools) {
			left.addTool(member);
			this.groups.set(member, left);
		}
		this.container.removeChild(right);
	}

	inspectableTools(): ToolExecutionSnapshot[] {
		const tools: ToolExecutionSnapshot[] = [];
		for (const child of this.container.children) {
			if (child instanceof ToolGroup) {
				for (const tool of child.tools) tools.push(tool.getPresentationSnapshot());
			} else if (child instanceof ToolExecutionComponent) {
				const snapshot = child.getPresentationSnapshot();
				const edit =
					snapshot.toolName === "edit" &&
					(child.usesRenderers(editRenderers) || child.usesRenderers(localEditRenderers));
				if (edit || groupType(child, true)) tools.push(snapshot);
			}
		}
		return tools.filter((tool) => tool.result && !tool.isPartial).reverse();
	}
}
