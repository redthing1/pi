import {
	Container,
	resetCapabilitiesCache,
	setCapabilities,
	Text,
	type TUI,
	visibleWidth,
} from "@earendil-works/pi-tui";
import stripAnsi from "strip-ansi";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { ToolRenderers } from "../src/core/extensions/types.ts";
import { createShellRenderers } from "../src/core/tools/renderers/bash.ts";
import { readRenderers } from "../src/core/tools/renderers/read.ts";
import { writeRenderers } from "../src/core/tools/renderers/write.ts";
import { ExplorationGroupComponent } from "../src/modes/interactive/components/exploration-group.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { ToolGroup } from "../src/modes/interactive/components/tool-group.ts";
import { ToolInspector } from "../src/modes/interactive/components/tool-inspector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { ToolExecutionPresenter } from "../src/modes/interactive/tool-execution-presenter.ts";
import { clickRow } from "./click-row.ts";

function createHarness(compactExploration = true, overrides: Record<string, ToolRenderers> = {}) {
	const container = new Container();
	const ui = { requestRender() {} } as unknown as TUI;
	const tools: Record<string, ToolRenderers> = { read: readRenderers, bash: createShellRenderers("$"), ...overrides };
	let expanded = false;
	const presenter = new ToolExecutionPresenter(container, {
		compactExploration,
		toolsExpanded: () => expanded,
		createComponent(name, id, args, argsComplete) {
			const component = new ToolExecutionComponent(
				name,
				id,
				args,
				{ argsComplete },
				tools[name],
				ui,
				"/synthetic-workspace",
			);
			return component;
		},
	});
	return {
		container,
		presenter,
		render: (width = 120) => stripAnsi(container.render(width).join("\n")),
		expand() {
			expanded = true;
			for (const child of container.children)
				if (child instanceof ToolGroup || child instanceof ToolExecutionComponent) child.setExpanded(true);
		},
	};
}
const result = (text: string) => ({ content: [{ type: "text" as const, text }], isError: false });
const png = {
	type: "image",
	mimeType: "image/png",
	data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
};

describe("interactive tool presentation", () => {
	beforeAll(() => initTheme("dark"));

	test("a click expands one streaming write and keeps it expanded through completion", () => {
		const h = createHarness(true, { write: writeRenderers });
		const args = { path: "draft.txt", content: `${"line\n".repeat(10)}first draft` };
		h.presenter.track("write", "draft", args);
		h.presenter.track("write", "other", { path: "other.txt", content: `${args.content} elsewhere` });
		expect(h.render()).not.toContain("first draft");
		clickRow(h.container, "Writing draft.txt", 6);
		expect(h.render()).toContain("first draft");
		expect(h.render()).not.toContain("elsewhere");

		const final = { ...args, content: `${args.content}\nlast line` };
		h.presenter.track("write", "draft", final);
		expect(h.render()).toContain("last line");
		h.presenter.completePendingArguments();
		h.presenter.start("write", "draft", final);
		h.presenter.finish("draft", result("ok"));
		expect(h.render()).toContain("last line");
		clickRow(h.container, "Wrote draft.txt");
		expect(h.render()).not.toContain("last line");
		h.expand();
		expect(h.render()).toContain("elsewhere");
		clickRow(h.container, "Writing other.txt");
		h.presenter.finish("other", result("ok"));
		expect(h.render()).not.toContain("elsewhere");
		expect(h.render()).toContain("last line");
	});

	test.each([true, false])("omits line ranges only for returned images (compact=%s)", (compact) => {
		const h = createHarness(compact);
		const args = { path: "/work/project/ui/after.png", offset: 1, limit: 1 };
		h.presenter.start("read", "text", { ...args, path: "text.png" });
		h.presenter.finish("text", result("text"));
		h.presenter.start("read", "image", args);
		h.presenter.finish("image", {
			content: [{ type: "text", text: "Read image file /work/project/ui/after.png [image/png]" }, png],
			details: { imageUnsupportedByModel: "text-only" },
			isError: false,
		});
		h.presenter.setShowImages(false);
		const collapsed = h.render();
		expect(collapsed).toContain(compact ? "Read text.png:1-1, after.png" : "read /work/project/ui/after.png");
		expect(collapsed).toContain("text.png:1-1");
		expect(collapsed).not.toContain("after.png:");
		expect(collapsed).toContain("text-only");
		h.expand();
		expect(h.render()).toContain(args.path);
		expect(h.render()).not.toContain("after.png:");
		const [image] = h.presenter.inspectableTools();
		expect(image.toolCallId).toBe("image");
		const inspector = new ToolInspector(
			[image],
			() => 10,
			() => {},
		);
		const detail = stripAnsi(inspector.render(100).join("\n"));
		expect(detail).toContain("image/png");
		expect(detail).not.toContain("after.png:");
	});

	test.each(["kitty", "iterm2"] as const)("keeps the %s preview with its own read across image toggles", (images) => {
		setCapabilities({ images, trueColor: true, hyperlinks: false });
		try {
			const h = createHarness();
			for (const name of ["a", "b", "c"]) h.presenter.start("read", name, { path: `dir/${name}` });
			h.presenter.finish("c", result("last"));
			h.presenter.finish("b", { content: [png], isError: false });
			h.presenter.finish("a", result("first"));
			const rows = h.container
				.render(80)
				.map((line) => (line.includes(png.data) ? "<image>" : stripAnsi(line).trim()));
			expect(rows.filter(Boolean)).toEqual(["• Explored", "└ Read a", "Read b", "<image>", "Read c"]);
			h.presenter.setShowImages(false);
			expect(h.render()).toContain("Read a, b, c");
			expect(h.render()).not.toContain(png.data);
			h.presenter.setShowImages(true);
			expect(h.container.render(80).join("\n")).toContain(png.data);
		} finally {
			resetCapabilitiesCache();
		}
	});

	test("keeps all reads selectable without rebuilding earlier results or expanding their bodies", () => {
		const render = vi.spyOn(readRenderers, "renderResult");
		try {
			const h = createHarness();
			for (let i = 0; i < 32; i++) {
				h.presenter.track("read", String(i), { path: `src/file-${i}.ts` }, true);
				h.presenter.finish(String(i), result(`body-${i}\n`.repeat(80)));
			}
			expect(h.render(80).match(/file-\d+\.ts/g)).toHaveLength(32);
			h.expand();
			const expanded = h.render(80);
			expect(expanded.match(/src\/file-\d+\.ts/g)).toHaveLength(32);
			expect(expanded).not.toContain("body-");
			expect(render).toHaveBeenCalledTimes(32);
			const close = vi.fn();
			let height = 30;
			const inspector = new ToolInspector(h.presenter.inspectableTools(), () => height, close);
			inspector.handleInput("\x1b[A");
			height = 8;
			expect(stripAnsi(inspector.render(40).join("\n"))).toContain("file-0.ts");
			inspector.handleInput("\x1b[B");
			inspector.handleInput("\x1b[B");
			inspector.handleInput("\r");
			const selected = stripAnsi(inspector.render(40).join("\n"));
			expect(selected).toContain("body-30");
			expect(selected).not.toContain("body-31");
			inspector.handleInput("\x1b[6~");
			expect(stripAnsi(inspector.render(40).join("\n"))).toContain("7–12");
			inspector.handleInput("\x1b");
			expect(close).toHaveBeenCalledOnce();
		} finally {
			render.mockRestore();
		}
	});

	test("keeps the distinguishing ends of long labels visible in the picker and result title", () => {
		const h = createHarness();
		for (const dir of ["src", "test"]) {
			h.presenter.start("read", dir, { path: `packages/very-long-shared-prefix/${dir}/文.ts` });
			h.presenter.finish(dir, result(dir));
		}
		const inspector = new ToolInspector(
			h.presenter.inspectableTools(),
			() => 12,
			() => {},
		);
		const list = stripAnsi(inspector.render(36).join("\n"));
		expect(list).toContain("test/文.ts");
		expect(list).toContain("src/文.ts");
		inspector.handleInput("\r");
		expect(stripAnsi(inspector.render(36)[0])).toMatch(/read .*….*test\/文.ts/);
	});

	test("keeps a clicked command open as adjacent commands finish", () => {
		const h = createHarness();
		for (const id of ["one", "two", "three"]) h.presenter.start("bash", id, { command: `echo ${id}` });
		h.presenter.update("two", result("progress\nmore"), true);
		clickRow(h.container, "Running echo two");
		expect(h.render()).toContain("progress");
		for (const id of ["one", "three", "two"]) h.presenter.finish(id, result(`detail-${id}\ndone`));
		expect(h.render()).toContain("detail-two");
		expect(h.render()).not.toMatch(/detail-one|detail-three/);
	});

	test("joins adjacent successes in call order and keeps failures and messages separate", () => {
		const h = createHarness();
		for (const name of ["one", "two", "three", "fail", "four"])
			h.presenter.start("bash", name, { command: `echo ${name}` });
		h.presenter.update("two", result("progress"), true);
		expect(h.render()).toContain("Running echo two");
		expect(h.render()).toContain("progress");
		for (const id of ["three", "one", "four"]) h.presenter.finish(id, result("(no output)"));
		h.presenter.finish("two", result("early\n\nlast\n"));
		h.presenter.finish("fail", { ...result("diagnostic"), isError: true, details: { exitCode: 7 } });
		h.container.addChild(new Text("message", 0, 0));
		h.presenter.track("bash", "five", { command: "echo five" }, true);
		h.presenter.finish("five", result("done"));
		const text = h.render();
		expect(text).toMatch(/Ran 3 commands.*echo one.*echo two.*… last.*echo three/s);
		expect(text).toMatch(/Failed echo fail · exit 7.*diagnostic.*Ran echo four.*message.*Ran echo five/s);
		expect(text).not.toMatch(/early|\(no output\)/);
		h.expand();
		expect(h.render()).toContain("early");
		for (const width of [12, 24, 40, 120]) {
			for (const line of h.container.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
	});

	test.each([true, false])("keeps a search open when it becomes a failed command (compact=%s)", (compact) => {
		const h = createHarness(compact);
		h.presenter.start("bash", "search", { command: "rg needle src" });
		clickRow(h.container, compact ? "Exploring" : "rg needle");
		h.presenter.finish("search", { ...result("first error\na\nb\nc\nd\ne"), isError: true });
		expect(h.render()).toContain("first error");
	});

	test("preserves warnings, failed searches and multiline command detail", () => {
		const h = createHarness();
		h.presenter.start("bash", "search", { command: "rg needle src" });
		h.presenter.finish("search", { ...result("permission denied"), isError: true, details: { exitCode: 2 } });
		h.presenter.start("bash", "script", { command: "sh <<'EOF'\necho hello\nEOF" });
		h.presenter.finish("script", {
			...result("a\nb"),
			details: {
				fullOutputError: "storage unavailable",
				truncation: { truncated: true, truncatedBy: "lines", outputLines: 2, totalLines: 7 },
			},
		});
		expect(h.render()).toContain("Failed rg needle src · exit 2");
		expect(h.render()).toContain("permission denied");
		expect(h.render()).toContain("storage unavailable");
		expect(h.render()).toContain("truncated");
		expect(h.render()).not.toContain("echo hello");
		h.expand();
		expect(h.render()).toContain("echo hello");
	});

	test("keeps the timer with a command that fits the terminal exactly", () => {
		const h = createHarness();
		const command = "sh scripts/verify-workspace.sh";
		h.presenter.start("bash", "timed", { command });
		h.presenter.finish("timed", { ...result("(no output)"), durationMs: 2000 });
		const header = `• Ran ${command} · 2.0s`;
		expect(h.render(visibleWidth(header) + 2).trim()).toBe(header);
	});

	test("keeps long commands to two rows with the timer and expands the full script", () => {
		const h = createHarness();
		const command = `bun test ${"file.test.ts ".repeat(20)}last.test.ts`;
		h.presenter.start("bash", "long", { command });
		h.presenter.finish("long", { ...result("(no output)"), durationMs: 2000 });
		const lines = h.render(42).trim().split("\n");
		expect(lines).toHaveLength(2);
		expect(lines[1]).toMatch(/… · 2.0s$/);
		clickRow(h.container, "Ran bun test");
		expect(h.render(42)).toContain("last.test.ts");
	});

	test("uses spare diagnostic rows for a single long error", () => {
		const h = createHarness();
		h.presenter.start("bash", "failure", { command: "sh check.sh" });
		h.presenter.finish("failure", {
			...result("Checking dependency versions failed because a dependency is missing"),
			isError: true,
			details: { exitCode: 1 },
		});
		const text = h.render(38);
		expect(text).toContain("Checking dependency");
		expect(text).toContain("missing");
		expect(text.trim().split("\n").length).toBeLessThanOrEqual(4);
	});

	test("preserves extension results on replay even without structured content", () => {
		const shell = createShellRenderers("$");
		const h = createHarness(true, {
			bash: {
				...shell,
				renderResult: (r, o, t, c) =>
					r.details?.jobId
						? Object.assign(new Text("Job 42 started", 0, 0), { replacesCall: true })
						: shell.renderResult!(r, o, t, c),
			},
			read: { ...readRenderers, renderResult: () => new Text("Private renderer", 0, 0) },
		});
		h.presenter.track("bash", "job", { command: "rg needle src" }, true);
		h.presenter.finish("job", { ...result("hidden job data"), details: { jobId: 42 } });
		h.presenter.track("read", "r", { path: "x" }, true);
		h.presenter.finish("r", result("hidden read data"));
		h.presenter.track("bash", "normal", { command: "echo ok" }, true);
		h.presenter.finish("normal", result("ok"));
		h.expand();
		expect(h.render()).toMatch(/Job 42 started.*Private renderer.*Ran echo ok/s);
		expect(h.render()).not.toMatch(/hidden|Explored|rg needle/);
		expect(h.presenter.inspectableTools().map((tool) => tool.toolCallId)).toEqual(["normal"]);
	});

	test("joins exploration across a removed tool-only placeholder", () => {
		const h = createHarness();
		h.presenter.start("read", "first", { path: "src/a.ts" });
		h.presenter.finish("first", result("first"));
		const placeholder = new Text("");
		h.container.addChild(placeholder);
		h.presenter.track("read", "second", { path: "src/b.ts" });
		h.container.removeChild(placeholder);
		h.presenter.completePendingArguments();
		h.presenter.finish("second", result("second"));
		expect(h.render()).toContain("Read a.ts, b.ts");
	});
	test.each([true, false])("replays completed tools and preserves detailed output (compact=%s)", (compact) => {
		const harness = createHarness(compact);
		harness.presenter.track("read", "r1", { path: "src/read.ts" }, true);
		harness.presenter.finish("r1", result("line one\nline two"));
		const collapsed = harness.render();
		if (compact) {
			expect(collapsed).toContain("Explored");
			expect(collapsed).toContain("Read read.ts");
			expect(collapsed).not.toContain("line one");
			expect(collapsed).not.toContain("line two");
		} else expect(collapsed).not.toContain("Explored");
		harness.expand();
		const expanded = harness.render();
		expect(expanded).toContain(compact ? "Read src/read.ts" : "read src/read.ts");
		expect(expanded.includes("line one")).toBe(!compact);
		expect(expanded.includes("line two")).toBe(!compact);
		expect(harness.presenter.inspectableTools()[0].result).toEqual(result("line one\nline two"));
	});
	test("groups a live shell exploration only after streamed arguments complete", () => {
		const harness = createHarness();
		harness.presenter.track("read", "r1", { path: "src/read.ts" }, true);
		harness.presenter.finish("r1", result("line one"));
		harness.presenter.track("bash", "b1", {});
		const args = { command: 'rg -n "skill" /synthetic/src | head -30' };
		harness.presenter.track("bash", "b1", args);
		expect(harness.container.children).toHaveLength(2);
		expect(harness.render()).toContain('Run rg -n "skill"');
		harness.presenter.track("bash", "b1", args, true);
		harness.presenter.finish("b1", {
			...result("/synthetic/src/skills.ts:1:skill"),
			structuredContent: { exit_code: 0 },
		});
		expect(harness.container.children).toHaveLength(1);
		const group = harness.container.children[0];
		expect(group).toBeInstanceOf(ExplorationGroupComponent);
		expect((group as ExplorationGroupComponent).hasTool("r1")).toBe(true);
		expect((group as ExplorationGroupComponent).hasTool("b1")).toBe(true);
		const rendered = harness.render();
		expect(rendered.match(/Explored/g)).toHaveLength(1);
		expect(rendered).toContain("Search /skill/ in src");
		expect(rendered).not.toContain("$ rg");
	});
	test.each([0, 1, 2])("keeps custom shell outcomes visible in transcript order (position %s)", (position) => {
		const harness = createHarness();
		for (let index = 0; index < 3; index++) {
			if (index === position) harness.presenter.start("bash", "custom", { command: "rg needle src" });
			else {
				harness.presenter.start("read", String(index), { path: `file-${index}.ts` });
				harness.presenter.finish(String(index), result(`body-${index}`));
			}
		}
		expect(harness.container.children).toHaveLength(1);
		harness.presenter.finish("custom", {
			...result("Custom receipt"),
			structuredContent: { status: "running", jobId: "1" },
		});
		const rendered = harness.render();
		expect(rendered).toContain("Custom receipt");
		for (let index = 0; index < 3; index++) {
			if (index === position) continue;
			expect(rendered.indexOf(`file-${index}.ts`)).toBeGreaterThanOrEqual(0);
			expect(rendered.indexOf(`file-${index}.ts`) < rendered.indexOf("Custom receipt")).toBe(index < position);
		}
		harness.expand();
		for (let index = 0; index < 3; index++)
			if (index !== position) expect(harness.render()).not.toContain(`body-${index}`);
	});
	test("inserts a completed shell placeholder before the following exploration", () => {
		const harness = createHarness();
		harness.presenter.track("bash", "b1", {});
		harness.presenter.track("read", "r1", { path: "src/read.ts" }, true);
		harness.presenter.finish("r1", result("line one"));
		harness.presenter.track("bash", "b1", { command: 'rg -n "skill" /synthetic/src' }, true);
		harness.presenter.finish("b1", result("/synthetic/src/skills.ts:1:skill"));
		expect(harness.container.children).toHaveLength(1);
		const rendered = harness.render();
		expect(rendered.match(/Explored/g)).toHaveLength(1);
		expect(rendered.indexOf("Search /skill/ in src")).toBeGreaterThanOrEqual(0);
		expect(rendered.indexOf("Read read.ts")).toBeGreaterThanOrEqual(0);
		expect(rendered.indexOf("Search /skill/ in src")).toBeLessThan(rendered.indexOf("Read read.ts"));
		expect(rendered).not.toContain("$ rg");
	});
});
