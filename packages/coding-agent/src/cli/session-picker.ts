/**
 * TUI session selector for --resume flag
 */

import { setKeybindings } from "@earendil-works/pi-tui";
import { KeybindingsManager } from "../core/keybindings.ts";
import type { SessionInfo, SessionListProgress } from "../core/session-manager.ts";
import type { SettingsManager } from "../core/settings-manager.ts";
import { type SessionSelection, SessionSelectorComponent } from "../modes/interactive/components/session-selector.ts";
import { flushStdout } from "../utils/flush-stdout.ts";
import { createStartupTui, startStartupTui } from "./startup-ui.ts";

type SessionsLoader = (onProgress?: SessionListProgress, signal?: AbortSignal) => Promise<SessionInfo[]>;

/** Show TUI session selector and return the selected session or null if cancelled */
export async function selectSession(
	currentSessionsLoader: SessionsLoader,
	allSessionsLoader: SessionsLoader,
	settingsManager: SettingsManager,
	currentCwd: string,
): Promise<SessionSelection | null> {
	const ui = await createStartupTui(settingsManager);
	return new Promise((resolve) => {
		const keybindings = KeybindingsManager.create();
		setKeybindings(keybindings);
		let resolved = false;
		// Callers may exit right after; flush the TUI's terminal mode resets first (#12133).
		const stopUi = (): Promise<void> => {
			ui.stop();
			return flushStdout();
		};

		const selector = new SessionSelectorComponent(
			currentSessionsLoader,
			allSessionsLoader,
			(selection) => {
				if (!resolved) {
					resolved = true;
					void stopUi().then(() => resolve(selection));
				}
			},
			() => {
				if (!resolved) {
					resolved = true;
					void stopUi().then(() => resolve(null));
				}
			},
			() => {
				void stopUi().then(() => process.exit(0));
			},
			() => ui.requestRender(),
			{ showRenameHint: false, keybindings, currentCwd },
		);

		ui.addChild(selector);
		ui.setFocus(selector);
		startStartupTui(ui, settingsManager);
	});
}
