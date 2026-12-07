// The options VS Code's `code` command handles itself, in cli.js, before
// or instead of starting the app. beans-code starts the app directly, since
// that's the only way to hand it the debug pipe, so it can't honor these:
// --wait, for one, needs the command to stay and watch for the window to close.
const CLI_ONLY_OPTIONS = new Set([
	"-h",
	"--help",
	"-v",
	"--version",
	"-w",
	"--wait",
	"-s",
	"--status",
	"--list-extensions",
	"--show-versions",
	"--install-extension",
	"--uninstall-extension",
	"--update-extensions",
	"--locate-extension",
	"--locate-shell-integration-path",
	"--telemetry",
	"--add-mcp",
]);

// Subcommands, which `code` takes as its first argument.
const CLI_ONLY_COMMANDS = new Set(["tunnel", "serve-web"]);

/**
 * The first of args that only the `code` command understands, as the user
 * typed it, or undefined if beans-code can pass them all to the editor. "-"
 * reads a file from stdin, which `code` also does itself.
 */
export function cliOnlyArg(args: string[]): string | undefined {
	if (args[0] !== undefined && CLI_ONLY_COMMANDS.has(args[0])) return args[0];
	return args.find((arg) => arg === "-" || CLI_ONLY_OPTIONS.has(arg.split("=")[0] ?? arg));
}
