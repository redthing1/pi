import { Container, type TuiMouseEvent } from "@earendil-works/pi-tui";

/** Expandable transcript rows reserve the first line for spacing. */
export abstract class ExpandableRow extends Container {
	protected expanded = false;

	get isExpanded(): boolean {
		return this.expanded;
	}

	setExpanded(expanded: boolean): void {
		if (this.expanded === expanded) return;
		this.expanded = expanded;
		this.updateDisplay();
	}

	protected abstract updateDisplay(): void;

	override invalidate(): void {
		super.invalidate();
		this.updateDisplay();
	}

	override handleMouse(event: TuiMouseEvent) {
		return this.handleRowMouse(event, event);
	}

	protected handleRowMouse(event: TuiMouseEvent, content?: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		if (event.y < 1 || event.y >= event.height) return;
		const child = content && super.handleMouse(content);
		if (child || event.type !== "click" || event.button !== "left") return child;
		this.setExpanded(!this.expanded);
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
}
