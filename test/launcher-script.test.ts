import { describe, expect, test } from "vite-plus/test";
import { cliOnlyArg } from "../src/launch-args";
import {
	cmdScript,
	editorCommand,
	launcherNameFor,
	refreshPlan,
	pathHasFolder,
	posixScript,
	scriptRunsJob,
	withFolder,
	withoutFolder,
} from "../src/launcher-script";

describe("posixScript", () => {
	test("runs the relay with the editor's program, quoting paths with spaces and quotes", () => {
		const script = posixScript({
			program: "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
			relay:
				"/Users/o'neil/Library/Application Support/Code/User/globalStorage/david-tejada.beans/launcher/cdp-relay.js",
			jobFile: "/Users/o'neil/job.json",
		});
		expect(script.split("\n")).toEqual([
			"#!/bin/sh",
			`# Written by Beans: starts the editor with hints. "Beans: Remove terminal command from PATH" removes it.`,
			"ELECTRON_RUN_AS_NODE=1 exec '/Applications/Visual Studio Code.app/Contents/MacOS/Code' " +
				String.raw`'/Users/o'\''neil/Library/Application Support/Code/User/globalStorage/david-tejada.beans/launcher/cdp-relay.js' ` +
				String.raw`--launch '/Users/o'\''neil/job.json' "$@"`,
			"",
		]);
	});
});

describe("cmdScript", () => {
	test("quotes paths and doubles % so cmd doesn't expand it", () => {
		const script = cmdScript({
			program: String.raw`C:\Users\Ana\AppData\Local\Programs\Microsoft VS Code\Code.exe`,
			relay: String.raw`C:\Users\Ana\AppData\Roaming\Code\User\globalStorage\david-tejada.beans\launcher\cdp-relay.js`,
			jobFile: String.raw`C:\Users\100%&me\job.json`,
		});
		expect(script.split("\r\n")).toEqual([
			"@echo off",
			`rem Written by Beans: starts the editor with hints. "Beans: Remove terminal command from PATH" removes it.`,
			"setlocal",
			"set ELECTRON_RUN_AS_NODE=1",
			String.raw`"C:\Users\Ana\AppData\Local\Programs\Microsoft VS Code\Code.exe" ` +
				String.raw`"C:\Users\Ana\AppData\Roaming\Code\User\globalStorage\david-tejada.beans\launcher\cdp-relay.js" ` +
				String.raw`--launch "C:\Users\100%%&me\job.json" %*`,
			"",
		]);
	});
});

describe("pathHasFolder", () => {
	test("finds the folder with or without a trailing slash", () => {
		expect(pathHasFolder("/usr/bin:/Users/ana/.local/bin/:/bin", "/Users/ana/.local/bin", "darwin")).toBe(true);
		expect(pathHasFolder("/usr/bin:/bin", "/Users/ana/.local/bin", "linux")).toBe(false);
	});

	test("ignores case on Windows only", () => {
		const folder = String.raw`C:\Users\Ana\Beans\bin`;
		expect(pathHasFolder(String.raw`C:\Windows;c:\users\ana\beans\bin\\`, folder, "win32")).toBe(true);
		expect(pathHasFolder("/users/ana/bin", "/Users/ana/bin", "linux")).toBe(false);
	});
});

describe("withFolder", () => {
	test("adds the folder at the end", () => {
		expect(withFolder(String.raw`%USERPROFILE%\bin;C:\tools`, String.raw`C:\beans`, "win32")).toBe(
			String.raw`%USERPROFILE%\bin;C:\tools;C:\beans`,
		);
		expect(withFolder(String.raw`C:\tools;`, String.raw`C:\beans`, "win32")).toBe(String.raw`C:\tools;C:\beans`);
		expect(withFolder("", String.raw`C:\beans`, "win32")).toBe(String.raw`C:\beans`);
	});

	test("leaves PATH alone when the folder is there", () => {
		expect(withFolder(String.raw`C:\BEANS;C:\tools`, String.raw`C:\beans`, "win32")).toBe(
			String.raw`C:\BEANS;C:\tools`,
		);
	});
});

describe("withoutFolder", () => {
	test("takes out every copy of the folder and keeps the rest as it was", () => {
		expect(
			withoutFolder(String.raw`C:\beans;%USERPROFILE%\bin;c:\Beans\;C:\tools`, String.raw`C:\beans`, "win32"),
		).toBe(String.raw`%USERPROFILE%\bin;C:\tools`);
		expect(withoutFolder(String.raw`C:\tools`, String.raw`C:\beans`, "win32")).toBe(String.raw`C:\tools`);
	});
});

describe("scriptRunsJob", () => {
	const paths = { program: "/Apps/Code", relay: "/data/o'neil/cdp-relay.js", jobFile: "/data/o'neil/job.json" };

	test("knows a script it wrote for this job file, of either kind", () => {
		expect(scriptRunsJob(posixScript(paths), "/data/o'neil/job.json")).toBe(true);
		expect(scriptRunsJob(cmdScript(paths), "/data/o'neil/job.json")).toBe(true);
	});

	test("tells apart another editor's script, and one Beans didn't write", () => {
		expect(scriptRunsJob(posixScript(paths), "/data/insiders/job.json")).toBe(false);
		expect(scriptRunsJob("#!/bin/sh\nexec code '/data/o'\\''neil/job.json'\n", "/data/o'neil/job.json")).toBe(false);
	});
});

describe("cliOnlyArg", () => {
	test("finds the first option only the code command handles, with or without a value", () => {
		expect(cliOnlyArg(["notes.md", "--wait"])).toBe("--wait");
		expect(cliOnlyArg(["-w", "--version"])).toBe("-w");
		expect(cliOnlyArg(["--install-extension=pokey.command-server"])).toBe("--install-extension=pokey.command-server");
		expect(cliOnlyArg(["-"])).toBe("-");
	});

	test("finds a subcommand only as the first argument", () => {
		expect(cliOnlyArg(["tunnel", "--name", "box"])).toBe("tunnel");
		expect(cliOnlyArg(["./tunnel"])).toBeUndefined();
	});

	test("lets through what the editor reads itself", () => {
		expect(cliOnlyArg([".", "--new-window", "--goto", "src/a.ts:3", "--diff", "a", "b"])).toBeUndefined();
		expect(cliOnlyArg([])).toBeUndefined();
	});
});

describe("editorCommand", () => {
	test("is the editor's applicationName from product.json", () => {
		expect(editorCommand("code", "vscode")).toBe("code");
		expect(editorCommand("code-insiders", "vscode-insiders")).toBe("code-insiders");
		expect(editorCommand("codium", "vscodium")).toBe("codium");
	});

	test("falls back to the URL scheme, with VS Code's mapped to its command", () => {
		expect(editorCommand(undefined, "vscode")).toBe("code");
		expect(editorCommand(undefined, "vscode-insiders")).toBe("code-insiders");
		expect(editorCommand(undefined, "cursor")).toBe("cursor");
		expect(editorCommand("My Editor", "vscodium")).toBe("vscodium");
		expect(editorCommand("-rf", "cursor")).toBe("cursor");
	});

	test("is undefined when neither makes a command name, and the command is beans-editor", () => {
		expect(editorCommand(42, "my scheme")).toBeUndefined();
		expect(launcherNameFor(undefined)).toBe("beans-editor");
		expect(launcherNameFor("codium")).toBe("beans-codium");
	});
});

describe("refreshPlan", () => {
	test("moves a 0.5.0 beans-code that runs this editor to its own name, and says so", () => {
		expect(refreshPlan(["missing"], ["this editor"])).toEqual({
			write: true,
			removeLegacy: true,
			notice: "renamed",
			replacesOther: false,
		});
	});

	test("takes the place of another editor's same-named script to move, and says so", () => {
		expect(refreshPlan(["other editor"], ["this editor"])).toEqual({
			write: true,
			removeLegacy: true,
			notice: "renamed",
			replacesOther: true,
		});
	});

	test("writes a missing script again, as when another editor took over beans-code first", () => {
		expect(refreshPlan(["missing"], ["other editor"])).toEqual({
			write: true,
			removeLegacy: false,
			notice: "restored",
			replacesOther: false,
		});
		// On Windows one of the two scripts can be missing.
		expect(refreshPlan(["this editor", "missing"], null)).toEqual({
			write: true,
			removeLegacy: false,
			notice: "restored",
			replacesOther: false,
		});
	});

	test("leaves things as they are when the scripts are this editor's", () => {
		const nothing = { write: false, removeLegacy: false, notice: null, replacesOther: false };
		expect(refreshPlan(["this editor"], null)).toEqual(nothing);
		expect(refreshPlan(["this editor"], ["other editor"])).toEqual(nothing);
	});

	test("leaves another editor's script, and a file Beans didn't write, alone", () => {
		const nothing = { write: false, removeLegacy: false, notice: null, replacesOther: false };
		expect(refreshPlan(["other editor"], null)).toEqual(nothing);
		expect(refreshPlan(["other editor"], ["missing"])).toEqual(nothing);
		expect(refreshPlan(["not Beans"], ["this editor"])).toEqual(nothing);
	});
});
