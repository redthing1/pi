import { type Component, MouseRegion, Text } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test } from "vitest";
import type { MarkdownTransformContext, MarkdownTransformer } from "../src/core/extensions/types.ts";
import { BranchSummaryMessageComponent } from "../src/modes/interactive/components/branch-summary-message.ts";
import { CompactionSummaryMessageComponent } from "../src/modes/interactive/components/compaction-summary-message.ts";
import { CustomEntryComponent } from "../src/modes/interactive/components/custom-entry.ts";
import { CustomMessageComponent } from "../src/modes/interactive/components/custom-message.ts";
import { SkillInvocationMessageComponent } from "../src/modes/interactive/components/skill-invocation-message.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { clickRow } from "./click-row.ts";

const WIDTH = 80;

function renderText(component: Component): string {
	return stripAnsi(component.render(WIDTH).join("\n"));
}

describe("collapsible message components", () => {
	beforeAll(() => initTheme("dark"));

	test("toggles a compaction summary when clicked", () => {
		const component = new CompactionSummaryMessageComponent({
			role: "compactionSummary",
			summary: "compaction details",
			tokensBefore: 1234,
			timestamp: Date.now(),
		});

		expect(renderText(component)).not.toContain("compaction details");
		clickRow(component, "[compaction]");
		expect(renderText(component)).toContain("compaction details");
		clickRow(component, "[compaction]");
		expect(renderText(component)).not.toContain("compaction details");
	});

	test("toggles a branch summary when clicked", () => {
		const component = new BranchSummaryMessageComponent({
			role: "branchSummary",
			summary: "branch details",
			fromId: "entry-1",
			timestamp: Date.now(),
		});

		expect(renderText(component)).not.toContain("branch details");
		clickRow(component, "[branch]");
		expect(renderText(component)).toContain("branch details");
		clickRow(component, "[branch]");
		expect(renderText(component)).not.toContain("branch details");
	});

	test("toggles a skill invocation when clicked", () => {
		const component = new SkillInvocationMessageComponent({
			name: "example-skill",
			location: "/tmp/example-skill.md",
			content: "skill details",
			userMessage: undefined,
		});

		expect(renderText(component)).not.toContain("skill details");
		clickRow(component, "[skill]");
		expect(renderText(component)).toContain("skill details");
		clickRow(component, "[skill]");
		expect(renderText(component)).not.toContain("skill details");
	});

	test("lets extension controls handle clicks before toggling a message or entry", () => {
		const render = (_: unknown, { expanded }: { expanded: boolean }) =>
			new MouseRegion(new Text(expanded ? "details" : "summary", 0, 0), (event) =>
				event.x === 1 ? { handled: true } : undefined,
			);
		const message = new CustomMessageComponent(
			{ role: "custom", customType: "test", content: "", display: true, timestamp: 0 },
			render,
		);
		const entry = new CustomEntryComponent(
			{ type: "custom", customType: "test", id: "1", parentId: null, timestamp: new Date(0).toISOString() },
			render,
		);
		for (const component of [message, entry]) {
			clickRow(component, "summary", 1);
			clickRow(component, "summary");
			clickRow(component, "details");
			expect(renderText(component)).toContain("summary");
		}
	});

	describe("Markdown transformers", () => {
		const seen: Array<{ markdown: string; context: MarkdownTransformContext }> = [];
		const transformers: MarkdownTransformer[] = [
			(markdown, context) => {
				seen.push({ markdown, context });
				return markdown.replace("details", "transformed");
			},
		];

		test.each([
			{
				kind: "compaction summary",
				messageType: "summary",
				header: "Compacted from 1,234 tokens",
				create: () =>
					new CompactionSummaryMessageComponent(
						{ role: "compactionSummary", summary: "details", tokensBefore: 1234, timestamp: Date.now() },
						undefined,
						1,
						transformers,
						"entry-1",
					),
			},
			{
				kind: "branch summary",
				messageType: "summary",
				header: "Branch Summary",
				create: () =>
					new BranchSummaryMessageComponent(
						{ role: "branchSummary", summary: "details", fromId: "entry-0", timestamp: Date.now() },
						undefined,
						1,
						transformers,
						"entry-1",
					),
			},
			{
				kind: "skill",
				messageType: "custom",
				header: "example-skill",
				create: () =>
					new SkillInvocationMessageComponent(
						{
							name: "example-skill",
							location: "/tmp/example-skill.md",
							content: "details",
							userMessage: undefined,
						},
						undefined,
						1,
						transformers,
						"entry-1",
					),
			},
		])("runs as $messageType on expanded $kind content without Pi's header", ({ messageType, header, create }) => {
			seen.length = 0;
			const component = create();
			component.setExpanded(true);

			const rendered = renderText(component);
			expect(rendered).toContain(header);
			expect(rendered).toContain("transformed");
			expect(rendered).not.toContain("details");
			expect(seen[0]).toMatchObject({
				markdown: "details",
				context: { messageType, messageId: "entry-1" },
			});
		});
	});
});
