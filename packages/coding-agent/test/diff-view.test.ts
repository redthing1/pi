import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { countDiffLines, DiffView } from "../src/modes/interactive/components/diff.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function renderPlain(view: DiffView, width: number): string[] {
	return view.render(width).map((line) => stripTerminalSequences(line));
}

describe("DiffView", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it("keeps one context line in previews and restores the full diff on expansion", () => {
		const diff = [" 1 above", " 2 before", "-3 old", "+3 new", " 4 after", " 5 below"].join("\n");
		const view = new DiffView(diff, { compact: true });
		const preview = renderPlain(view, 40).map((line) => line.trim());
		expect(preview).toEqual(["2  before", "3 -old", "3 +new", "4  after"]);
		view.setDiff(diff, { compact: false });
		expect(renderPlain(view, 40)).toHaveLength(6);
	});

	it("bounds both logical lines and wrapped rows in a preview", () => {
		const diff = Array.from({ length: 60 }, (_, i) => `+${i + 1} ${"word ".repeat(18)}`).join("\n");
		const view = new DiffView(diff, { compact: true });
		for (const width of [26, 80, 140]) {
			const preview = renderPlain(view, width);
			expect(preview).toHaveLength(13);
			expect(preview[6]).toContain("more rows");
			expect(preview.every((line) => visibleWidth(line) <= width)).toBe(true);
		}
	});

	it("keeps replacements together at a preview fold and never replaces one row with a hint", () => {
		const diff = [
			...Array.from({ length: 5 }, (_, i) => `+${i + 1} intro`),
			...Array.from({ length: 6 }, (_, i) => `-${i + 6} before\n+${i + 6} after`),
			"+12 outro",
		];
		const preview = renderPlain(new DiffView(diff.join("\n"), { compact: true }), 60).join("\n");
		expect(preview).toContain("more rows");
		for (let i = 6; i < 12; i++) {
			expect(preview.includes(`${i} -before`)).toBe(preview.includes(`${i} +after`));
		}
		const short = Array.from({ length: 13 }, (_, i) => `+${i + 1} line`).join("\n");
		expect(renderPlain(new DiffView(short, { compact: true }), 60)[6]).toContain("7 +line");
	});

	it("renders aligned Codex-style gutters and hunk separators", () => {
		const diff = ["  9 before", "-10 const value = before;", "+10 const value = after;", "    ...", " 12 after"].join(
			"\n",
		);
		const lines = renderPlain(new DiffView(diff, { filePath: "example.ts" }), 40);

		expect(lines[0]).toContain("     9  before");
		expect(lines[1]).toContain("    10 -const value = before;");
		expect(lines[2]).toContain("    10 +const value = after;");
		expect(lines[3]).toContain("       ⋮");
		expect(lines[3]).not.toContain("...");
		expect(lines.every((line) => visibleWidth(line) === 40)).toBe(true);
	});

	it("wraps long content with continuation text aligned after the gutter", () => {
		const view = new DiffView("+42 const message = a deliberately long replacement value;");
		const lines = renderPlain(view, 24);

		expect(lines.length).toBeGreaterThan(1);
		expect(lines[0]).toContain("    42 +");
		for (const line of lines.slice(1)) {
			expect(line.startsWith("        ")).toBe(true);
		}
		expect(lines.every((line) => visibleWidth(line) === 24)).toBe(true);
	});

	it("never exceeds the available width in narrow layouts", () => {
		for (let width = 1; width <= 10; width++) {
			const lines = new DiffView("+123 abc").render(width);
			expect(lines.length).toBeGreaterThan(0);
			expect(lines.every((line) => visibleWidth(line) === width)).toBe(true);
		}
	});

	it("counts only added and removed rows", () => {
		expect(countDiffLines([" 1 context", "-2 old", "+2 new", "+3 more", "   ..."].join("\n"))).toEqual({
			added: 2,
			removed: 1,
		});
	});

	it("uses the active theme without changing layout", () => {
		const view = new DiffView("+1 added");
		const dark = view.render(24)[0];

		initTheme("light");
		view.invalidate();
		const light = view.render(24)[0];
		initTheme("dark");

		expect(light).not.toBe(dark);
		expect(stripTerminalSequences(light)).toBe(stripTerminalSequences(dark));
	});

	it("uses the file path for syntax highlighting without changing content", () => {
		const plain = new DiffView("+1 const value = true;").render(40)[0];
		const highlighted = new DiffView("+1 const value = true;", { filePath: "example.ts" }).render(40)[0];

		expect(highlighted).not.toBe(plain);
		expect(stripTerminalSequences(highlighted)).toBe(stripTerminalSequences(plain));
	});
});
