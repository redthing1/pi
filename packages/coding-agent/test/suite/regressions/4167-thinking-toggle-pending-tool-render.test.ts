import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Container, type TUI } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { AgentSessionEvent } from "../../../src/core/agent-session.ts";
import type { SessionEntry } from "../../../src/core/session-manager.ts";
import { ToolExecutionComponent } from "../../../src/modes/interactive/components/tool-execution.ts";
import { InteractiveMode } from "../../../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";
import { ToolExecutionPresenter } from "../../../src/modes/interactive/tool-execution-presenter.ts";
import { stripAnsi } from "../../../src/utils/ansi.ts";
import { createHarness } from "../harness.ts";

describe("InteractiveMode.renderSessionEntries", () => {
	beforeAll(() => initTheme("dark", false));

	test.for([false, true])(
		"accepts a live result only for an unfinished call after a redraw (completed=%s)",
		async (completed, { onTestFinished }) => {
			const h = await createHarness();
			onTestFinished(() => h.cleanup());
			const chat = new Container();
			const ui = { requestRender: vi.fn() } as unknown as TUI;
			const toolExecutionPresenter = new ToolExecutionPresenter(chat, {
				compactExploration: false,
				toolsExpanded: () => false,
				createComponent: (name, id, args, argsComplete) =>
					new ToolExecutionComponent(name, id, args, { argsComplete }, undefined, ui, h.sessionManager.getCwd()),
			});
			const mode = Object.assign(Object.create(InteractiveMode.prototype), {
				runtimeHost: { session: h.session },
				isInitialized: true,
				runSummaries: new WeakMap(),
				ui,
				footer: { invalidate: vi.fn() },
				programStatus: { handleEvent: vi.fn() },
				toolExecutionPresenter,
				addMessageToChat: vi.fn(),
			}) as {
				renderSessionEntries(entries: SessionEntry[]): void;
				handleEvent(event: AgentSessionEvent): Promise<void>;
			};
			const tool = { toolCallId: "call", toolName: "slow_tool", isError: false };
			const call = fauxToolCall(tool.toolName, {}, { id: tool.toolCallId });
			h.sessionManager.appendMessage(fauxAssistantMessage(call, { stopReason: "toolUse" }));
			if (completed) {
				h.sessionManager.appendMessage({
					role: "toolResult",
					...tool,
					content: [{ type: "text", text: "HISTORICAL_RESULT" }],
					timestamp: Date.now(),
				});
			}

			mode.renderSessionEntries(h.sessionManager.getBranch());
			await mode.handleEvent({
				type: "tool_execution_end",
				...tool,
				result: { content: [{ type: "text", text: "LIVE_RESULT" }], details: undefined },
			});

			const rendered = stripAnsi(chat.render(120).join("\n"));
			expect(rendered).toContain(completed ? "HISTORICAL_RESULT" : "LIVE_RESULT");
			if (completed) expect(rendered).not.toContain("LIVE_RESULT");
		},
	);
});
