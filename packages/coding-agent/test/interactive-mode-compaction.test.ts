import { stripVTControlCharacters } from "node:util";
import type { Usage } from "@earendil-works/pi-ai/compat";
import { Container } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import type { AgentSessionEvent } from "../src/core/agent-session.ts";
import type { ExtensionUIContext } from "../src/core/extensions/index.ts";
import { type SessionEntry, SessionManager } from "../src/core/session-manager.ts";
import { CompactionSummaryMessageComponent } from "../src/modes/interactive/components/compaction-summary-message.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

beforeAll(() => initTheme("dark"));

describe("InteractiveMode compaction events", () => {
	test("renders an optional compaction label", () => {
		const component = new CompactionSummaryMessageComponent({
			role: "compactionSummary",
			summary: "summary",
			tokensBefore: 123,
			label: "horizon",
			timestamp: 1,
		});

		expect(stripVTControlCharacters(component.render(80).join("\n"))).toContain("[horizon]");
	});

	test("uses the compaction cost notice setting for compaction and branch summary costs", () => {
		const usage: Usage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: { input: 0.01, output: 0.02, cacheRead: 0.03, cacheWrite: 0.065, total: 0.125 },
		};
		const addCompactionCostNotice = Reflect.get(InteractiveMode.prototype, "addCompactionCostNotice") as (
			this: { chatContainer: Container; settingsManager: { getNotices(): { compactionCosts: boolean } } },
			notice: {
				type: "compaction_cost";
				kind: "compaction" | "branch_summary";
				usage: Usage;
			},
		) => void;

		const enabled = {
			chatContainer: new Container(),
			settingsManager: { getNotices: () => ({ compactionCosts: true }) },
		};
		addCompactionCostNotice.call(enabled, { type: "compaction_cost", kind: "compaction", usage });
		addCompactionCostNotice.call(enabled, {
			type: "compaction_cost",
			kind: "branch_summary",
			usage,
		});
		const output = stripAnsi(enabled.chatContainer.render(120).join("\n"));
		expect(output).toContain("Compaction: 100 tokens billed (~$0.13)");
		expect(output).toContain("Branch summary: 100 tokens billed (~$0.13)");

		const disabled = {
			chatContainer: new Container(),
			settingsManager: { getNotices: () => ({ compactionCosts: false }) },
		};
		addCompactionCostNotice.call(disabled, { type: "compaction_cost", kind: "compaction", usage });
		expect(disabled.chatContainer.children).toHaveLength(0);
	});

	test("renders each compaction cost immediately after its summary", () => {
		const currentUsage: Usage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: { input: 0.01, output: 0.02, cacheRead: 0.03, cacheWrite: 0.04, total: 0.1 },
		};
		const previousUsage: Usage = {
			input: 1,
			output: 2,
			cacheRead: 3,
			cacheWrite: 4,
			totalTokens: 10,
			cost: { input: 0.001, output: 0.002, cacheRead: 0.003, cacheWrite: 0.004, total: 0.01 },
		};
		const entries: SessionEntry[] = [
			{
				type: "compaction",
				id: "current",
				parentId: "previous",
				timestamp: "2025-01-02T00:00:00Z",
				summary: "current summary",
				firstKeptEntryId: "kept",
				tokensBefore: 200,
				usage: currentUsage,
			},
			{
				type: "compaction",
				id: "previous",
				parentId: null,
				timestamp: "2025-01-01T00:00:00Z",
				summary: "previous summary",
				firstKeptEntryId: "kept",
				tokensBefore: 100,
				usage: previousUsage,
			},
		];
		const fakeThis = { renderSessionItems: vi.fn(), sessionManager: SessionManager.inMemory() };
		const renderSessionEntries = Reflect.get(InteractiveMode.prototype, "renderSessionEntries") as (
			this: typeof fakeThis,
			entries: SessionEntry[],
		) => void;

		renderSessionEntries.call(fakeThis, entries);

		expect(fakeThis.renderSessionItems).toHaveBeenCalledWith(
			[
				expect.objectContaining({ role: "compactionSummary", summary: "current summary" }),
				{ type: "compaction_cost", kind: "compaction", usage: currentUsage },
				expect.objectContaining({ role: "compactionSummary", summary: "previous summary" }),
				{ type: "compaction_cost", kind: "compaction", usage: previousUsage },
			],
			expect.any(Map),
			{},
		);
		const [items, messageMeta] = fakeThis.renderSessionItems.mock.calls[0] as [
			unknown[],
			Map<unknown, { id: string; timestamp: string }>,
		];
		expect(messageMeta.get(items[0])).toEqual({ id: "current", timestamp: "2025-01-02T00:00:00Z" });
		expect(messageMeta.get(items[2])).toEqual({ id: "previous", timestamp: "2025-01-01T00:00:00Z" });
	});

	function compactionMode({ isStreaming, workingVisible = true }: { isStreaming: boolean; workingVisible?: boolean }) {
		const statusContainer = new Container();
		const setProgress = vi.fn();
		const mode = {
			isInitialized: true,
			footer: { invalidate: vi.fn() },
			programStatus: { handleEvent: vi.fn() },
			runtimeHost: { session: { isStreaming, settingsManager: { getShowTerminalProgress: () => true } } },
			ui: { requestRender: vi.fn(), terminal: { setProgress } },
			options: {},
			defaultEditor: { setWorkingStatusIndicator: vi.fn() },
			editor: {},
			statusContainer,
			workingVisible,
			defaultWorkingMessage: "Working",
			rebuildChatFromMessages: vi.fn(),
			addMessageToChat: vi.fn(),
			addCompactionCostNotice: vi.fn(),
			flushCompactionQueue: vi.fn(),
			toolExecutionPresenter: { reset: vi.fn() },
		};
		Object.setPrototypeOf(mode, InteractiveMode.prototype);
		const interactive = mode as typeof mode & {
			handleEvent(event: AgentSessionEvent): Promise<void>;
			createExtensionUIContext(): ExtensionUIContext;
			clearStatusIndicator(): void;
		};
		onTestFinished(() => interactive.clearStatusIndicator());
		return { mode: interactive, setProgress, text: () => stripAnsi(statusContainer.render(120).join("\n")) };
	}

	test.each(["manual", "overflow"] as const)(
		"%s compaction clears progress and rebuilds the chat without duplicating the summary",
		async (reason) => {
			const willRetry = reason === "overflow";
			const { mode, setProgress, text } = compactionMode({ isStreaming: willRetry });
			const usage: Usage = {
				input: 10,
				output: 20,
				cacheRead: 30,
				cacheWrite: 40,
				totalTokens: 100,
				cost: { input: 0.01, output: 0.02, cacheRead: 0.03, cacheWrite: 0.04, total: 0.1 },
			};
			await mode.handleEvent({ type: "compaction_start", reason });
			await mode.handleEvent({
				type: "compaction_end",
				reason,
				result: { tokensBefore: 123, summary: "summary", firstKeptEntryId: null, usage },
				aborted: false,
				willRetry,
			});

			expect(text()).toBe("");
			expect(setProgress).toHaveBeenLastCalledWith(false);
			expect(mode.rebuildChatFromMessages).toHaveBeenCalledOnce();
			expect(mode.addMessageToChat).not.toHaveBeenCalled();
			expect(mode.addCompactionCostNotice).not.toHaveBeenCalled();
			expect(mode.flushCompactionQueue).toHaveBeenCalledWith({ willRetry });
		},
	);

	test.each([true, false])(
		"keeps same-turn progress through threshold compaction (visible=%s)",
		async (workingVisible) => {
			const { mode, setProgress, text } = compactionMode({ isStreaming: true, workingVisible });
			const ui = mode.createExtensionUIContext();
			await mode.handleEvent({ type: "turn_start" });
			expect(text().includes("Working")).toBe(workingVisible);

			await mode.handleEvent({ type: "compaction_start", reason: "threshold" });
			ui.setWorkingMessage("vllm dec 42");
			expect(text()).toContain("Auto-compacting... vllm dec 42");
			ui.setWorkingMessage(undefined);
			await mode.handleEvent({
				type: "compaction_end",
				reason: "threshold",
				result: { summary: "summary", tokensBefore: 123, firstKeptEntryId: null },
				aborted: false,
				willRetry: false,
			});

			ui.setWorkingMessage("vllm pre 25%");
			expect(text()).not.toContain("Auto-compacting");
			expect(text().includes("vllm pre 25%")).toBe(workingVisible);
			expect(setProgress).not.toHaveBeenCalledWith(false);
			expect(setProgress).toHaveBeenLastCalledWith(true);

			await mode.handleEvent({ type: "agent_end", messages: [], willRetry: false });
			expect(setProgress).toHaveBeenLastCalledWith(false);
			expect(text()).toBe("");
		},
	);

	test.each([undefined, "Interrupted by the user."])("routes response aborts through AgentSession (%s)", (reason) => {
		const abort = vi.fn(async () => {});
		const ui = {
			clearAllQueues: () => ({ steering: [], followUp: [] }),
			updatePendingMessagesDisplay: vi.fn(),
			session: { abort },
		};
		const restoreQueuedMessagesToEditor = Reflect.get(InteractiveMode.prototype, "restoreQueuedMessagesToEditor") as (
			this: typeof ui,
			options?: { abort?: boolean; abortReason?: string },
		) => number;

		restoreQueuedMessagesToEditor.call(ui, { abort: true, abortReason: reason });

		expect(abort).toHaveBeenCalledOnce();
		expect(abort).toHaveBeenCalledWith(reason);
	});

	test("preserves steering behavior when flushing into an active agent run", async () => {
		const fakeThis = {
			compactionQueuedMessages: [{ text: "change direction", mode: "steer" as const }],
			session: {
				clearQueue: vi.fn(),
				prompt: vi.fn().mockResolvedValue(undefined),
				steer: vi.fn().mockResolvedValue(undefined),
				followUp: vi.fn().mockResolvedValue(undefined),
			},
			isExtensionCommand: vi.fn().mockReturnValue(false),
			updatePendingMessagesDisplay: vi.fn(),
			showError: vi.fn(),
		};

		const flushCompactionQueue = Reflect.get(InteractiveMode.prototype, "flushCompactionQueue") as (
			this: typeof fakeThis,
			options?: { willRetry?: boolean },
		) => Promise<void>;

		await flushCompactionQueue.call(fakeThis, { willRetry: false });

		expect(fakeThis.session.prompt).toHaveBeenCalledWith("change direction", { streamingBehavior: "steer" });
		expect(fakeThis.compactionQueuedMessages).toEqual([]);
		expect(fakeThis.showError).not.toHaveBeenCalled();
	});
});
