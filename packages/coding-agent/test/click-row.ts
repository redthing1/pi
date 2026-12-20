import type { Container, TuiMouseEvent } from "@earendil-works/pi-tui";
import { expect } from "vitest";
import { stripAnsi } from "../src/utils/ansi.ts";

export function clickRow(component: Pick<Container, "render" | "handleMouse">, marker: string, x = 2): void {
	const lines = component.render(80);
	const row = lines.findIndex((line) => stripAnsi(line).includes(marker));
	expect(row).toBeGreaterThanOrEqual(0);
	const event: TuiMouseEvent = {
		type: "click",
		button: "left",
		x,
		y: row,
		screenX: x,
		screenY: row,
		width: 80,
		height: lines.length,
		shift: false,
		alt: false,
		ctrl: false,
		clickCount: 1,
	};
	expect(component.handleMouse(event)?.handled).toBe(true);
}
