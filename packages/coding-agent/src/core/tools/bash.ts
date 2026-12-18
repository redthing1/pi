import { constants } from "node:fs";
import { access as fsAccess } from "node:fs/promises";
import { homedir, constants as osConstants } from "node:os";
import { spawn } from "child_process";
import { type Static, Type } from "typebox";
import { waitForChildProcess } from "../../utils/child-process.ts";
import {
	cacheShellConfig,
	getShellConfig,
	getShellEnv,
	killProcessTree,
	SHELL_COMMAND_ENV_VAR,
	type ShellConfig,
	trackDetachedChildPid,
	untrackDetachedChildPid,
} from "../../utils/shell.ts";
import type { BashLaunchEvent, ExtensionContext, ExtensionToolContext, ToolDefinition } from "../extensions/types.ts";
import type { ShellSettings } from "../settings-schema.ts";
import { resolveShellTimeout } from "../shell-timeout.ts";
import { OutputAccumulator, type OutputSnapshot } from "./output-accumulator.ts";
import { BASH_UPDATE_THROTTLE_MS, createShellRenderers } from "./renderers/bash.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, type TruncationResult } from "./truncate.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;
/** Output limit of `structuredContent.output`, which programmatic callers such as codemode scripts receive. */
const STRUCTURED_OUTPUT_MAX_BYTES = 1024 * 1024;
/** Bound captured output even when a command never exits. Larger results should be redirected to a file. */
const MAX_CAPTURE_BYTES = 32 * 1024 * 1024;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;

function resolveTimeoutMs(timeout: number | undefined): number | undefined {
	if (timeout === undefined) return undefined;
	if (!Number.isFinite(timeout) || timeout <= 0) {
		throw new Error("Invalid timeout: must be a finite number of seconds");
	}

	const timeoutMs = timeout * 1000;
	if (timeoutMs > MAX_TIMEOUT_MS) {
		throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`);
	}
	return timeoutMs;
}

const bashSchema = Type.Object({
	command: Type.String({ description: "Shell command to execute" }),
	timeout: Type.Optional(
		Type.Number({
			description: "Execution timeout in seconds. Uses the configured default and maximum.",
		}),
	),
});

export const bashToolSystemPromptContribution = {
	snippet: "Execute bash commands (ls, grep, find, etc.)",
	guidelines: ["You can inspect PI_* environment variables for current model and session details."],
} as const;

export type BashToolInput = Static<typeof bashSchema>;

/**
 * Result for programmatic callers such as codemode scripts. A non-zero exit code is an error result for the model, but scripts still resolve to this value.
 * `output` is not limited like the model-facing output: callers decide how much of it reaches the model.
 */
const bashOutputSchema = Type.Object({
	output: Type.String({ description: "Combined stdout and stderr, possibly truncated" }),
	truncated: Type.Boolean(),
	full_output_path: Type.Optional(Type.String({ description: "Full output, when truncated" })),
	full_output_error: Type.Optional(
		Type.String({ description: "Why the full output could not be saved, when truncated and saving failed" }),
	),
	exit_code: Type.Number(),
	wall_time_seconds: Type.Number(),
});

export type BashToolOutput = Static<typeof bashOutputSchema>;

export interface BashToolDetails {
	truncation?: TruncationResult;
	fullOutputPath?: string;
	fullOutputError?: string;
	/** Non-zero exit: content contains separate output and exit-status text blocks. */
	exitCode?: number;
	/** Streaming updates only: new decoded output since the preceding update, independent of preview truncation. */
	outputDelta?: string;
}

/** Preserves the thrown-error contract while exposing output and diagnostic separately. */
export class ShellExecutionError extends Error {
	readonly output: string;
	readonly diagnostic: string;
	readonly fullOutputPath?: string;

	constructor(message: string, output: string, diagnostic: string, fullOutputPath?: string) {
		super(message);
		this.output = output;
		this.diagnostic = diagnostic;
		this.fullOutputPath = fullOutputPath;
	}
}

type ShellExecutionContext = Pick<BashLaunchEvent, "cwd" | "home" | "pathStyle">;

/**
 * Pluggable operations for the bash tool.
 * Override these to delegate command execution to remote systems (for example SSH).
 */
export interface BashOperations {
	/** Destination identity. Omit for local execution using the supplied cwd. */
	context?: ShellExecutionContext;
	/** Whether this backend owns storage for truncated full output. */
	managesFullOutput?: boolean;
	/**
	 * Execute a command and stream output.
	 * @param command The command to execute
	 * @param cwd Working directory
	 * @param options Execution options
	 * @returns Promise resolving to the exit code. Report signal terminations as 128 + signal number;
	 * a null exit code is treated as a failed command.
	 */
	exec: (
		command: string,
		cwd: string,
		options: {
			onData: (data: Buffer) => void;
			signal?: AbortSignal;
			timeout?: number;
			env?: NodeJS.ProcessEnv;
		},
	) => Promise<{ exitCode: number | null; fullOutputPath?: string }>;
}

export function shellExecutionContext(cwd: string, operations?: BashOperations): ShellExecutionContext {
	return operations?.context
		? { ...operations.context }
		: { cwd, home: homedir(), pathStyle: process.platform === "win32" ? "win32" : "posix" };
}

/**
 * Timeout of the local shell backend. Its message keeps the `timeout:<seconds>` form custom operations throw.
 * `shellExit` is set when the shell itself exited before the deadline, so the tool was only still waiting
 * because background processes kept writing to the inherited stdout/stderr pipes (#11613).
 */
class ShellTimeoutError extends Error {
	readonly shellExit: { exitCode: number; afterSeconds: number } | undefined;

	constructor(timeout: number | undefined, shellExit: { exitCode: number; afterSeconds: number } | undefined) {
		super(`timeout:${timeout}`);
		this.shellExit = shellExit;
	}
}

/** Shared process execution used by the built-in shell tools. */
export function createLocalShellOperations(shellName: string, resolveShellConfig: () => ShellConfig): BashOperations {
	return {
		exec: async (command, cwd, { onData, signal, timeout, env }) => {
			const timeoutMs = resolveTimeoutMs(timeout);
			if (signal?.aborted) {
				throw new Error("aborted");
			}
			const shellConfig = resolveShellConfig();
			try {
				await fsAccess(cwd, constants.F_OK);
			} catch {
				throw new Error(`Working directory does not exist: ${cwd}\nCannot execute ${shellName} commands.`);
			}

			const transport = shellConfig.commandTransport ?? "argv";
			const commandFromStdin = transport === "stdin";
			const shellEnv = env ?? getShellEnv();
			const child = spawn(
				shellConfig.shell,
				transport === "argv" ? [...shellConfig.args, command] : shellConfig.args,
				{
					cwd,
					detached: process.platform !== "win32",
					env: transport === "env" ? { ...shellEnv, [SHELL_COMMAND_ENV_VAR]: command } : shellEnv,
					stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
					windowsHide: true,
				},
			);
			if (commandFromStdin) {
				child.stdin?.on("error", () => {});
				child.stdin?.end(command);
			}
			if (child.pid) trackDetachedChildPid(child.pid);
			const startedAt = performance.now();
			let shellExitedAfterMs: number | undefined;
			child.once("exit", () => {
				shellExitedAfterMs = performance.now() - startedAt;
			});
			let timedOut = false;
			let exitedBeforeDeadlineAfterMs: number | undefined;
			let timeoutHandle: NodeJS.Timeout | undefined;
			const stopping = new AbortController();
			const onAbort = () => {
				if (child.pid) killProcessTree(child.pid);
				stopping.abort();
			};

			try {
				// Set timeout if provided.
				if (timeoutMs !== undefined) {
					timeoutHandle = setTimeout(() => {
						timedOut = true;
						exitedBeforeDeadlineAfterMs = shellExitedAfterMs;
						onAbort();
					}, timeoutMs);
				}
				// Stream stdout and stderr.
				child.stdout?.on("data", onData);
				child.stderr?.on("data", onData);
				// Handle abort signal by killing the entire process tree.
				if (signal) {
					if (signal.aborted) onAbort();
					else signal.addEventListener("abort", onAbort, { once: true });
				}
				// Handle shell spawn errors and wait for the process to terminate without hanging
				// on inherited stdio handles held by detached descendants.
				const exitCode = await waitForChildProcess(child, stopping.signal);
				if (signal?.aborted) {
					throw new Error("aborted");
				}
				// A signal-killed shell has no exit code. Use the standard shell convention so
				// callers do not mistake the termination for a successful command.
				const signalCode = child.signalCode;
				const resolvedExitCode = exitCode ?? (signalCode ? 128 + (osConstants.signals[signalCode] ?? 0) : 1);
				if (timedOut) {
					throw new ShellTimeoutError(
						timeout,
						exitedBeforeDeadlineAfterMs !== undefined
							? { exitCode: resolvedExitCode, afterSeconds: Math.round(exitedBeforeDeadlineAfterMs / 100) / 10 }
							: undefined,
					);
				}
				return { exitCode: resolvedExitCode };
			} finally {
				if (child.pid) {
					const pid = child.pid;
					if (child.exitCode !== null || child.signalCode !== null) untrackDetachedChildPid(pid);
					else child.once("exit", () => untrackDetachedChildPid(pid));
				}
				if (timeoutHandle) clearTimeout(timeoutHandle);
				if (signal) signal.removeEventListener("abort", onAbort);
			}
		},
	};
}

/**
 * Create bash operations using pi's built-in local shell execution backend.
 *
 * This is useful for extensions that intercept user_bash and still want pi's
 * standard local shell behavior while wrapping or rewriting commands.
 */
export function createLocalBashOperations(options?: { shellPath?: string }): BashOperations {
	return createLocalShellOperations(
		"bash",
		cacheShellConfig(() => getShellConfig(options?.shellPath)),
	);
}

export interface BashSpawnContext {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
}

export type BashSpawnHook = (context: BashSpawnContext) => BashSpawnContext;

function resolveSpawnContext(
	command: string,
	cwd: string,
	spawnHook: BashSpawnHook | undefined,
	exposeSessionEnvironment: boolean,
	ctx: ExtensionContext | undefined,
): BashSpawnContext {
	const env = { ...getShellEnv() };
	delete env.PI_SESSION_ID;
	delete env.PI_SESSION_FILE;
	delete env.PI_PROVIDER;
	delete env.PI_MODEL;
	delete env.PI_REASONING_LEVEL;
	if (exposeSessionEnvironment && ctx) {
		const model = ctx.model;
		env.PI_SESSION_ID = ctx.sessionManager.getSessionId();
		const sessionFile = ctx.sessionManager.getSessionFile();
		if (sessionFile) env.PI_SESSION_FILE = sessionFile;
		if (model) {
			env.PI_PROVIDER = model.provider;
			env.PI_MODEL = model.id;
		}
		if (ctx.thinkingLevel) env.PI_REASONING_LEVEL = ctx.thinkingLevel;
	}
	const baseContext: BashSpawnContext = { command, cwd, env };
	return spawnHook ? spawnHook(baseContext) : baseContext;
}

export interface BashToolOptions {
	/** Standalone execution limits. Sessions use global shell settings. */
	timeoutPolicy?: ShellSettings;
	/** Custom operations for command execution. Default: local shell */
	operations?: BashOperations;
	/** Command prefix prepended to every command (for example shell setup commands) */
	commandPrefix?: string;
	/** Optional explicit shell path from settings */
	shellPath?: string;
	/** Expose current Pi session metadata as PI_* environment variables. Default: true */
	exposeSessionEnvironment?: boolean;
	/** Directory owned by the active session for temporary full-output files. */
	temporaryOutputDirectory?: string;
	/** Hook to adjust command, cwd, or env before execution */
	spawnHook?: BashSpawnHook;
}

export type BashRenderState = {
	startedAt: number | undefined;
	endedAt: number | undefined;
	interval: NodeJS.Timeout | undefined;
};

export interface ShellToolConfig {
	name: "bash" | "powershell";
	label: string;
	shellName: string;
	prompt: string;
	promptSnippet: string;
	promptGuidelines?: readonly string[];
	tempFilePrefix: string;
}

export function createShellToolDefinition(
	cwd: string,
	config: ShellToolConfig,
	options?: BashToolOptions,
): ToolDefinition<typeof bashSchema, BashToolDetails | undefined, BashRenderState> {
	const ops = options?.operations ?? createLocalBashOperations({ shellPath: options?.shellPath });
	const commandPrefix = options?.commandPrefix;
	const exposeSessionEnvironment = options?.exposeSessionEnvironment ?? true;
	const spawnHook = options?.spawnHook;
	const operationsKind = options?.operations ? "custom" : "local";
	return {
		name: config.name,
		label: config.label,
		description: `Execute a ${config.shellName} command in the current working directory. Returns stdout and stderr. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Commands stop after 32 MiB of captured output; redirect larger output to a file. Optionally provide a timeout in seconds.`,
		promptSnippet: config.promptSnippet,
		promptGuidelines: exposeSessionEnvironment && config.promptGuidelines ? [...config.promptGuidelines] : undefined,
		parameters: bashSchema,
		outputSchema: bashOutputSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		async execute(
			_toolCallId,
			{ command, timeout: requestedTimeout }: { command: string; timeout?: number },
			signal?: AbortSignal,
			onUpdate?,
			ctx?: ExtensionToolContext,
		) {
			const resolvedCommand = commandPrefix ? `${commandPrefix}\n${command}` : command;
			const spawnContext = resolveSpawnContext(
				resolvedCommand,
				ctx?.cwd ?? cwd,
				spawnHook,
				exposeSessionEnvironment,
				ctx,
			);
			const executionContext = shellExecutionContext(spawnContext.cwd, ops);
			const launchResult = await ctx?.prepareBashLaunch(
				Object.freeze({
					type: "bash_launch",
					source: "tool",
					shell: config.name,
					id: _toolCallId,
					submittedCommand: command,
					command: spawnContext.command,
					...executionContext,
					timeout: requestedTimeout,
					operationsKind,
					shellPath: operationsKind === "local" ? options?.shellPath : undefined,
				}),
			);
			if (launchResult && "block" in launchResult) throw new Error(launchResult.reason);
			const timeout = launchResult?.timeout ?? resolveShellTimeout(requestedTimeout, options?.timeoutPolicy);
			const launchOperations = launchResult?.operations ?? ops;
			const output = new OutputAccumulator({
				tempFilePrefix: config.tempFilePrefix,
				temporaryOutputDirectory: options?.temporaryOutputDirectory,
				persistFullOutput: launchOperations.managesFullOutput !== true,
			});
			let acceptingOutput = true;
			let capturedBytes = 0;
			let captureError: string | undefined;
			const captureAbort = new AbortController();
			const executionSignal = signal ? AbortSignal.any([signal, captureAbort.signal]) : captureAbort.signal;
			let updateTimer: NodeJS.Timeout | undefined;
			let updateDirty = false;
			let outputDelta = "";
			let lastUpdateAt = 0;

			const emitOutputUpdate = () => {
				if (!onUpdate || !updateDirty) return;
				updateDirty = false;
				lastUpdateAt = Date.now();
				const snapshot = output.snapshot({ persistIfTruncated: true });
				const delta = outputDelta;
				outputDelta = "";
				onUpdate({
					content: [{ type: "text", text: snapshot.content || "" }],
					details: {
						truncation: snapshot.truncation.truncated ? snapshot.truncation : undefined,
						...outputFileDetails(snapshot),
						outputDelta: delta,
					},
				});
			};

			const clearUpdateTimer = () => {
				if (updateTimer) {
					clearTimeout(updateTimer);
					updateTimer = undefined;
				}
			};

			const scheduleOutputUpdate = () => {
				if (!onUpdate) return;
				updateDirty = true;
				const delay = BASH_UPDATE_THROTTLE_MS - (Date.now() - lastUpdateAt);
				if (delay <= 0 || outputDelta.length >= DEFAULT_MAX_BYTES) {
					clearUpdateTimer();
					emitOutputUpdate();
					return;
				}
				updateTimer ??= setTimeout(() => {
					updateTimer = undefined;
					emitOutputUpdate();
				}, delay);
			};

			if (onUpdate) {
				onUpdate({ content: [], details: { outputDelta: "" } });
			}

			const handleData = (data: Buffer) => {
				if (!acceptingOutput || captureError) return;
				const remaining = MAX_CAPTURE_BYTES - capturedBytes;
				const captured = data.subarray(0, remaining);
				capturedBytes += captured.length;
				const decoded = output.append(captured);
				if (onUpdate) outputDelta += decoded;
				scheduleOutputUpdate();
				if (data.length > remaining) {
					captureError = "Command stopped: captured output exceeded 32 MiB. Redirect larger output to a file.";
					captureAbort.abort();
				}
			};

			const finishOutput = async () => {
				acceptingOutput = false;
				const decoded = output.finish();
				if (onUpdate && decoded) {
					outputDelta += decoded;
					updateDirty = true;
				}
				clearUpdateTimer();
				emitOutputUpdate();
				// The file path is only final after closing: a write can still fail while the file flushes.
				await output.closeTempFile();
				return output.snapshot({ persistIfTruncated: true });
			};

			const formatOutput = (
				snapshot: Awaited<ReturnType<typeof finishOutput>>,
				emptyText = "(no output)",
				operationFullOutputPath?: string,
			) => {
				const truncation = snapshot.truncation;

				let text = snapshot.content || emptyText;
				let details: BashToolDetails | undefined;
				if (truncation.truncated) {
					const file = operationFullOutputPath
						? { fullOutputPath: operationFullOutputPath }
						: outputFileDetails(snapshot);
					details = { truncation, ...file };
					const fullOutput = file.fullOutputPath
						? ` Full output: ${file.fullOutputPath}`
						: file.fullOutputError
							? ` Could not save the full output: ${file.fullOutputError}`
							: "";
					const startLine = truncation.totalLines - truncation.outputLines + 1;
					const endLine = truncation.totalLines;
					if (truncation.lastLinePartial) {
						const lastLineSize = formatSize(output.getLastLineBytes());
						text += `\n\n[Showing last ${formatSize(truncation.outputBytes)} of line ${startLine} (line is ${lastLineSize}).${fullOutput}]`;
					} else if (truncation.truncatedBy === "lines") {
						text += `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines}.${fullOutput}]`;
					} else {
						text += `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines} (${formatSize(DEFAULT_MAX_BYTES)} limit).${fullOutput}]`;
					}
				}
				return { text, details };
			};

			const appendStatus = (text: string, status: string) =>
				text ? `${text.replace(/\r?\n$/, "")}\n\n${status}` : status;
			const failure = (
				snapshot: Awaited<ReturnType<typeof finishOutput>>,
				diagnostic: string,
				fullOutputPath?: string,
			) => {
				const { text, details } = formatOutput(snapshot, "", fullOutputPath);
				return new ShellExecutionError(
					appendStatus(text, diagnostic),
					snapshot.content,
					diagnostic,
					details?.fullOutputPath,
				);
			};
			const startedAt = performance.now();

			try {
				let exitCode: number | null;
				let operationFullOutputPath: string | undefined;
				try {
					const result = await launchOperations.exec(spawnContext.command, executionContext.cwd, {
						onData: handleData,
						signal: executionSignal,
						timeout,
						env: spawnContext.env,
					});
					exitCode = result.exitCode;
					operationFullOutputPath = result.fullOutputPath;
				} catch (err) {
					const snapshot = await finishOutput();
					const fullOutputPath = err instanceof ShellExecutionError ? err.fullOutputPath : undefined;
					if (captureError) throw failure(snapshot, captureError);
					if (err instanceof Error && err.message === "aborted") {
						throw failure(
							snapshot,
							typeof signal?.reason === "string" ? signal.reason : "Command aborted",
							fullOutputPath,
						);
					}
					if (err instanceof Error && err.message.startsWith("timeout:")) {
						const timeoutSecs = err.message.split(":")[1];
						const unit = Number(timeoutSecs) === 1 ? "second" : "seconds";
						let status = `Command timed out after ${timeoutSecs} ${unit}`;
						if (err instanceof ShellTimeoutError && err.shellExit) {
							status += `. The shell exited with code ${err.shellExit.exitCode} after ${err.shellExit.afterSeconds} seconds, but background processes it started kept writing output until the timeout.`;
						}
						throw failure(snapshot, status, fullOutputPath);
					}
					throw failure(snapshot, err instanceof Error ? err.message : String(err), fullOutputPath);
				}

				const snapshot = await finishOutput();
				const { text: outputText, details } = formatOutput(snapshot, "(no output)", operationFullOutputPath);
				if (captureError) throw failure(snapshot, captureError);
				if (exitCode === null) {
					throw failure(snapshot, "Command terminated without an exit code");
				}
				const wallTimeSeconds = Math.round((performance.now() - startedAt) / 100) / 10;
				const fullOutput = await output.readFullOutput(STRUCTURED_OUTPUT_MAX_BYTES);
				const structuredContent: BashToolOutput = {
					output: fullOutput.content,
					truncated: fullOutput.truncated,
					...(fullOutput.truncated && details?.fullOutputPath ? { full_output_path: details.fullOutputPath } : {}),
					...(fullOutput.truncated && snapshot.fullOutputFile?.kind === "failed"
						? { full_output_error: snapshot.fullOutputFile.error }
						: {}),
					exit_code: exitCode,
					wall_time_seconds: wallTimeSeconds,
				};
				if (exitCode !== 0) {
					return {
						content: [
							{ type: "text", text: outputText },
							{ type: "text", text: `exit ${exitCode}` },
						],
						details: { ...details, exitCode },
						structuredContent,
						isError: true,
					};
				}
				return { content: [{ type: "text", text: outputText }], details, structuredContent };
			} finally {
				clearUpdateTimer();
			}
		},
		...createShellRenderers(config.prompt),
	};
}

/** Where a snapshot's full output went: its file, or why it could not be saved. */
function outputFileDetails(snapshot: OutputSnapshot): Pick<BashToolDetails, "fullOutputPath" | "fullOutputError"> {
	const file = snapshot.fullOutputFile;
	if (file === undefined) return {};
	return file.kind === "saved" ? { fullOutputPath: file.path } : { fullOutputError: file.error };
}

const bashToolConfig: ShellToolConfig = {
	name: "bash",
	label: "bash",
	shellName: "bash",
	prompt: "$",
	promptSnippet: bashToolSystemPromptContribution.snippet,
	promptGuidelines: bashToolSystemPromptContribution.guidelines,
	tempFilePrefix: "pi-bash",
};

export function createBashToolDefinition(
	cwd: string,
	options?: BashToolOptions,
): ToolDefinition<typeof bashSchema, BashToolDetails | undefined, BashRenderState> {
	return createShellToolDefinition(cwd, bashToolConfig, options);
}

export function createBashTool(cwd: string, options?: BashToolOptions): TypeBoxAgentTool<typeof bashSchema> {
	const definition = createBashToolDefinition(cwd, options);
	const tool = wrapToolDefinition(definition);
	Object.assign(tool, {
		promptSnippet: definition.promptSnippet,
		promptGuidelines: definition.promptGuidelines,
	});
	return tool;
}
