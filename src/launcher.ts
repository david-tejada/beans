import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import type { LaunchJob } from "./cdp-relay";
import { currentEditor } from "./editor";
import {
	cmdScript,
	editorCommand,
	LEGACY_LAUNCHER,
	launcherNameFor,
	pathHasFolder,
	refreshPlan,
	posixScript,
	SCRIPT_MARKER,
	scriptRunsJob,
	withFolder,
	withoutFolder,
	type LauncherPaths,
	type ScriptOwner,
} from "./launcher-script";
import { log, logError } from "./output";
import { relayJob } from "./relaunch";
import { isRecord } from "./shared/guards";

const run = promisify(execFile);

/** The command Beans installs here, and the editor's own command it stands in for, such as beans-codium for codium. */
interface Names {
	launcher: string;
	/** Undefined when there's no telling (editorCommand). */
	editor: string | undefined;
}

/**
 * Installs the terminal command that starts the editor with hints, named
 * after the editor's own (beans-code for code, beans-codium for codium): a
 * script on PATH that runs a copy of the relay in its launch mode
 * (cdp-relay.ts).
 */
export async function installLauncher(context: vscode.ExtensionContext, isDevelopment: boolean): Promise<void> {
	const refusal = launcherRefusal(isDevelopment);
	if (refusal) {
		vscode.window.showWarningMessage(refusal);
		return;
	}
	const names = await launcherNames();
	try {
		const paths = await writeLauncherFiles(context, names);
		const scripts = scriptPaths(context, names.launcher);
		const owners = [];
		for (const script of scripts) owners.push(await writeScript(script, paths));
		await removeLegacyScripts(context, names);
		const folder = path.dirname(scripts[0]);
		if (process.platform === "win32") await changeUserPath((value) => withFolder(value, folder, "win32"));
		log(`installed ${names.launcher} at ${scripts.join(", ")}, for ${paths.program}`);
		// Not awaited: it lasts until the user answers the toast, and a Talon
		// command waits for this one to return.
		showInstalled(folder, names, owners.includes("other editor")).catch((error: unknown) =>
			logError("copying the PATH line", error),
		);
	} catch (error) {
		logError(`installing ${names.launcher}`, error);
		vscode.window.showErrorMessage(`Beans couldn't install ${names.launcher} (${messageOf(error)}).`);
	}
}

/**
 * Removes what installLauncher wrote here, under the editor's name and
 * under the name Beans 0.5.0 gave it. A script that Beans didn't write, or
 * that another editor installed, stays.
 */
export async function removeLauncher(context: vscode.ExtensionContext): Promise<void> {
	const names = await launcherNames();
	const scripts = scriptPaths(context, names.launcher);
	try {
		const owners = await Promise.all(scripts.map((script) => scriptOwner(script, jobFilePath(context))));
		const others = scripts.filter((_, index) => owners[index] === "other editor");
		for (const [index, script] of scripts.entries()) if (owners[index] === "this editor") await fs.rm(script);
		const removedLegacy = await removeLegacyScripts(context, names);
		if (process.platform === "win32") {
			await changeUserPath((value) => withoutFolder(value, path.dirname(scripts[0]), "win32"));
		}
		await fs.rm(launcherDir(context), { recursive: true, force: true });
		log(`removed ${names.launcher} for ${vscode.env.appName}; scripts were ${owners.join(", ")}`);
		if (others.length > 0) {
			vscode.window.showWarningMessage(
				`Beans left ${others.join(", ")} in place: another editor installed it, and runs it. Run "Beans: Remove terminal command from PATH" there to remove it.`,
			);
			return;
		}
		const removed = owners.includes("this editor") || removedLegacy;
		// Nothing left to do, so a passing word in the status bar rather than a toast.
		vscode.window.setStatusBarMessage(
			removed ? `Beans removed ${names.launcher}.` : `Beans found no ${names.launcher} to remove.`,
			5000,
		);
	} catch (error) {
		logError(`removing ${names.launcher}`, error);
		vscode.window.showErrorMessage(`Beans couldn't remove ${names.launcher} (${messageOf(error)}).`);
	}
}

/**
 * Brings an installed command up to date with this version of Beans and the
 * editor's current program, which an update can move; activate() calls it.
 * The script only names the files written here, so it stays as it is,
 * unless it's a beans-code that Beans 0.5.0 installed for a fork, which
 * moves to the fork's own name.
 */
export async function refreshLauncher(context: vscode.ExtensionContext, isDevelopment: boolean): Promise<void> {
	if (launcherRefusal(isDevelopment)) return;
	try {
		await fs.access(jobFilePath(context));
	} catch {
		return;
	}
	const names = await launcherNames();
	try {
		const paths = await writeLauncherFiles(context, names);
		await refreshScripts(context, names, paths);
	} catch (error) {
		logError(`refreshing ${names.launcher}`, error);
	}
}

/**
 * Carries out refreshPlan (launcher-script.ts): moves a beans-code that runs
 * this editor to the editor's own name, or writes a script that's missing,
 * and tells the user. Every window does this as it starts, so only the one
 * that did the work speaks.
 */
async function refreshScripts(context: vscode.ExtensionContext, names: Names, paths: LauncherPaths): Promise<void> {
	const own = scriptPaths(context, names.launcher);
	const legacy = names.launcher === LEGACY_LAUNCHER ? null : scriptPaths(context, LEGACY_LAUNCHER);
	const plan = refreshPlan(
		await ownersOf(own, paths.jobFile),
		legacy === null ? null : await ownersOf(legacy, paths.jobFile),
	);
	if (!plan.write) return;
	let created = false;
	for (const script of own) {
		// Taking another editor's place means writing over its script; otherwise
		// a script that's there now was written by another window just now.
		if (plan.replacesOther) await writeScript(script, paths);
		const wrote = plan.replacesOther || (await createScript(script, paths));
		created ||= wrote;
	}
	const moved = plan.removeLegacy && (await removeLegacyScripts(context, names));
	const appName = vscode.env.appName;
	const replaced = plan.replacesOther
		? ` It took the place of the ${names.launcher} another editor had installed.`
		: "";
	if (plan.notice === "renamed" && moved) {
		log(`renamed ${LEGACY_LAUNCHER} to ${names.launcher}`);
		vscode.window.showInformationMessage(
			`Beans renamed ${LEGACY_LAUNCHER} to ${names.launcher} for ${appName}, so it no longer takes VS Code's name. ${capitalized(usage(names))}.${replaced}`,
		);
	}
	if (plan.notice === "restored" && created) {
		log(`wrote ${names.launcher} again, which was missing`);
		vscode.window.showInformationMessage(
			`Beans set up ${names.launcher} again for ${appName}: the command was installed, but its script was missing. ${capitalized(usage(names))}, or run "Beans: Remove terminal command from PATH" if you don't want it.`,
		);
	}
}

function ownersOf(scripts: string[], jobFile: string): Promise<ScriptOwner[]> {
	return Promise.all(scripts.map((script) => scriptOwner(script, jobFile)));
}

/**
 * Removes the beans-code scripts that run this editor, when the editor's
 * own name is another, and says whether there were any.
 */
async function removeLegacyScripts(context: vscode.ExtensionContext, names: Names): Promise<boolean> {
	if (names.launcher === LEGACY_LAUNCHER) return false;
	let removed = false;
	for (const script of scriptPaths(context, LEGACY_LAUNCHER)) {
		if ((await scriptOwner(script, jobFilePath(context))) !== "this editor") continue;
		// Another window starting at the same moment may have removed it first.
		if (await removeIfThere(script)) removed = true;
	}
	return removed;
}

/** Removes the file, and says whether it was there to remove. */
async function removeIfThere(file: string): Promise<boolean> {
	try {
		await fs.rm(file);
		return true;
	} catch (error) {
		if (isRecord(error) && error.code === "ENOENT") return false;
		throw error;
	}
}

let cachedNames: Promise<Names> | undefined;

/** The names for this editor, from the editor's product.json, read once. */
function launcherNames(): Promise<Names> {
	cachedNames ??= fs
		.readFile(path.join(vscode.env.appRoot, "product.json"), "utf8")
		.then((text) => {
			const product: unknown = JSON.parse(text);
			return isRecord(product) ? product.applicationName : undefined;
		})
		// Without it, editorCommand goes by the URL scheme.
		.catch(() => undefined)
		.then((applicationName) => {
			const editor = editorCommand(applicationName, vscode.env.uriScheme);
			return { launcher: launcherNameFor(editor), editor };
		});
	return cachedNames;
}

/** Why the command can't be installed here, or null if it can. */
function launcherRefusal(isDevelopment: boolean): string | null {
	if (isDevelopment) {
		return "Beans doesn't install its terminal command from a pnpm dev window, which has its own relay. Run the command in an ordinary VS Code.";
	}
	if (currentEditor() === "theia") {
		return "Beans can't install its terminal command in Theia yet, only in VS Code and its forks. Use Beans: Relaunch with hints to start Theia with hints.";
	}
	// A Snap or Flatpak editor runs from a sandbox whose program path changes
	// with each update, and the terminal outside can't start it that way.
	if (process.env.SNAP || process.env.FLATPAK_ID) {
		return `Beans can't start a Snap or Flatpak install of ${vscode.env.appName} from a terminal, so it doesn't install its terminal command there. Use Beans: Relaunch with hints instead.`;
	}
	return null;
}

/**
 * Writes the job file and the relay copy the script runs, in this
 * extension's global storage folder, which keeps its path when Beans
 * updates, unlike the extension's own folder. The job goes first: an old
 * relay copy ignores a field it doesn't know, but a new one needs the new
 * job.
 */
async function writeLauncherFiles(context: vscode.ExtensionContext, names: Names): Promise<LauncherPaths> {
	const dir = launcherDir(context);
	await fs.mkdir(dir, { recursive: true });
	const { command, args, relayFile } = await relayJob("vscode");
	const job: LaunchJob = {
		command,
		args,
		relayFile,
		appName: vscode.env.appName,
		launcherName: names.launcher,
		editorCommand: names.editor ?? "",
	};
	const jobFile = jobFilePath(context);
	await replaceFile(jobFile, JSON.stringify(job, null, "\t"));
	const relay = path.join(dir, "cdp-relay.js");
	await replaceFile(relay, await fs.readFile(path.join(context.extensionPath, "dist", "cdp-relay.js"), "utf8"));
	return { program: command, relay, jobFile };
}

/**
 * Writes contents to file unless it already holds them. The script can read
 * the file at any moment, and every window writes it on activation, so the
 * new contents go to a file of their own first and then take its place
 * whole.
 */
async function replaceFile(file: string, contents: string): Promise<void> {
	if ((await fs.readFile(file, "utf8").catch(() => null)) === contents) return;
	const temporary = `${file}.${process.pid}.tmp`;
	await fs.writeFile(temporary, contents);
	await fs.rename(temporary, file);
}

function launcherDir(context: vscode.ExtensionContext): string {
	return path.join(context.globalStorageUri.fsPath, "launcher");
}

function jobFilePath(context: vscode.ExtensionContext): string {
	return path.join(launcherDir(context), "job.json");
}

/**
 * Where the scripts go, all in one folder: ~/.local/bin, which needs no
 * password, on macOS and Linux. On Windows a folder of Beans's own, which
 * gets added to PATH, with a batch file for cmd and PowerShell and a shell
 * script for Git Bash, which doesn't look for .cmd files.
 */
function scriptPaths(context: vscode.ExtensionContext, name: string): [string, ...string[]] {
	if (process.platform !== "win32") return [path.join(os.homedir(), ".local", "bin", name)];
	const bin = path.join(launcherDir(context), "bin");
	return [path.join(bin, `${name}.cmd`), path.join(bin, name)];
}

/** Writes the script, and says who had written the one it replaced. */
async function writeScript(script: string, paths: LauncherPaths): Promise<ScriptOwner> {
	const owner = await scriptOwner(script, paths.jobFile);
	if (owner === "not Beans") {
		throw new Error(`${script} already exists and Beans didn't write it, so Beans left it alone`);
	}
	await fs.mkdir(path.dirname(script), { recursive: true });
	await fs.writeFile(script, scriptText(script, paths));
	// writeFile only sets a mode on a new file.
	await fs.chmod(script, 0o755);
	return owner;
}

/**
 * Writes the script unless a file is already there, and says whether it
 * did: another window starting at the same moment may have just written it.
 */
async function createScript(script: string, paths: LauncherPaths): Promise<boolean> {
	await fs.mkdir(path.dirname(script), { recursive: true });
	try {
		await fs.writeFile(script, scriptText(script, paths), { flag: "wx", mode: 0o755 });
		return true;
	} catch (error) {
		if (isRecord(error) && error.code === "EEXIST") return false;
		throw error;
	}
}

function scriptText(script: string, paths: LauncherPaths): string {
	return script.endsWith(".cmd") ? cmdScript(paths) : posixScript(paths);
}

async function scriptOwner(script: string, jobFile: string): Promise<ScriptOwner> {
	let text: string;
	try {
		text = await fs.readFile(script, "utf8");
	} catch {
		return "missing";
	}
	if (scriptRunsJob(text, jobFile)) return "this editor";
	return text.includes(SCRIPT_MARKER) ? "other editor" : "not Beans";
}

/**
 * Says the command is installed and how to use it. When folder isn't in the
 * user's PATH, that includes the line that adds it, with a button to copy it.
 * replacedOther: the script took the place of one another editor had
 * installed under the same name.
 */
async function showInstalled(folder: string, names: Names, replacedOther: boolean): Promise<void> {
	const appName = vscode.env.appName;
	const installed = `Beans installed ${names.launcher}${replacedOther ? ", in place of the one another editor had installed" : ""}`;
	const start = `${usage(names)} to start ${appName} with hints.`;
	// A terminal inside the editor keeps the PATH the editor started with.
	if (process.platform === "win32") {
		vscode.window.showInformationMessage(
			`${installed}. Open a new terminal outside ${appName}, or restart ${appName}, and ${start}`,
		);
		return;
	}
	if (pathHasFolder(process.env.PATH ?? "", folder, process.platform)) {
		vscode.window.showInformationMessage(`${installed}. Open a new terminal and ${start}`);
		return;
	}
	const startupFile = `your shell's startup file, usually ${process.platform === "darwin" ? "~/.zshrc" : "~/.bashrc"}`;
	// A toast shows backticks as they are and drops line breaks, so the line goes
	// last, where nothing after it can be taken for part of it.
	const choice = await vscode.window.showInformationMessage(
		`${installed}, but ${folder} isn't in your PATH yet. Add a line to ${startupFile}, then open a new terminal and ${start} The line to add: ${PATH_LINE}`,
		COPY_LINE,
	);
	if (choice !== COPY_LINE) return;
	await vscode.env.clipboard.writeText(PATH_LINE);
	// The click closed the toast, and the instructions with it.
	vscode.window.showInformationMessage(
		`Beans copied the line. Paste it at the end of ${startupFile}, then open a new terminal and ${start}`,
	);
}

/** Puts ~/.local/bin, where scriptPaths has the script on macOS and Linux, in PATH. */
const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
const COPY_LINE = "Copy line";

/** How to use the command, lowercase, without a full stop: "run beans-codium in place of codium". */
function usage({ launcher, editor }: Names): string {
	return editor === undefined ? `run ${launcher}` : `run ${launcher} in place of ${editor}`;
}

function capitalized(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Changes the user's PATH on Windows, in the registry, where new terminals
 * read it. The value is read and written unexpanded, so entries such as
 * %USERPROFILE%\bin stay as they are; setx would also cut it at 1024
 * characters.
 */
async function changeUserPath(change: (value: string) => string): Promise<void> {
	const { stdout } = await powershell(
		"[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Item -Path 'HKCU:\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
	);
	const value = stdout.replace(/\r?\n$/, "");
	const changed = change(value);
	if (changed === value) return;
	// Setting a user variable through .NET tells running programs, Explorer
	// among them, that the environment changed, so terminals started from it
	// see the new PATH. A throwaway variable does it without touching PATH's type.
	await powershell(
		"New-ItemProperty -Path 'HKCU:\\Environment' -Name Path -PropertyType ExpandString -Value $env:BEANS_USER_PATH -Force | Out-Null; " +
			"[Environment]::SetEnvironmentVariable('BEANS_REFRESH', '1', 'User'); " +
			"[Environment]::SetEnvironmentVariable('BEANS_REFRESH', $null, 'User')",
		{ BEANS_USER_PATH: changed },
	);
}

function powershell(command: string, env: NodeJS.ProcessEnv = {}): Promise<{ stdout: string }> {
	return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
		env: { ...process.env, ...env },
		timeout: 20_000,
	});
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
