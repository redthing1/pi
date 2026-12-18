import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { theme } from "../theme/theme.ts";
import { renderCompactExplorationRow } from "./compact-exploration-render.ts";
import { formatExplorationHeader, formatExplorationRows } from "./exploration-summary.ts";
import type { ToolExecutionComponent } from "./tool-execution.ts";
import { ToolGroup } from "./tool-group.ts";

export { isExplorationToolName, isExplorationToolSnapshot } from "./exploration-summary.ts";

export class ExplorationGroupComponent extends ToolGroup {
	readonly canJoin = true;
	private readonly inspect?: (tool: ToolExecutionComponent) => void;
	private targets: { y: number; end: number; x: number; tool: ToolExecutionComponent }[] = [];

	constructor(inspect?: (tool: ToolExecutionComponent) => void) {
		super();
		this.inspect = inspect;
	}

	hasTool(toolCallId: string): boolean {
		return this.tools.some((tool) => tool.getPresentationSnapshot().toolCallId === toolCallId);
	}

	override handleMouse(event: TuiMouseEvent) {
		if (event.type === "click" && event.button === "left" && this.inspect && event.y > 1) {
			const target = this.targets.findLast(
				(t) => event.y >= t.y && event.y < t.end && (event.y !== t.y || event.x >= t.x + t.tool.padding),
			);
			if (target) {
				this.inspect(target.tool);
				return { handled: true };
			}
		}
		return super.handleMouse(event);
	}

	protected renderGroup(width: number): string[] {
		const snapshots = this.tools.map((tool) => tool.getPresentationSnapshot());
		const lines = ["", formatExplorationHeader(snapshots, width)];
		this.targets = [];
		const rows = formatExplorationRows(snapshots, this.expanded);
		for (const [i, row] of rows.entries()) {
			const read = snapshots[i].toolName === "read";
			// Pack adjacent names only when the next one fits. Keep hit targets tied to the actual calls.
			const previous = lines.at(-1)!;
			const x = visibleWidth(previous) + 2;
			if (read && snapshots[i - 1]?.toolName === "read" && x + visibleWidth(row) <= width) {
				lines[lines.length - 1] = previous + theme.fg("muted", ", ") + row;
				this.targets.push({ y: lines.length - 1, end: lines.length, x, tool: this.tools[i] });
				continue;
			}
			const y = lines.length;
			const label = read ? `${theme.fg("toolTitle", theme.bold("Read"))} ${row}` : row;
			lines.push(...renderCompactExplorationRow(label, width, i === 0));
			this.targets.push({ y, end: lines.length, x: 0, tool: this.tools[i] });
		}
		return lines;
	}
}
