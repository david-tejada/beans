import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { downloadAndUnzipVSCode, SilentReporter } from "@vscode/test-electron";
import { connectToRelay, relayFilePath, setUserDataDir, type RelayClient } from "../../src/relay-connection";
import type { Editor as EditorKind } from "../../src/shared/types";
import { theiaProgram } from "./theia-program";

const ROOT = path.resolve(import.meta.dirname, "../..");
const RELAY = path.join(ROOT, "dist", "cdp-relay.js");

// Chromium stops animation frames and slows timers in a window it thinks
// can't be seen: covered by other windows, or in the background. Beans
// relabels on animation frames, so a test window that something covers
// would stop updating its hints. These switches, which browser automation
// tools use too, keep the window rendering. MacWebContentsOcclusion is the
// macOS occlusion check in older Chromium (VS Code 1.90's); later ones
// don't have it, and an unknown feature name is ignored.
const KEEP_RENDERING = [
	"--disable-backgrounding-occluded-windows",
	"--disable-renderer-backgrounding",
	"--disable-background-timer-throttling",
	"--disable-features=MacWebContentsOcclusion",
];
const WAIT_MS = 60_000;
const POLL_MS = 200;

/** The editor the integration test runs in: $BEANS_TEST_EDITOR, "theia" or "vscode" (the default). */
export const EDITOR_KIND: EditorKind = process.env.BEANS_TEST_EDITOR === "theia" ? "theia" : "vscode";

/** A key for Input.dispatchKeyEvent: what the page's keydown sees. */
export interface Key {
	key: string;
	code: string;
	keyCode: number;
	ctrl?: boolean;
	alt?: boolean;
	shift?: boolean;
	/** Cmd on macOS. */
	meta?: boolean;
	/** Keys that type a character send it too, so inputs take it. */
	text?: string;
}

export const KEYS = {
	F1: { key: "F1", code: "F1", keyCode: 112 },
	Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
	Escape: { key: "Escape", code: "Escape", keyCode: 27 },
} satisfies Record<string, Key>;

/** A keybinding to a command, with the arguments a Talon command would pass. */
export interface Keybinding {
	/** In VS Code's form, like "ctrl+alt+9"; Theia reads the same. */
	key: string;
	command: string;
	args?: unknown;
}

/** An editor running this checkout, reached through Beans's own relay, like the extension reaches it. */
export interface Editor {
	/** Runs an expression in the workbench page and returns its value; a promise is awaited. */
	evaluate<T>(expression: string): Promise<T>;
	/** Polls an expression in the page until it is truthy, and returns that value. */
	waitFor<T>(expression: string, what: string, timeoutMs?: number): Promise<T>;
	/** Presses a key in the window, as a user would. */
	press(key: Key): Promise<void>;
	/** Types text into whatever has the focus. */
	type(text: string): Promise<void>;
	/** Clicks the middle of the element the selector matches, with the mouse, as a user would. */
	click(selector: string): Promise<void>;
	/** Replaces the profile's keybindings; the editor picks them up on its own. */
	setKeybindings(bindings: Keybinding[]): void;
	/** Replaces the profile's settings; the editor picks them up on its own. */
	setSettings(settings: object): void;
	/** Quits the editor and removes its temporary profile. */
	close(): Promise<void>;
	/** Runs beans-code with args, as a user would in a terminal. Only an editor started with { launcher: true } has it. */
	runLauncher?(args: string[]): Promise<LauncherRun>;
}

/** How a beans-code run ended: its exit code and what it wrote to the terminal. */
export interface LauncherRun {
	code: number | null;
	stderr: string;
}

export interface StartOptions {
	/** Start the editor through beans-code's launch mode, as a terminal does, instead of the relay's start-now mode. */
	launcher?: boolean;
}

/**
 * Starts EDITOR_KIND on the workspace with Beans from this checkout, through
 * the relay's start-now mode, and waits for the hints to appear in the
 * Explorer. The editor is downloaded: see the setups below for which version.
 */
export async function startEditor(workspace: string, options: StartOptions = {}): Promise<Editor> {
	const setup = SETUPS[EDITOR_KIND];
	// The real path: on macOS the temporary folder is behind a symlink, and
	// Theia doesn't see changes to its keymaps under one.
	const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "beans-test-")));
	const launch = await setup.prepare(home, workspace);
	setUserDataDir(launch.dataDir);
	const relayFile = relayFilePath();

	const relay = options.launcher
		? await startThroughLauncher(launch, path.join(home, "job.json"), relayFile, workspace)
		: startRelay(launch, relayFile);
	// A test runner that dies mid-way (a timed-out hook) would leave the editor behind.
	process.once("exit", relay.kill);
	let client: RelayClient | undefined;
	const stop = async () => {
		// Browser.close quits the editor; the relay sees it exit, cleans up and
		// exits too. If that doesn't happen, the relay is killed, which closes
		// the pipe under the editor.
		await client?.send("Browser.close").catch(() => {});
		const killer = setTimeout(relay.kill, 10_000);
		await relay.exited;
		clearTimeout(killer);
		process.off("exit", relay.kill);
		client?.close();
		// The editor may still be writing its profile for a moment after the kill path.
		fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
	};
	// The relay's log, for when it or the editor didn't start.
	const relayLog = () => {
		const log = path.join(launch.dataDir, "beans-relay.log");
		return fs.existsSync(log) ? `\n${fs.readFileSync(log, "utf8")}` : "";
	};

	try {
		// connectToRelay fails until the relay has written its file in full.
		client = await Promise.race([
			until(() => connectToRelay(), "the relay to start"),
			relay.exited.then(() => {
				throw new Error(`the relay exited before it answered${relayLog()}`);
			}),
		]);
		const sessionId = await attachToWorkbench(client, setup.isWorkbench);
		const editor = makeEditor(client, sessionId, launch, stop);
		if (relay.runLauncher) editor.runLauncher = relay.runLauncher;
		await setup.ready(editor);
		return editor;
	} catch (error) {
		const log = relayLog();
		await stop();
		throw log ? new Error(`${error instanceof Error ? error.message : String(error)}${log}`, { cause: error }) : error;
	}
}

/** The relay that holds the editor's pipe, as the test sees it. */
interface RelayProcess {
	/** Resolves once the relay has exited, which it does when the editor quits. */
	exited: Promise<void>;
	/** Stops the relay, which closes the pipe and the editor with it. */
	kill: () => void;
	runLauncher?: (args: string[]) => Promise<LauncherRun>;
}

/** Starts the relay in its start-now mode, as the test's own child. */
function startRelay(launch: Launch, relayFile: string): RelayProcess {
	const job = { command: launch.command, args: launch.args, relayFile };
	const relay = spawn(process.execPath, [RELAY, JSON.stringify(job)], {
		stdio: ["ignore", "ignore", "inherit"],
		env: { ...process.env, ...launch.env },
	});
	return {
		exited: new Promise((resolve) => relay.once("exit", () => resolve())),
		kill: () => relay.kill("SIGTERM"),
	};
}

/**
 * Starts the editor as beans-code does: writes the job file the extension
 * would install, and runs the relay's launch mode with the workspace as the
 * user's argument. That relay is detached and its pid unknown, so the test
 * learns it has exited from its relay file, which it removes on the way out.
 */
async function startThroughLauncher(
	launch: Launch,
	jobFile: string,
	relayFile: string,
	workspace: string,
): Promise<RelayProcess> {
	const args = launch.args.filter((arg) => arg !== workspace);
	writeJson(jobFile, {
		command: launch.command,
		args,
		relayFile,
		appName: "VS Code",
		launcherName: "beans-code",
		editorCommand: "code",
	});
	const run = await runLauncherMode(jobFile, [workspace], launch.env);
	if (run.code !== 0) throw new Error(`beans-code exited with ${run.code}: ${run.stderr}`);
	// Later runs get the job an installed beans-code has, which names the
	// profile but not this checkout: given --extensionDevelopmentPath again, a
	// running VS Code reloads its development window instead of opening the
	// file in it. Linux CI still needs the sandbox switches to start at all.
	const userJobFile = path.join(path.dirname(jobFile), "user-job.json");
	const profileArgs = args.filter(
		(arg) => arg === "--remote-debugging-pipe" || arg.startsWith("--user-data-dir=") || arg.endsWith("-sandbox"),
	);
	writeJson(userJobFile, {
		command: launch.command,
		args: profileArgs,
		relayFile,
		appName: "VS Code",
		launcherName: "beans-code",
		editorCommand: "code",
	});
	const runLauncher = (userArgs: string[]) => runLauncherMode(userJobFile, userArgs, launch.env);
	let killed = false;
	return {
		exited: relayFileGone(relayFile, () => killed),
		// With no pid to signal, Browser.close is the only way to stop it, so
		// this only stops waiting for it.
		kill: () => {
			killed = true;
		},
		runLauncher,
	};
}

/** Resolves once the relay file has been written and removed again, or stopped() is true. */
async function relayFileGone(relayFile: string, stopped: () => boolean): Promise<void> {
	let seen = false;
	for (;;) {
		const exists = fs.existsSync(relayFile);
		seen ||= exists;
		if ((seen && !exists) || stopped()) return;
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	}
}

function runLauncherMode(jobFile: string, args: string[], env: Record<string, string> = {}): Promise<LauncherRun> {
	const launcher = spawn(process.execPath, [RELAY, "--launch", jobFile, ...args], {
		stdio: ["ignore", "ignore", "pipe"],
		env: { ...process.env, ...env },
	});
	let stderr = "";
	launcher.stderr.setEncoding("utf8");
	launcher.stderr.on("data", (chunk: string) => (stderr += chunk));
	return new Promise((resolve) => launcher.once("exit", (code) => resolve({ code, stderr })));
}

/** How to start one editor, find its window and know Beans is running in it. */
interface Setup {
	/** Makes a fresh profile in home, with Beans from this checkout, and says how to start the editor. */
	prepare(home: string, workspace: string): Promise<Launch>;
	isWorkbench: (url: string) => boolean;
	/** Waits until the Explorer shows with hints, opening it if the editor doesn't. */
	ready(editor: Editor): Promise<void>;
}

interface Launch {
	command: string;
	args: string[];
	env?: Record<string, string>;
	/** Where Beans and the relay look for the relay file: the folder setUserDataDir takes. */
	dataDir: string;
	setKeybindings: (bindings: Keybinding[]) => void;
	setSettings: (settings: object) => void;
}

const SETUPS: Record<EditorKind, Setup> = {
	// VS Code stable, or $VSCODE_VERSION, cached in .vscode-test/.
	vscode: {
		async prepare(home, workspace) {
			const program = await downloadAndUnzipVSCode({
				version: process.env.VSCODE_VERSION ?? "stable",
				reporter: new SilentReporter(),
			});
			const userDataDir = path.join(home, "user-data");
			fs.mkdirSync(path.join(userDataDir, "User"), { recursive: true });
			return {
				command: program,
				args: [
					"--remote-debugging-pipe",
					`--user-data-dir=${userDataDir}`,
					`--extensions-dir=${path.join(home, "extensions")}`,
					`--extensionDevelopmentPath=${ROOT}`,
					"--disable-workspace-trust",
					"--disable-updates",
					"--skip-welcome",
					"--skip-release-notes",
					"--no-cached-data",
					...KEEP_RENDERING,
					// Electron's sandbox doesn't work on the CI runners (microsoft/vscode#84238).
					...(process.platform === "linux" ? ["--no-sandbox", "--disable-gpu-sandbox"] : []),
					workspace,
				],
				dataDir: userDataDir,
				setKeybindings(bindings) {
					writeJson(path.join(userDataDir, "User", "keybindings.json"), bindings);
				},
				setSettings(settings) {
					writeJson(path.join(userDataDir, "User", "settings.json"), settings);
				},
			};
		},
		isWorkbench: (url) => url.startsWith("vscode-file://"),
		async ready(editor) {
			await editor.waitFor(
				`typeof window.__beans === "object" && document.querySelectorAll(".monaco-list-row[data-beans-hint]").length > 0`,
				"Beans to hint the Explorer",
			);
		},
	},
	// Theia IDE: see theia-program.ts for which. Its configuration folder,
	// THEIA_CONFIG_DIR, holds its settings, its plugins and the relay file,
	// so a temporary one keeps the run apart from the user's Theia. Beans is
	// a plugin there, linked to this checkout.
	theia: {
		async prepare(home, workspace) {
			const program = await theiaProgram();
			const configDir = path.join(home, "theia");
			fs.mkdirSync(path.join(configDir, "plugins"), { recursive: true });
			fs.symlinkSync(ROOT, path.join(configDir, "plugins", "beans"), "junction");
			// Settings a test sets go on top of these. With explorer.autoReveal
			// on, as it is by default, Theia's Explorer selects the open file
			// alone whenever the focus moves to an editor from elsewhere, which
			// undoes a selection a test has just made. When that happens
			// varies: in our runs 1.76 had the focus in the editor after a
			// click in the Explorer opened a file, and 1.77 left it in the
			// Explorer.
			const baseSettings = {
				"security.workspace.trust.enabled": false,
				"workbench.startupEditor": "none",
				"explorer.autoReveal": false,
			};
			const settingsFile = path.join(configDir, "settings.json");
			writeJson(settingsFile, baseSettings);
			return {
				command: program,
				// The workspace goes first: Theia reads its arguments with yargs,
				// which takes a word after a bare flag such as
				// --disable-gpu-sandbox for that flag's value, and then opens no
				// folder.
				args: [
					workspace,
					"--remote-debugging-pipe",
					...KEEP_RENDERING,
					`--user-data-dir=${path.join(home, "user-data")}`,
					...(process.platform === "linux" ? ["--no-sandbox", "--disable-gpu-sandbox"] : []),
				],
				env: { THEIA_CONFIG_DIR: configDir },
				dataDir: configDir,
				setKeybindings(bindings) {
					writeJson(
						path.join(configDir, "keymaps.json"),
						bindings.map(({ key, command, args }) => ({ keybinding: key, command, args })),
					);
				},
				setSettings(settings) {
					writeJson(settingsFile, { ...baseSettings, ...settings });
				},
			};
		},
		// The frontend's page; the splash screen Theia shows while starting is a page too.
		isWorkbench: (url) => /\/lib\/frontend\/index\.html(?:[?#]|$)/.test(url),
		async ready(editor) {
			await editor.waitFor(`typeof window.__beans === "object"`, "Beans to load in Theia");
			// The left side panel stays collapsed until a view opens in it, so
			// press Show Explorer until the panel shows. Theia ignores keys for
			// a moment after the page loads. The key toggles the Explorer, so
			// it's pressed only while the panel is hidden, not while the
			// Explorer's files are still loading.
			const mac = process.platform === "darwin";
			const showExplorer = { key: "E", code: "KeyE", keyCode: 69, shift: true, ctrl: !mac, meta: mac };
			const explorerShown = `!!document.querySelector("#theia-left-side-panel:not(.lm-mod-hidden) #files")`;
			await until(async () => {
				if (await editor.evaluate<boolean>(explorerShown)) return true;
				await editor.press(showExplorer);
				return editor.waitFor<boolean>(explorerShown, "the Explorer", 2000).catch(() => false);
			}, "the Explorer to show");
			try {
				await editor.waitFor(
					`document.querySelectorAll("#files .theia-TreeNode[data-beans-hint]").length > 0`,
					"Beans to hint the Explorer",
				);
			} catch (error) {
				// Say what the Explorer shows instead: no folder open, rows without
				// hints (a renamed class), or nothing.
				const shown = await editor
					.evaluate<string>(
						`JSON.stringify({
							title: document.title,
							rows: document.querySelectorAll("#files .theia-TreeNode").length,
							hinted: document.querySelectorAll("[data-beans-hint]").length,
							explorer: document.querySelector("#files")?.innerText.slice(0, 300) ?? null,
						})`,
					)
					.catch(() => "nothing: the page didn't answer");
				throw new Error(`${error instanceof Error ? error.message : String(error)}; the page shows ${shown}`, {
					cause: error,
				});
			}
		},
	},
};

function writeJson(file: string, value: unknown): void {
	fs.writeFileSync(file, JSON.stringify(value, null, "\t"));
}

/** The workbench page's session, once the window exists. */
async function attachToWorkbench(client: RelayClient, isWorkbench: (url: string) => boolean): Promise<string> {
	interface TargetInfo {
		targetId: string;
		type: string;
		url: string;
	}
	const targetId = await until(async () => {
		const { targetInfos } = await client.send<{ targetInfos: TargetInfo[] }>("Target.getTargets");
		return targetInfos.find((target) => target.type === "page" && isWorkbench(target.url))?.targetId;
	}, "the editor's window");
	const { sessionId } = await client.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
	return sessionId;
}

function makeEditor(client: RelayClient, sessionId: string, launch: Launch, stop: () => Promise<void>): Editor {
	interface Evaluation {
		result: { value?: unknown };
		exceptionDetails?: { text: string; exception?: { description?: string } };
	}
	const editor: Editor = {
		async evaluate<T>(expression: string): Promise<T> {
			const { result, exceptionDetails } = await client.send<Evaluation>(
				"Runtime.evaluate",
				{ expression, returnByValue: true, awaitPromise: true },
				sessionId,
			);
			if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
			// The caller names the shape of what its expression returns.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion
			return result.value as T;
		},
		waitFor<T>(expression: string, what: string, timeoutMs = WAIT_MS): Promise<T> {
			return until(() => editor.evaluate<T>(expression), what, timeoutMs);
		},
		async press(key: Key): Promise<void> {
			const modifiers = (key.alt ? 1 : 0) | (key.ctrl ? 2 : 0) | (key.meta ? 4 : 0) | (key.shift ? 8 : 0);
			const event = {
				key: key.key,
				code: key.code,
				windowsVirtualKeyCode: key.keyCode,
				nativeVirtualKeyCode: key.keyCode,
				modifiers,
			};
			const type = key.text === undefined ? "rawKeyDown" : "keyDown";
			await client.send("Input.dispatchKeyEvent", { type, ...event, text: key.text }, sessionId);
			await client.send("Input.dispatchKeyEvent", { type: "keyUp", ...event }, sessionId);
		},
		async type(text: string): Promise<void> {
			await client.send("Input.insertText", { text }, sessionId);
		},
		async click(selector: string): Promise<void> {
			const point = await editor.evaluate<{ x: number; y: number } | null>(
				`(() => {
					const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
					return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
				})()`,
			);
			if (!point) throw new Error(`Nothing to click: ${selector}`);
			// Theia's tab bars act on pointer events, which an element's click() doesn't send.
			for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
				const button = type === "mouseMoved" ? "none" : "left";
				await client.send("Input.dispatchMouseEvent", { type, ...point, button, clickCount: 1 }, sessionId);
			}
		},
		setKeybindings: launch.setKeybindings,
		setSettings: launch.setSettings,
		async close(): Promise<void> {
			await stop();
		},
	};
	return editor;
}

/** Polls until the check returns a truthy value, and returns it. Fails after the timeout, naming what it waited for. */
async function until<T>(check: () => T | Promise<T>, what: string, timeoutMs = WAIT_MS): Promise<NonNullable<T>> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		let value: T | undefined;
		try {
			value = await check();
		} catch {
			// Not ready yet: a relay file half written, a page not loaded.
		}
		if (value) return value;
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	}
}
