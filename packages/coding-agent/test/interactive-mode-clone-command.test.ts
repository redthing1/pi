import { describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

function cloneContext(leafId: string | null, clientZdr = false) {
	return {
		session: { privacy: { clientZdr } },
		sessionManager: { getLeafId: () => leafId },
		runtimeHost: { fork: vi.fn(async () => ({ cancelled: false })) },
		renderCurrentSessionState: vi.fn(),
		editor: { setText: vi.fn() },
		showStatus: vi.fn(),
		showWarning: vi.fn(),
		showError: vi.fn(),
		ui: { requestRender: vi.fn() },
	};
}

const handleCloneCommand = Reflect.get(InteractiveMode.prototype, "handleCloneCommand") as (
	this: ReturnType<typeof cloneContext>,
) => Promise<void>;

describe("InteractiveMode /clone", () => {
	it("clones the current leaf into a new session", async () => {
		const context = cloneContext("leaf-123");
		await handleCloneCommand.call(context);

		expect(context.runtimeHost.fork).toHaveBeenCalledWith("leaf-123", { position: "at" });
		expect(context.renderCurrentSessionState).not.toHaveBeenCalled();
		expect(context.editor.setText).toHaveBeenCalledWith("");
		expect(context.showStatus).toHaveBeenCalledWith("Cloned to new session");
		expect(context.showError).not.toHaveBeenCalled();
		expect(context.ui.requestRender).not.toHaveBeenCalled();
	});

	it("shows a status message when there is nothing to clone", async () => {
		const context = cloneContext(null);
		await handleCloneCommand.call(context);

		expect(context.runtimeHost.fork).not.toHaveBeenCalled();
		expect(context.showStatus).toHaveBeenCalledWith("Nothing to clone yet");
		expect(context.showError).not.toHaveBeenCalled();
	});

	it("leaves an ephemeral session in memory", async () => {
		const context = cloneContext("leaf-123", true);
		await handleCloneCommand.call(context);

		expect(context.runtimeHost.fork).not.toHaveBeenCalled();
		expect(context.showWarning).toHaveBeenCalledWith("Session cloning is disabled in ZDR mode.");
	});
});
