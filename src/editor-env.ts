/**
 * env without the variables the editor sets for its child processes.
 * Inherited, they'd make a new editor run as plain Node or try to join the
 * old instance, and NODE_CHANNEL_FD, which Theia's plugin host has, would
 * make the relay look for an IPC channel it doesn't have. A terminal inside
 * the editor has some of them too.
 */
export function editorFreeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(env).filter(
			// VSCODE_PORTABLE is the user's own: it points portable installs at their data folder.
			([name]) =>
				name === "VSCODE_PORTABLE" ||
				!(
					name.startsWith("VSCODE_") ||
					name.startsWith("ELECTRON_") ||
					name.startsWith("NODE_CHANNEL_") ||
					name === "THEIA_PARENT_PID"
				),
		),
	);
}
