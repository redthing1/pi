/**
 * Presentation for the edit tool.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `edit.ts` spreads these into its
 * definition, so the tool's public shape is unchanged.
 */

import { Box, Container, Spacer, safeTerminalText, Text, visibleWidth } from "@earendil-works/pi-tui";
import { countDiffLines, DiffView, renderDiff } from "../../../modes/interactive/components/diff.ts";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import type { ToolDefinition } from "../../extensions/types.ts";
import type { EditToolDetails } from "../edit.ts";
import { computeEditsDiff, type Edit, type EditDiffError, type EditDiffResult } from "../edit-diff.ts";
import { renderToolPath, str } from "../render-utils.ts";

type EditPreview = EditDiffResult | EditDiffError;
export type EditRenderState = {
	callComponent?: EditCallRenderComponent;
};
type RenderableEditArgs = {
	path?: string;
	file_path?: string;
	edits?: Edit[];
	oldText?: string;
	newText?: string;
};
type EditToolResultLike = {
	content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
	details?: EditToolDetails;
};
type EditCallRenderComponent = Box & {
	path: string | null;
	localCwd?: string;
	preview?: EditPreview;
	previewArgsKey?: string;
	previewPending?: boolean;
	settledError?: boolean;
};
function createEditCallRenderComponent(): EditCallRenderComponent {
	return Object.assign(new Box(1, 0), {
		path: "",
		preview: undefined as EditPreview | undefined,
		previewArgsKey: undefined as string | undefined,
		previewPending: false,
		settledError: undefined as boolean | undefined,
	});
}
function getEditCallRenderComponent(state: EditRenderState, lastComponent: unknown): EditCallRenderComponent {
	if (lastComponent instanceof Box) {
		const component = lastComponent as EditCallRenderComponent;
		state.callComponent = component;
		return component;
	}
	if (state.callComponent) {
		return state.callComponent;
	}
	const component = createEditCallRenderComponent();
	state.callComponent = component;
	return component;
}
function getRenderablePreviewInput(args: RenderableEditArgs | undefined): { path: string; edits: Edit[] } | null {
	if (!args) {
		return null;
	}

	const path = typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : null;
	if (!path) {
		return null;
	}

	if (
		Array.isArray(args.edits) &&
		args.edits.length > 0 &&
		args.edits.every((edit) => typeof edit?.oldText === "string" && typeof edit?.newText === "string")
	) {
		return { path, edits: args.edits };
	}

	if (typeof args.oldText === "string" && typeof args.newText === "string") {
		return { path, edits: [{ oldText: args.oldText, newText: args.newText }] };
	}

	return null;
}
function formatEditResult(
	args: RenderableEditArgs | undefined,
	preview: EditPreview | undefined,
	result: EditToolResultLike,
	theme: Theme,
	isError: boolean,
): string | undefined {
	const rawPath = str(args?.file_path ?? args?.path);
	const previewDiff = preview && !("error" in preview) ? preview.diff : undefined;
	const previewError = preview && "error" in preview ? preview.error : undefined;
	if (isError) {
		const errorText = result.content
			.filter((c) => c.type === "text")
			.map((c) => c.text || "")
			.join("\n");
		if (!errorText || errorText === previewError) {
			return undefined;
		}
		return theme.fg("error", safeTerminalText(errorText));
	}

	const resultDiff = result.details?.diff;
	if (resultDiff && resultDiff !== previewDiff) {
		return renderDiff(resultDiff, { filePath: rawPath ?? undefined });
	}

	return undefined;
}
function buildEditCallComponent(
	component: EditCallRenderComponent,
	theme: Theme,
	outputPad: number,
	expanded: boolean,
): EditCallRenderComponent {
	component.setPaddingX(outputPad);
	component.clear();
	const { preview, settledError, path, localCwd } = component;
	const failed = settledError || (preview && "error" in preview);
	const bullet = theme.fg(failed ? "error" : "muted", "• ");
	const title = settledError === undefined ? "Editing" : settledError ? "Failed to edit" : "Edited";
	const prefix = `${bullet}${theme.fg("toolTitle", theme.bold(title))} `;
	let counts = "";
	if (preview && "diff" in preview) {
		const { added, removed } = countDiffLines(preview.diff);
		if (added) counts += theme.fg("success", ` +${added}`);
		if (removed) counts += theme.fg("error", ` −${removed}`);
	}
	const header = (maxWidth?: number) => prefix + renderToolPath(path, theme, localCwd, { maxWidth }) + counts;
	const full = new Text(header(), 0, 0);
	component.addChild({
		invalidate: () => full.invalidate(),
		render(width) {
			const available = width - visibleWidth(prefix + counts);
			return expanded || !path || available < 8 ? full.render(width) : [header(available)];
		},
	});
	if (preview) {
		if ("error" in preview) component.addChild(new Text(theme.fg("error", safeTerminalText(preview.error)), 0, 0));
		else component.addChild(new DiffView(preview.diff, { compact: !expanded }));
	}
	return component;
}
function setEditPreview(
	component: EditCallRenderComponent,
	preview: EditPreview,
	argsKey: string | undefined,
): boolean {
	const current = component.preview;
	const changed =
		current === undefined ||
		("error" in current && "error" in preview
			? current.error !== preview.error
			: "error" in current !== "error" in preview) ||
		(!("error" in current) &&
			!("error" in preview) &&
			(current.diff !== preview.diff || current.firstChangedLine !== preview.firstChangedLine));
	component.preview = preview;
	component.previewArgsKey = argsKey;
	component.previewPending = false;
	return changed;
}

function createEditCallRenderer(local: boolean): NonNullable<ToolDefinition<any, any>["renderCall"]> {
	return (args, theme, context) => {
		const component = getEditCallRenderComponent(context.state, context.lastComponent);
		const input = args as RenderableEditArgs | undefined;
		component.path = str(input?.file_path ?? input?.path);
		// A relative remote path must never link to the same name on the client.
		component.localCwd = local ? context.cwd : undefined;
		const previewInput = getRenderablePreviewInput(input);
		const argsKey = previewInput ? JSON.stringify({ path: previewInput.path, edits: previewInput.edits }) : undefined;

		if (context.argsComplete && component.previewArgsKey !== argsKey) {
			component.preview = undefined;
			component.previewArgsKey = argsKey;
			component.previewPending = false;
			component.settledError = undefined;
		}

		if (
			local &&
			context.isPartial &&
			context.argsComplete &&
			previewInput &&
			!component.preview &&
			!component.previewPending
		) {
			component.previewPending = true;
			const requestKey = argsKey;
			void computeEditsDiff(previewInput.path, previewInput.edits, context.cwd).then((preview) => {
				if (component.previewArgsKey === requestKey && component.settledError === undefined) {
					setEditPreview(component, preview, requestKey);
					context.invalidate();
				}
			});
		}

		return buildEditCallComponent(component, theme, context.outputPad, context.expanded);
	};
}

// Fallback and remote renderers can show the recorded diff without touching the local workspace.
export const editRenderers: Pick<ToolDefinition<any, any>, "renderShell" | "renderCall" | "renderResult"> = {
	renderShell: "self",
	renderCall: createEditCallRenderer(false),
	renderResult(result, _options, theme, context) {
		const callComponent = context.state.callComponent;
		const previewInput = getRenderablePreviewInput(context.args as RenderableEditArgs | undefined);
		const argsKey = previewInput ? JSON.stringify({ path: previewInput.path, edits: previewInput.edits }) : undefined;
		const typedResult = result as EditToolResultLike;
		const resultDiff = !context.isError ? typedResult.details?.diff : undefined;
		let changed = false;
		if (callComponent) {
			if (typeof resultDiff === "string") {
				changed =
					setEditPreview(
						callComponent,
						{ diff: resultDiff, firstChangedLine: typedResult.details?.firstChangedLine },
						argsKey,
					) || changed;
			}
			if (callComponent.settledError !== context.isError) {
				callComponent.settledError = context.isError;
				changed = true;
			}
			if (changed) {
				buildEditCallComponent(callComponent, theme, context.outputPad, context.expanded);
			}
		}

		const output = formatEditResult(
			context.args as RenderableEditArgs | undefined,
			callComponent?.preview,
			typedResult,
			theme,
			context.isError,
		);
		const component = (context.lastComponent as Container | undefined) ?? new Container();
		component.clear();
		if (!output) {
			return component;
		}
		component.addChild(new Spacer(1));
		component.addChild(new Text(output, context.outputPad, 0));
		return component;
	},
};

export const localEditRenderers = { ...editRenderers, renderCall: createEditCallRenderer(true) };
