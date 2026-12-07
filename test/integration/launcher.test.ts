import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { relayFilePath } from "../../src/relay-connection";
import { EDITOR_KIND, startEditor, type Editor } from "./start-editor";

const WORKSPACE = path.join(import.meta.dirname, "workspace");

// beans-code is for VS Code and its forks; Beans refuses to install it in Theia.
describe.skipIf(EDITOR_KIND === "theia")("beans-code in a real VS Code", () => {
	let editor: Editor;

	beforeAll(async () => {
		editor = await startEditor(WORKSPACE, { launcher: true });
	});

	afterAll(async () => {
		await editor?.close();
	});

	it("starts VS Code with hints", async () => {
		const hinted = await editor.evaluate<number>(
			`document.querySelectorAll(".monaco-list-row[data-beans-hint]").length`,
		);
		expect(hinted).toBeGreaterThan(0);
	});

	it("opens a file in the running window, and leaves its relay in place", async () => {
		const relayFile = fs.readFileSync(relayFilePath(), "utf8");
		const run = await editor.runLauncher!([path.join(WORKSPACE, "b.txt")]);
		// Only an error of Beans's counts: Node may print warnings of its own.
		expect(run.code).toBe(0);
		expect(run.stderr).not.toContain("Beans");
		await editor.waitFor(
			`[...document.querySelectorAll(".tabs-container .tab .label-name")].some((label) => label.textContent === "b.txt")`,
			"b.txt to open in a tab",
		);
		// A second relay would have written its own address and token.
		expect(fs.readFileSync(relayFilePath(), "utf8")).toBe(relayFile);
	});
});
