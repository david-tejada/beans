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
	pathHasFolder,
	posixScript,
	SCRIPT_MARKER,
	scriptRunsJob,
	withFolder,
	withoutFolder,
	type LauncherPaths,
} from "./launcher-script";
import { log, logError } from "./output";
import { relayJob } from "./relaunch";

const run = promisify(execFile);

/**
 * Installs beans-code, a command that starts the editor with hints from a
 * terminal, as `code` starts it without: a script on PATH that runs a copy
 * of the relay in its launch mode (cdp-relay.ts).
 */
export async function installLauncher(context: vscode.ExtensionContext, isDevelopment: boolean): Promise<void> {
	const refusal = launcherRefusal(isDevelopment);
	if (refusal) {
		vscode.window.showWarningMessage(refusal);
		return;
	}
	try {
		const paths = await writeLauncherFiles(context);
		const scripts = scriptPaths(context);
		for (const script of scripts) await writeScript(script, paths);
		const folder = path.dirname(scripts[0]);
		if (process.platform === "win32") await changeUserPath((value) => withFolder(value, folder, "win32"));
		log(`installed beans-code at ${scripts.join(", ")}, for ${paths.program}`);
		vscode.window.showInformationMessage(installedMessage(folder));
	} catch (error) {
		logError("installing beans-code", error);
		vscode.window.showErrorMessage(`Beans couldn't install beans-code (${messageOf(error)}).`);
	}
}

/**
 * Removes what installLauncher wrote here. A beans-code that Beans didn't
 * write, or that another editor installed (they share ~/.local/bin), stays.
 */
export async function removeLauncher(context: vscode.ExtensionContext): Promise<void> {
	const scripts = scriptPaths(context);
	try {
		const owners = await Promise.all(scripts.map((script) => scriptOwner(script, jobFilePath(context))));
		const others = scripts.filter((_, index) => owners[index] === "other editor");
		for (const [index, script] of scripts.entries()) if (owners[index] === "this editor") await fs.rm(script);
		if (process.platform === "win32") {
			await changeUserPath((value) => withoutFolder(value, path.dirname(scripts[0]), "win32"));
		}
		await fs.rm(launcherDir(context), { recursive: true, force: true });
		log(`removed beans-code for ${vscode.env.appName}; scripts were ${owners.join(", ")}`);
		if (others.length > 0) {
			vscode.window.showWarningMessage(
				`Beans left ${others.join(", ")} in place: another editor installed it, and runs it. Run "Beans: Remove 'beans-code' command from PATH" there to remove it.`,
			);
			return;
		}
		const removed = owners.includes("this editor");
		// Nothing left to do, so a passing word in the status bar rather than a toast.
		vscode.window.setStatusBarMessage(
			removed ? "Beans removed beans-code." : "Beans found no beans-code to remove.",
			5000,
		);
	} catch (error) {
		logError("removing beans-code", error);
		vscode.window.showErrorMessage(`Beans couldn't remove beans-code (${messageOf(error)}).`);
	}
}

/**
 * Brings an installed beans-code up to date with this version of Beans and
 * the editor's current program, which an update can move; activate() calls
 * it. The script only names the files written here, so it stays as it is.
 */
export async function refreshLauncher(context: vscode.ExtensionContext, isDevelopment: boolean): Promise<void> {
	if (launcherRefusal(isDevelopment)) return;
	try {
		await fs.access(jobFilePath(context));
	} catch {
		return;
	}
	try {
		await writeLauncherFiles(context);
	} catch (error) {
		logError("refreshing beans-code", error);
	}
}

/** Why beans-code can't be installed here, or null if it can. */
function launcherRefusal(isDevelopment: boolean): string | null {
	if (isDevelopment) {
		return "Beans doesn't install beans-code from a pnpm dev window, which has its own relay. Run the command in an ordinary VS Code.";
	}
	if (currentEditor() === "theia") {
		return "Beans can't install beans-code in Theia yet, only in VS Code and its forks. Use Beans: Relaunch with hints to start Theia with hints.";
	}
	// A Snap or Flatpak editor runs from a sandbox whose program path changes
	// with each update, and the terminal outside can't start it that way.
	if (process.env.SNAP || process.env.FLATPAK_ID) {
		return `Beans can't start a Snap or Flatpak install of ${vscode.env.appName} from a terminal, so it doesn't install beans-code there. Use Beans: Relaunch with hints instead.`;
	}
	return null;
}

/**
 * Writes the relay copy and the job file the script runs, in this
 * extension's global storage folder, which keeps its path when Beans
 * updates, unlike the extension's own folder.
 */
async function writeLauncherFiles(context: vscode.ExtensionContext): Promise<LauncherPaths> {
	const dir = launcherDir(context);
	await fs.mkdir(dir, { recursive: true });
	const relay = path.join(dir, "cdp-relay.js");
	await replaceFile(relay, await fs.readFile(path.join(context.extensionPath, "dist", "cdp-relay.js"), "utf8"));
	const { command, args, relayFile } = await relayJob("vscode");
	const job: LaunchJob = { command, args, relayFile, appName: vscode.env.appName };
	const jobFile = jobFilePath(context);
	await replaceFile(jobFile, JSON.stringify(job, null, "\t"));
	return { program: command, relay, jobFile };
}

/**
 * Writes contents to file unless it already holds them. beans-code can read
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
function scriptPaths(context: vscode.ExtensionContext): [string, ...string[]] {
	if (process.platform !== "win32") return [path.join(os.homedir(), ".local", "bin", "beans-code")];
	const bin = path.join(launcherDir(context), "bin");
	return [path.join(bin, "beans-code.cmd"), path.join(bin, "beans-code")];
}

async function writeScript(script: string, paths: LauncherPaths): Promise<void> {
	if ((await scriptOwner(script, paths.jobFile)) === "not Beans") {
		throw new Error(`${script} already exists and Beans didn't write it, so Beans left it alone`);
	}
	await fs.mkdir(path.dirname(script), { recursive: true });
	await fs.writeFile(script, script.endsWith(".cmd") ? cmdScript(paths) : posixScript(paths));
	// writeFile only sets a mode on a new file.
	await fs.chmod(script, 0o755);
}

/** Who wrote the script: Beans here, Beans in another editor (another job file), someone else, or nobody. */
async function scriptOwner(
	script: string,
	jobFile: string,
): Promise<"this editor" | "other editor" | "not Beans" | "missing"> {
	let text: string;
	try {
		text = await fs.readFile(script, "utf8");
	} catch {
		return "missing";
	}
	if (scriptRunsJob(text, jobFile)) return "this editor";
	return text.includes(SCRIPT_MARKER) ? "other editor" : "not Beans";
}

function installedMessage(folder: string): string {
	const appName = vscode.env.appName;
	const usage = `run beans-code in place of code to start ${appName} with hints.`;
	// A terminal inside the editor keeps the PATH the editor started with.
	if (process.platform === "win32") {
		return `Beans installed beans-code. Open a new terminal outside ${appName}, or restart ${appName}, and ${usage}`;
	}
	const done = `Beans installed beans-code. Open a new terminal and ${usage}`;
	if (pathHasFolder(process.env.PATH ?? "", folder, process.platform)) return done;
	return `${done} ${folder} isn't in your PATH yet: add export PATH="$HOME/.local/bin:$PATH" to your shell's startup file, such as ~/.zshrc or ~/.bashrc.`;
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
