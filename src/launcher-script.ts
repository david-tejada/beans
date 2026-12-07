import { LAUNCH } from "./relay-protocol";

// The text of the beans-code script that launcher.ts installs, and the PATH
// edits that put it within reach of a terminal.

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
		`# ${SCRIPT_MARKER}: starts the editor with hints. "Beans: Remove 'beans-code' command from PATH" removes it.`,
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
		`rem ${SCRIPT_MARKER}: starts the editor with hints. "Beans: Remove 'beans-code' command from PATH" removes it.`,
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
