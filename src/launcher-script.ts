import { LAUNCH } from "./relay-protocol";

// The name and text of the terminal command that launcher.ts installs, and
// the PATH edits that put it within reach of a terminal.

/** The name Beans 0.5.0 gave the command in every editor. */
export const LEGACY_LAUNCHER = "beans-code";

/**
 * The editor's own terminal command, such as "code" or "codium", which the
 * Beans command is named after (beans-code, beans-codium), or undefined when
 * there's no telling. applicationName is from the editor's product.json, and
 * is used when it's a plain command name; otherwise the URL scheme stands
 * in, with VS Code's mapped to its command.
 */
export function editorCommand(applicationName: unknown, uriScheme: string): string | undefined {
	if (typeof applicationName === "string" && isCommandName(applicationName)) return applicationName;
	const fromScheme = SCHEME_COMMANDS[uriScheme] ?? uriScheme;
	return isCommandName(fromScheme) ? fromScheme : undefined;
}

/** The name of the command Beans installs for an editor whose own command is editor. */
export function launcherNameFor(editor: string | undefined): string {
	return `beans-${editor ?? "editor"}`;
}

const SCHEME_COMMANDS: Record<string, string> = { vscode: "code", "vscode-insiders": "code-insiders" };

// What can safely be a file name on every system and typed in any shell.
function isCommandName(name: string): boolean {
	return /^[a-z0-9][a-z0-9._-]*$/i.test(name);
}

/** Who wrote a script: Beans here, Beans in another editor (another job file), someone else, or nobody. */
export type ScriptOwner = "this editor" | "other editor" | "not Beans" | "missing";

/** What to do about an installed command's scripts when the editor starts (refreshPlan). */
export interface RefreshPlan {
	/** Write the scripts under the editor's own name. */
	write: boolean;
	/** Remove the scripts under the 0.5.0 name that run this editor. */
	removeLegacy: boolean;
	/** What to tell the user, who has something new to know. */
	notice: "renamed" | "restored" | null;
	/** Writing takes the place of another editor's script of the same name. */
	replacesOther: boolean;
}

/**
 * What to do when the editor starts with its command installed, given who
 * wrote each script under its own name (own) and under the 0.5.0 name
 * (legacy, null when the names are the same). A beans-code that runs this
 * editor moves to its own name. A script that's missing is written again,
 * since the user installed the command and nothing removed it: a beans-code
 * another editor took over before this one could move it, for one. Another
 * editor's script stays, except where a move needs its place; a file Beans
 * didn't write always stays.
 */
export function refreshPlan(own: ScriptOwner[], legacy: ScriptOwner[] | null): RefreshPlan {
	const nothing: RefreshPlan = { write: false, removeLegacy: false, notice: null, replacesOther: false };
	if (own.includes("not Beans")) return nothing;
	const replacesOther = own.includes("other editor");
	if (legacy?.includes("this editor")) return { write: true, removeLegacy: true, notice: "renamed", replacesOther };
	if (replacesOther || !own.includes("missing")) return nothing;
	return { write: true, removeLegacy: false, notice: "restored", replacesOther: false };
}

/** Where the script gets its paths: the editor's main program, which runs the relay as Node, as `code` does. */
export interface LauncherPaths {
	program: string;
	relay: string;
	jobFile: string;
}

/** A line in every script Beans writes, so it only ever replaces or removes its own. */
export const SCRIPT_MARKER = "Written by Beans";

/** The script for macOS and Linux, with every path single-quoted for sh. */
export function posixScript({ program, relay, jobFile }: LauncherPaths): string {
	return [
		"#!/bin/sh",
		`# ${SCRIPT_MARKER}: starts the editor with hints. "Beans: Remove terminal command from PATH" removes it.`,
		`ELECTRON_RUN_AS_NODE=1 exec ${shQuote(program)} ${shQuote(relay)} ${LAUNCH} ${shQuote(jobFile)} "$@"`,
		"",
	].join("\n");
}

// Inside single quotes sh takes everything literally, so a quote in the path
// closes them, adds an escaped quote and opens them again.
function shQuote(text: string): string {
	return `'${text.replaceAll("'", String.raw`'\''`)}'`;
}

/** The script for Windows, a batch file with CRLF line ends. */
export function cmdScript({ program, relay, jobFile }: LauncherPaths): string {
	return [
		"@echo off",
		`rem ${SCRIPT_MARKER}: starts the editor with hints. "Beans: Remove terminal command from PATH" removes it.`,
		// setlocal keeps the variable out of the terminal that runs the script.
		"setlocal",
		"set ELECTRON_RUN_AS_NODE=1",
		`${cmdQuote(program)} ${cmdQuote(relay)} ${LAUNCH} ${cmdQuote(jobFile)} %*`,
		"",
	].join("\r\n");
}

// A Windows path can't hold a double quote, and inside one cmd takes & and ^
// literally, but still expands %, which doubling escapes.
function cmdQuote(text: string): string {
	return `"${text.replaceAll("%", "%%")}"`;
}

/** Whether a script's text, of either kind, runs this job file: that is, whether this editor installed it. */
export function scriptRunsJob(text: string, jobFile: string): boolean {
	return text.includes(SCRIPT_MARKER) && (text.includes(shQuote(jobFile)) || text.includes(cmdQuote(jobFile)));
}

/** Whether the PATH value lists folder, ignoring a trailing separator, and case on Windows. */
export function pathHasFolder(pathValue: string, folder: string, platform: NodeJS.Platform): boolean {
	const wanted = comparable(folder, platform);
	return pathValue.split(delimiter(platform)).some((entry) => comparable(entry, platform) === wanted);
}

/** The PATH value with folder added at the end, or unchanged if it's there. */
export function withFolder(pathValue: string, folder: string, platform: NodeJS.Platform): string {
	if (pathHasFolder(pathValue, folder, platform)) return pathValue;
	const separator = delimiter(platform);
	if (pathValue === "") return folder;
	return pathValue.endsWith(separator) ? `${pathValue}${folder}` : `${pathValue}${separator}${folder}`;
}

/** The PATH value without folder, every other entry kept as it was. */
export function withoutFolder(pathValue: string, folder: string, platform: NodeJS.Platform): string {
	const wanted = comparable(folder, platform);
	return pathValue
		.split(delimiter(platform))
		.filter((entry) => comparable(entry, platform) !== wanted)
		.join(delimiter(platform));
}

function delimiter(platform: NodeJS.Platform): string {
	return platform === "win32" ? ";" : ":";
}

function comparable(entry: string, platform: NodeJS.Platform): string {
	const trimmed = entry.length > 1 ? entry.replace(/[\\/]+$/, "") : entry;
	return platform === "win32" ? trimmed.toLowerCase() : trimmed;
}
