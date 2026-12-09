// Runs as plain Node, started by relaunch.ts (or scripts/dev.mts) with a
// RelayJob as its argument. Waits for the editor's main process to exit,
// starts the editor again with a debug pipe, and relays Chrome DevTools
// Protocol messages between that pipe and Beans in each window. Exits when
// the editor does. beans-code starts it from a terminal instead (LAUNCH).
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { editorFreeEnv } from "./editor-env";
import { cliOnlyArg } from "./launch-args";
import {
	DETACH,
	frame,
	isRelayAddress,
	isToken,
	LAUNCH,
	parseMessage,
	readMessages,
	RELAY_PROTOCOL,
	type RelayAddress,
} from "./relay-protocol";
import { isRecord } from "./shared/guards";

/** What the relay is asked to do. Without pid it starts the editor at once, for development. */
export interface RelayJob {
	/** The editor process to wait for before starting the new one. */
	pid?: number;
	command: string;
	args: string[];
	/** Where to write the relay's address and token. */
	relayFile: string;
}

/** What the terminal command's job file holds (launcher.ts writes it): a job without pid, and names for messages. */
export interface LaunchJob {
	command: string;
	args: string[];
	relayFile: string;
	appName: string;
	/** The terminal command that runs this job, such as beans-codium. */
	launcherName: string;
	/** The editor's own terminal command, such as codium, for what only it can do; "" when there's no telling. */
	editorCommand: string;
}

const PIPE_FLAG = "--remote-debugging-pipe";

// An editor that hands its arguments to one already running quits within a
// second or two; one that starts for real runs for longer than this.
const HANDOFF_MS = 5000;

main();

function main(): void {
	if (process.argv[2] === LAUNCH) {
		launch(process.argv[3] ?? "", process.argv.slice(4)).then(
			() => process.exit(0),
			(error: unknown) => {
				console.error(error instanceof Error ? error.message : String(error));
				process.exit(1);
			},
		);
		return;
	}
	if (process.argv[3] === DETACH) {
		startDetached(process.argv[2] ?? "");
		return;
	}
	const job = parseJob(process.argv[2]);
	// Errors go in a log next to the relay file, since the relay has no terminal.
	const logFile = path.join(path.dirname(job.relayFile), "beans-relay.log");
	const log = (error: unknown) => appendLog(logFile, error);
	// When the relay dies, the pipe closes and the editor quits with it, so an
	// error anywhere here is logged and the relay goes on holding the pipe.
	process.on("uncaughtException", log);
	const start = () => startEditorWithRelay(job, log);
	if (job.pid === undefined) start();
	else whenExited(job.pid, start);
}

/**
 * Starts the editor with hints from a terminal, for beans-code, which
 * launcher.ts installs. userArgs are what the user typed after beans-code,
 * such as a folder to open. Resolves once the editor runs, or has handed
 * userArgs to one already running with hints; rejects with a message for
 * the terminal otherwise.
 */
async function launch(jobFile: string, userArgs: string[]): Promise<void> {
	const job = readLaunchJob(jobFile);
	const cliOnly = cliOnlyArg(userArgs);
	if (cliOnly !== undefined) {
		throw new Error(
			job.editorCommand === ""
				? `Beans can't pass ${cliOnly} to ${job.appName}: only its own command-line tool handles it. Use that for this.`
				: `Beans can't pass ${cliOnly} to ${job.appName}: only the ${job.editorCommand} command handles it. Use ${job.editorCommand} for that.`,
		);
	}
	const env = editorFreeEnv(process.env);
	// A second relay would replace the running one's relay file and leave it
	// unreachable, so an editor that already has hints only gets the
	// arguments: the new process hands them to it and quits, as `code` does.
	if (await relayAnswers(job.relayFile)) {
		const args = job.args.filter((arg) => arg !== PIPE_FLAG);
		await spawnDetached(job.command, [...args, ...userArgs], env);
		return;
	}
	const relayJob: RelayJob = { command: job.command, args: [...job.args, ...userArgs], relayFile: job.relayFile };
	const relay = await spawnDetached(process.execPath, [process.argv[1] ?? "", JSON.stringify(relayJob)], {
		...env,
		ELECTRON_RUN_AS_NODE: "1",
	});
	const exitCode = await exitCodeWithin(relay, HANDOFF_MS);
	if (exitCode === null) return;
	// The relay exits with the editor's code. 0 this soon means an editor
	// already running without hints took the arguments and the new one quit;
	// anything else, that the editor failed, or never started (the relay logs
	// why then).
	if (exitCode !== 0) {
		const log = path.join(path.dirname(job.relayFile), "beans-relay.log");
		throw new Error(
			`Beans started ${job.appName}, but it quit at once, with exit code ${exitCode}. If ${log} exists, it may say why.`,
		);
	}
	throw new Error(
		`Beans found ${job.appName} already running without hints, so it opened there. Run "Beans: Relaunch with hints" in it, or quit it and run ${job.launcherName} again.`,
	);
}

function readLaunchJob(jobFile: string): LaunchJob {
	let value: unknown;
	try {
		value = JSON.parse(fs.readFileSync(jobFile, "utf8"));
	} catch {
		throw new Error(`Beans can't read ${jobFile}. Run "Beans: Install terminal command in PATH" in the editor again.`);
	}
	if (!isLaunchJob(value)) {
		throw new Error(
			`Beans can't make sense of ${jobFile}. Run "Beans: Install terminal command in PATH" in the editor again.`,
		);
	}
	return value;
}

function isLaunchJob(value: unknown): value is LaunchJob {
	return (
		isRecord(value) &&
		typeof value.command === "string" &&
		Array.isArray(value.args) &&
		value.args.every((arg) => typeof arg === "string") &&
		typeof value.relayFile === "string" &&
		typeof value.appName === "string" &&
		typeof value.launcherName === "string" &&
		typeof value.editorCommand === "string"
	);
}

/** Whether a relay is listening at the address in relayFile. */
async function relayAnswers(relayFile: string): Promise<boolean> {
	let address: string;
	try {
		const contents: unknown = JSON.parse(fs.readFileSync(relayFile, "utf8"));
		if (!isRelayAddress(contents)) return false;
		address = contents.address;
	} catch {
		return false;
	}
	return new Promise((resolve) => {
		const socket = net.connect(address);
		socket.once("connect", () => {
			socket.end();
			resolve(true);
		});
		socket.once("error", () => resolve(false));
	});
}

/** The child's exit code if it exits before ms have passed, else null. */
function exitCodeWithin(child: ChildProcess, ms: number): Promise<number | null> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(null), ms);
		child.once("exit", (code) => {
			clearTimeout(timer);
			// Killed by a signal: not a clean quit.
			resolve(code ?? 1);
		});
	});
}

/**
 * Starts the relay again as a detached process, prints its pid, and exits.
 * Theia kills every process under its plugin host when it quits, which
 * would take the waiting relay with it; the copy started here has this
 * process as its parent, and once this exits, none.
 */
function startDetached(jobText: string): void {
	spawnDetached(process.execPath, [process.argv[1] ?? "", jobText], process.env).then(
		(child) => {
			process.stdout.write(String(child.pid));
			process.exit(0);
		},
		() => process.exit(1),
	);
}

/** Starts a process that outlives this one, and resolves once it runs. */
function spawnDetached(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<ChildProcess> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { detached: true, stdio: "ignore", env });
		child.once("spawn", () => {
			// This process can exit without waiting for it.
			child.unref();
			resolve(child);
		});
		child.once("error", reject);
	});
}

function parseJob(text: string | undefined): RelayJob {
	const value: unknown = text === undefined ? undefined : JSON.parse(text);
	if (!isRelayJob(value)) throw new Error("cdp-relay needs a job: { pid?, command, args, relayFile } as JSON");
	return value;
}

function isRelayJob(value: unknown): value is RelayJob {
	return (
		isRecord(value) &&
		(value.pid === undefined || typeof value.pid === "number") &&
		typeof value.command === "string" &&
		Array.isArray(value.args) &&
		value.args.every((arg) => typeof arg === "string") &&
		typeof value.relayFile === "string"
	);
}

/**
 * Calls then once the process is gone. Gives up after two minutes, for
 * example when the quit was canceled.
 */
function whenExited(pid: number, then: () => void): void {
	const deadline = Date.now() + 2 * 60 * 1000;
	const timer = setInterval(() => {
		if (isRunning(pid)) {
			if (Date.now() > deadline) process.exit();
			return;
		}
		clearInterval(timer);
		then();
	}, 500);
}

// Signal 0 checks that the process exists without touching it. EPERM means
// it exists but belongs to someone else.
function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return isRecord(error) && error.code === "EPERM";
	}
}

/**
 * Starts the editor with --remote-debugging-pipe, then lets Beans reach that
 * pipe through a local socket guarded by a token, which it writes to
 * relayFile. Only this user can read relayFile, so only this user's programs
 * can connect.
 */
function startEditorWithRelay({ command, args, relayFile }: RelayJob, log: (error: unknown) => void): void {
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	// Chromium reads the pipe's commands from the 4th stream and writes
	// replies to the 5th.
	const editor = spawn(command, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env });
	// With no editor there's no pipe to hold, so the relay has nothing to do.
	editor.once("error", (error) => {
		log(error);
		process.exit(1);
	});
	// The socket and relay file only make sense once the editor is running.
	editor.once("spawn", () => holdPipe(editor, relayFile, log));
}

/** Serves the editor's pipe to Beans until the editor exits, then cleans up and exits. */
function holdPipe(editor: ChildProcess, relayFile: string, log: (error: unknown) => void): void {
	const toEditor = editor.stdio[3];
	const fromEditor = editor.stdio[4];
	if (!(toEditor instanceof Writable) || !(fromEditor instanceof Readable)) {
		log(new Error("the editor was started without its pipe"));
		process.exit(1);
	}
	// The pipes break when the editor goes; its "exit" takes it from there.
	toEditor.on("error", () => {});
	fromEditor.on("error", () => {});

	const token = crypto.randomBytes(32).toString("hex");
	const { address, socketDir } = listenAddress();
	const relay = createRelay(toEditor, fromEditor, token, log);
	const server = net.createServer(relay.addClient);
	// Without the socket Beans can't connect, but the editor still runs.
	server.on("error", log);
	server.listen(address, () => writeRelayFile(relayFile, { address, token, protocol: RELAY_PROTOCOL }));

	const cleanUp = (exitCode = 0) => {
		try {
			removeRelayFile(relayFile, token);
			if (socketDir) fs.rmSync(socketDir, { recursive: true, force: true });
		} finally {
			process.exit(exitCode);
		}
	};
	// The relay exits with the editor's code, so beans-code can tell an
	// editor that failed from one that handed its arguments on (launch).
	// Killed by a signal, it has none.
	editor.on("exit", (code) => cleanUp(code ?? 1));
	// Nothing signals a detached relay, but `pnpm dev` kills its relay when it
	// stops; exiting closes the pipe and the editor with it.
	process.on("SIGTERM", () => cleanUp());
	process.on("SIGINT", () => cleanUp());
}

/**
 * A fresh socket address. On macOS and Linux, a socket file in a new folder
 * only this user can open (mkdtemp makes it mode 0700), kept short because
 * socket paths are limited to about 103 characters. On Windows, a named pipe,
 * which the token protects instead.
 */
function listenAddress(): { address: string; socketDir?: string } {
	const name = crypto.randomBytes(8).toString("hex");
	if (process.platform === "win32") return { address: `\\\\.\\pipe\\beans-${name}` };
	const socketDir = fs.mkdtempSync(path.join(os.tmpdir(), "beans-"));
	return { address: path.join(socketDir, "relay.sock"), socketDir };
}

/**
 * Passes messages from every client to the editor's pipe, and each reply back
 * to the client that asked. Clients pick their own message ids, so the relay
 * renumbers them on the way in and restores them on the way out. Events
 * (messages without an id) are dropped, since Beans doesn't use them.
 */
function createRelay(
	toEditor: Writable,
	fromEditor: Readable,
	token: string,
	log: (error: unknown) => void,
): { addClient: (socket: net.Socket) => void } {
	let nextId = 0;
	const pending = new Map<number, { socket: net.Socket; id: number | undefined }>();

	readMessages(fromEditor, (text) => {
		const message = parseMessage(text);
		const request = message?.id === undefined ? undefined : pending.get(message.id);
		if (!message || !request) return;
		pending.delete(message.id!);
		if (!request.socket.destroyed) request.socket.write(frame({ ...message, id: request.id }));
	});

	function addClient(socket: net.Socket): void {
		let trusted = false;
		socket.on("error", () => {});
		readMessages(socket, (text) => {
			if (!trusted) {
				trusted = isToken(text, token);
				if (!trusted) socket.destroy();
				return;
			}
			const message = parseMessage(text);
			// A client that doesn't speak JSON is dropped, like one without the token.
			if (!message) {
				log(new Error("a client sent a message that isn't JSON"));
				socket.destroy();
				return;
			}
			const id = ++nextId;
			pending.set(id, { socket, id: message.id });
			toEditor.write(frame({ ...message, id }));
		});
	}

	return { addClient };
}

// Removing the file first makes sure the new one is created with mode 0600.
function writeRelayFile(relayFile: string, contents: RelayAddress): void {
	fs.rmSync(relayFile, { force: true });
	fs.writeFileSync(relayFile, JSON.stringify(contents), { mode: 0o600 });
}

// A relay started by a later relaunch may already have written its own file
// by the time this editor exits, so only the file with this token is removed.
function removeRelayFile(relayFile: string, token: string): void {
	try {
		const contents: unknown = JSON.parse(fs.readFileSync(relayFile, "utf8"));
		if (isRelayAddress(contents) && contents.token === token) fs.rmSync(relayFile);
	} catch {}
}

/** Appends an error to the relay's log, which only this user can read. Never throws. */
function appendLog(logFile: string, error: unknown): void {
	try {
		const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
		fs.appendFileSync(logFile, `${new Date().toISOString()} ${text}\n`, { mode: 0o600 });
	} catch {}
}
