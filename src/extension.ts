import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import { currentEditor, editorOf, setEditor } from "./editor";
import { callPage, injectAll, type PageFiles } from "./inject";
import { installLauncher, refreshLauncher, removeLauncher } from "./launcher";
import { createOutput, log } from "./output";
import { userDataDir } from "./paths";
import { relaunch, reportError, setDevelopment, warnIfRelayOutdated } from "./relaunch";
import { setUserDataDir } from "./relay-connection";
import {
	hintFrom,
	isRecord,
	resizeRequestFrom,
	scrollChannelText,
	scrollDirectionFrom,
	scrollPlaceFrom,
	SELECTION_HINT,
} from "./requests";
import { toHintSpacing } from "./hint-spacing";
import type { PageSettings, ResizeRequest } from "./shared/types";
import { registerTargetCommands } from "./target-commands";

/** What inject needs about the page: the files to run and the status bar item that carries requests. */
interface Page {
	files: PageFiles;
	channelId: string;
}

export function activate(context: vscode.ExtensionContext): void {
	context.subscriptions.push(createOutput());
	const editor = editorOf(vscode.env.uriScheme);
	setEditor(editor);
	setUserDataDir(userDataDir(context.globalStorageUri.fsPath));
	const page: Page = {
		files: {
			script: path.join(context.extensionPath, "dist", "beans.js"),
			style: path.join(context.extensionPath, "media", "beans.css"),
		},
		// VS Code gives a status bar item the DOM id <extension id>.<item id>,
		// Theia status-bar-<item id>.
		channelId: editor === "theia" ? "status-bar-channel" : `${context.extension.id}.channel`,
	};
	const channel = createChannel();
	context.subscriptions.push(channel);
	const isDevelopment = context.extensionMode === vscode.ExtensionMode.Development;

	context.subscriptions.push(
		vscode.commands.registerCommand("beans.pick", (letters: unknown) => {
			// Letters pick a sidebar row, numbers a Command Palette row.
			const hint = hintFrom(letters);
			if (hint) send(channel, "pick", hint);
		}),
		vscode.commands.registerCommand("beans.rowPoint", rowPoint),
		vscode.commands.registerCommand("beans.toggle", () => send(channel, "toggle")),
		vscode.commands.registerCommand("beans.scroll", (direction: unknown, letters: unknown, where: unknown) =>
			scroll(channel, direction, letters, where),
		),
		vscode.commands.registerCommand("beans.resize", async (request: unknown) => {
			const parsed = resizeRequestFrom(request);
			if (parsed) await resize(parsed);
			else warn("that resize request names nothing to resize");
		}),
		// { quiet: true } skips the message saying how many windows got the script.
		vscode.commands.registerCommand("beans.inject", (options: unknown) =>
			inject(page, channel, { quiet: isRecord(options) && options.quiet === true }),
		),
		vscode.commands.registerCommand("beans.relaunch", relaunch),
		vscode.commands.registerCommand("beans.installLauncher", () => installLauncher(context, isDevelopment)),
		vscode.commands.registerCommand("beans.removeLauncher", () => removeLauncher(context)),
		vscode.commands.registerCommand("beans.slot", slot),
		// A changed setting reaches the windows through a fresh injection.
		vscode.workspace.onDidChangeConfiguration((event) => {
			const changed = ["beans.hintSpacing", "beans.stableHints", "beans.tabHints"].some((name) =>
				event.affectsConfiguration(name),
			);
			if (changed) void inject(page, channel, { quiet: true });
		}),
	);

	registerTargetCommands(context);
	setDevelopment(isDevelopment);
	if (isDevelopment) watchPageFiles(page, channel, context);

	void inject(page, channel, { quiet: true });
	void refreshLauncher(context, isDevelopment);
	void warnIfRelayOutdated();
}

/**
 * While developing (pnpm dev), re-injects the page script and stylesheet
 * whenever the build rewrites them, in place of running Beans: Inject.
 * Polling, since the bundler replaces the files rather than editing them.
 */
function watchPageFiles(page: Page, channel: vscode.StatusBarItem, context: vscode.ExtensionContext): void {
	let timer: NodeJS.Timeout | undefined;
	for (const file of Object.values(page.files)) {
		fs.watchFile(file, { interval: 300 }, () => {
			clearTimeout(timer);
			timer = setTimeout(() => void inject(page, channel, { quiet: true }), 300);
		});
		context.subscriptions.push({ dispose: () => fs.unwatchFile(file) });
	}
}

export function deactivate(): void {}

/**
 * Creates the status bar item that carries requests to the hint script.
 *
 * The extension host can't reach the page, but VS Code renders the item's
 * text in the page, where the script watches it. Each window has its own
 * status bar, so a request only reaches the window that got the command.
 * It's shown once the page has the rule that hides it (inject).
 */
function createChannel(): vscode.StatusBarItem {
	const channel = vscode.window.createStatusBarItem("channel", vscode.StatusBarAlignment.Left, -10000);
	channel.name = "Beans channel";
	channel.text = "beans:0:idle:";
	return channel;
}

let counter = 0;

/** Sends a request to the page. The counter makes repeated requests distinct. */
function send(channel: vscode.StatusBarItem, command: "pick" | "toggle" | "scroll", arg = ""): void {
	counter += 1;
	channel.text = `beans:${counter}:${command}:${arg}`;
}

/**
 * Sends a scroll to the page. direction: "up", "down", "top" or "bottom".
 * letters: optional hint of a row in the list to scroll. where, without a
 * hint: "left" or "right" for that editor split, "bar" for the sidebar, or
 * nothing for the focused document. It has its own argument, since "up" is
 * a hint too.
 */
function scroll(channel: vscode.StatusBarItem, direction: unknown, letters: unknown, where: unknown): void {
	const to = scrollDirectionFrom(direction);
	const place = scrollPlaceFrom(where);
	if (!place) {
		// Only a beans-talon newer or older than the extension sends one.
		warn(
			`beans-talon asked to scroll "${String(where)}", which this version of Beans doesn't know. Update the Beans extension, and pull beans-talon (\`git pull\` in its folder), so they match`,
		);
		return;
	}
	if (!to) return;
	const hint = hintFrom(letters);
	// The page can't tell the host it found nothing, so the host says it.
	if (place === "document" && !hint && !isEditorOpen()) {
		log(
			`scroll: no editor is open, so there's no document to scroll unless a quick pick is open; "upper bar" and "downer bar" scroll the sidebar`,
		);
	}
	send(channel, "scroll", scrollChannelText({ direction: to, hint, place }));
}

/** Whether any editor tab is open; true when the editor can't say, as an older Theia might not. */
function isEditorOpen(): boolean {
	const groups = vscode.window.tabGroups as vscode.TabGroups | undefined;
	return groups?.all.some((group) => group.tabs.length > 0) ?? true;
}

/**
 * Returns where to right-click the row with this hint, as { x, y } fractions
 * of the focused window's width and height, for Talon to click there. Warns
 * and returns null when there's no such row.
 */
async function rowPoint(letters: unknown): Promise<{ x: number; y: number } | null> {
	const hint = hintFrom(letters);
	if (!hint) return null;
	let point;
	try {
		point = await callPage("rowPoint", hint);
	} catch (error) {
		await reportError(error);
		return null;
	}
	if (!point) warn(hint === SELECTION_HINT ? "no selected row is on screen" : `no row with hint ${hint.toUpperCase()}`);
	return point ?? null;
}

/** Switches to the editor tab with this hint in the focused window, and says when there's none. */
async function slot(letters: unknown): Promise<void> {
	const hint = hintFrom(letters);
	if (!hint) return;
	if (currentEditor() === "theia") {
		warn("tab hints don't work in Theia yet; open the file from Open Editors in the Explorer instead");
		return;
	}
	if (!vscode.workspace.getConfiguration("beans").get<boolean>("tabHints", true)) {
		warn("tab hints are off; turn on the beans.tabHints setting to use them");
		return;
	}
	let found;
	try {
		found = await callPage("slot", hint);
	} catch (error) {
		await reportError(error);
		return;
	}
	if (!found) warn(`no tab with hint ${hint.toUpperCase()}`);
}

/** Resizes a part or a sidebar view in the focused window, and says when it couldn't. */
async function resize(request: ResizeRequest): Promise<void> {
	let result;
	try {
		result = await callPage("resize", request);
	} catch (error) {
		await reportError(error);
		return;
	}
	// VS Code stops a sash at the sizes the views on either side allow.
	if ("problem" in result) warn(result.problem);
	else if (request.to !== undefined && Math.abs(result.after - request.to) > 1) {
		warn(`the ${result.name} stopped at ${result.after}px`);
	} else if (request.by && result.after === result.before) {
		warn(`the ${result.name} can't get any ${request.by > 0 ? "bigger" : "smaller"}`);
	}
}

function warn(message: string): void {
	vscode.window.showWarningMessage(`Beans: ${message}.`);
}

/**
 * Injects the hint script into every window, and explains what to do when
 * that fails. Resolves to whether it could.
 */
async function inject(page: Page, channel: vscode.StatusBarItem, { quiet }: { quiet: boolean }): Promise<boolean> {
	try {
		const count = await injectAll(page.files, page.channelId, settings());
		channel.show();
		if (!quiet) vscode.window.showInformationMessage(`Beans injected its script into ${count} window(s).`);
		return true;
	} catch (error) {
		await reportError(error);
		return false;
	}
}

/** The user's settings for the page (see injectAll). */
function settings(): PageSettings {
	const config = vscode.workspace.getConfiguration("beans");
	return {
		hintSpacing: toHintSpacing(config.get<string>("hintSpacing", "default")),
		stableHints: config.get<boolean>("stableHints", false),
		tabHints: config.get<boolean>("tabHints", true),
	};
}
