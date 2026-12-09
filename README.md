# Beans

Beans puts letter hints on every row of the VS Code sidebars (Explorer, Search, Source Control, Outline, Run and Debug, Extensions…), and on the headers of the views in them, so you can drive them by voice with [Talon](https://talonvoice.com). Say "bean air" to open the row marked A, or to expand or collapse the view whose header has that hint. The Command Palette and other quick picks get number hints: "bean 3". Editor tabs get letters of their own, which they keep while they're open: "slot cap" switches to the tab marked C, in whichever split it is, even when it's scrolled out of the tab strip.

![Hints on the Explorer rows](media/screenshot.png)

Beyond clicking, you can right-click a row, scroll a document or a list, resize the sidebars and the panel, and act on files and folders by hint: "bean open bat and cap", "bean move harp past ink to drum", "bean stage air". Wherever a hint goes, "this" stands for the selected rows, so you don't have to find a letter: "bean split this", "downer this".

I use Beans every day on macOS, and people use it on Windows and Linux too.

## Requirements

- [Talon](https://talonvoice.com)
- The [Talon community](https://github.com/talonhub/community) repo in your Talon user folder
- The [command-server](https://marketplace.visualstudio.com/items?itemName=pokey.command-server) extension, which lets Talon run VS Code commands
- [beans-talon](https://github.com/david-tejada/beans-talon), the Talon commands for Beans

## Install

1. Install Beans from the VS Code Marketplace.
2. Clone the Talon commands into your Talon user folder (`~/.talon/user` on macOS and Linux, `%APPDATA%\Talon\user` on Windows):

   ```bash
   cd ~/.talon/user
   git clone https://github.com/david-tejada/beans-talon
   ```

3. Run **Beans: Relaunch with hints** from the Command Palette, or click **Relaunch with hints** in the warning Beans shows when it can't reach VS Code. VS Code quits and starts again, and the hints appear.

Run **Relaunch with hints** again each time you start VS Code another way, such as from the Dock, or start it from a terminal with `beans-code` (below). VS Code only opens the debug pipe Beans needs for the process that starts it, and its `argv.json` can't set the flag.

### Start VS Code with hints from a terminal

Run **Beans: Install terminal command in PATH** once, then type `beans-code` in a terminal where you'd type `code`: `beans-code .` opens the current folder in VS Code with hints. It takes the files and folders `code` takes, and the flags VS Code itself reads, such as `--new-window`, `--goto` and `--diff`. The ones only the `code` command handles, such as `--wait`, `--version` and `--install-extension`, it refuses, so use `code` for those, and as git's editor. On macOS and Linux the command goes in `~/.local/bin`, and Beans tells you if that folder isn't in your PATH yet. On Windows it goes in a folder of Beans's own, as a batch file and as a script for Git Bash, and Beans adds that folder to your PATH: open a terminal outside VS Code, or restart VS Code, before you use it.

If VS Code is already running with hints, `beans-code` opens what you named there, as `code` does. If it's running without hints, it opens there too, and `beans-code` tells you to run **Relaunch with hints** in it. **Beans: Remove terminal command from PATH** takes it away.

In a fork of VS Code the command is named after the fork's own: `beans-code-insiders` in VS Code Insiders, `beans-codium` in VSCodium, `beans-cursor` in Cursor. Each editor gets its own, side by side, and Remove only takes away its own. A `beans-code` that Beans 0.5.0 installed from a fork moves to the fork's name the next time the fork starts, and Beans tells you. It doesn't work with Snap or Flatpak installs, or in Theia.

## What Beans does to VS Code

Extensions can't touch VS Code's interface, so Beans works around that. I want you to know exactly how before you install it:

- **It drives the workbench through VS Code's debug pipe.** VS Code is built on Chromium, which can be started with a private debug pipe (`--remote-debugging-pipe`). Through it, Beans runs its hint script and styles in each VS Code window, using the Chrome DevTools Protocol. It doesn't change any file inside VS Code, so the app's signature and updates stay intact.
- **Relaunch quits and restarts VS Code.** **Beans: Relaunch with hints** quits VS Code the normal way and starts it again. Unsaved changes come back from the backups VS Code keeps while you edit (tested on macOS); if `files.hotExit` is `"off"`, VS Code asks you to save them first.
- **A small relay process runs alongside VS Code.** Relaunch starts a detached Node process (run by VS Code's own Electron) that waits for VS Code to quit, starts it again with the debug pipe, and holds the pipe for as long as VS Code runs. It exits when VS Code does. If it's stopped first, VS Code closes too, because the pipe closes, so an error inside the relay is written to `beans-relay.log` in VS Code's user data folder and the relay carries on. If you cancel the quit, it gives up after two minutes, or sooner when you run Relaunch again, which replaces it. `beans-code` starts the same relay, from a copy Beans keeps in its storage folder, and the relay starts VS Code at once. A relay keeps running through a Beans update until VS Code quits; if the new Beans can't talk to it, Beans says so and offers to relaunch.
- **A hidden status bar item carries requests.** When Talon runs a Beans command, the extension writes the request into a status bar item that Beans' styles hide, and the hint script in the page watches its text. Each window has its own status bar, so a request only reaches the focused window.
- **Only you can reach the relay.** VS Code opens no network port. The relay listens on a local socket in a new folder only your user account can open (a named pipe on Windows), and drops any connection that doesn't first send a random token. It writes the socket's address and the token to `beans-relay.json` in VS Code's user data folder, readable only by you, and removes it when VS Code exits. So other user accounts and sandboxed apps can't connect. Programs running as you could, but they could already control VS Code in other ways, such as by editing an installed extension.

### Platforms and editors

Beans is tested on macOS with VS Code, and people use it on Windows and Linux. Forks of VS Code such as VSCodium should work but haven't been tried. Snap and Flatpak installs on Linux may not restart with **Relaunch with hints**. Forks that change VS Code's interface can rename the CSS classes Beans relies on (listed in `src/page/selectors.ts`), which hides hints in those views.

Beans also works in the Eclipse Theia IDE desktop app, tested on macOS with Theia IDE 1.76. Theia only borrows VS Code's extension API: its sidebars are its own, so Beans has a second set of class names for them, in the same `src/page/selectors.ts`. Relaunch closes Theia's window, which quits it, and the relay file goes in Theia's configuration folder (`~/.theia-ide`). Most commands work as they do in VS Code. Moving files goes through VS Code's file API rather than the Explorer's cut and paste, so Theia can't undo it. Resizing, expanding more than one level, collapsing a file's folder and tab hints don't work in Theia yet, and Beans says so when you ask. Theia in a browser can't work, since there's no debug pipe to reach. The integration test runs in Theia too, on every pull request against Theia IDE 1.76.1 and weekly against the newest release, so a Theia release that breaks hints is noticed.

## Commands

The Talon commands are in [`beans-talon/`](beans-talon), mirrored to the [beans-talon](https://github.com/david-tejada/beans-talon) repo that users clone: the words in `beans.talon`, the target grammar in `beans.py`. The commands below that aren't in the Command Palette are meant to be called by Talon, through command-server.

- **Pick** (`beans.pick`): "bean <letters>" clicks a sidebar row, "bean <number>" a Command Palette row.
- **Right-click** (`beans.rowPoint`): "bean righty <letters>" right-clicks a sidebar row or view header, opening its context menu. On macOS, VS Code opens the menu at the real cursor, so a fake event can't place it: `beans.rowPoint` returns where the row is, as fractions of the window's width and height (title bar included, when VS Code uses the native one), and Talon moves the mouse there and right-clicks. The mouse stays on the row. The menu is native, so it has no hints: choose an item with the arrow keys, or type the start of its name, then press Enter.
- **Toggle** (`beans.toggle`): "bean toggle" shows or hides the hints.
- **Scroll** (`beans.scroll`, takes `"up"`, `"down"`, `"top"` or `"bottom"`, then a hint or `""`, then where: `""`, `"left"`, `"right"` or `"bar"`): the same words as Rango. "downer" and "upper" scroll the document in the focused editor split, even while the focus is in the sidebar or the terminal; "downer left" and "downer right" the left or right split, without moving the focus; "downer bar" (or "downer side", since "bar" can sound like "bat") the tallest sidebar list; "downer bill" the sidebar list holding that row. "upper all" and "downer all" go to the top and the bottom, followed by any of those. An open quick pick takes every scroll, "left" and "right" included. A scroll moves 80% of the view, in whole rows or lines, keeping at least one in sight; where rows differ in height, as in a notebook or Settings, it moves a plain 80%. The page sends wheel events, so it moves Settings too, and should move diff editors and notebooks, but not webview editors such as the Markdown preview or images. Floating editor windows aren't reached: Beans only runs in the main window, so "downer" there scrolls the main window's split. With `workbench.list.smoothScrolling` on, a list's scroll falls a little short. A document moves exactly, with these exceptions. From an `editor.mouseWheelScrollSensitivity` of 2.4 (on VS Code 1.90, 2.4 times the screen's pixel ratio), every wheel event moves at least 2 pixels, so a scroll can land a pixel off (two from 4.8); at 0.1 or less, it can stop a pixel short. Past 500,000px (about 27,800 lines of 18px), near an end that lies just past one of the points where Monaco renumbers its lines, every 500,000px, a scroll can stop up to a line from that end, since the two look the same from the page. With `editor.smoothScrolling` on, a scroll can now and then land a pixel off. `editor.inertialScroll` isn't supported. The left split is the one furthest left, the right split the one furthest right: with three side by side, the outer two. When two are stacked on that side, it's the one level with the focused split, else the top one.
- **Slot** (`beans.slot`, takes a tab's letters): "slot <letters>" switches to the editor tab with those letters. See [Tab hints](#tab-hints).
- **Inject** (`beans.inject`) runs the hint script again in every window. Beans also runs it when a command reaches a window that doesn't have the script, and asks you to say the command again.
- **Relaunch** (`beans.relaunch`) quits VS Code and starts it again with the debug pipe, held by `cdp-relay.js`. The relay gives up after two minutes if the quit is canceled, and is replaced by the next Relaunch.
- **Install terminal command** (`beans.installLauncher`) and **Remove terminal command** (`beans.removeLauncher`) put `beans-code`, or a fork's own command, on your PATH and take it away. See [Start VS Code with hints from a terminal](#start-vs-code-with-hints-from-a-terminal).

### "this"

Anywhere you say a hint, you can say "this" for the selected rows instead: "bean expand this", "bean move this to drum", "bean righty this", "view this bigger", "downer this". beans-talon sends the hint `"this"`, which no real hint can be.

- **Which selection.** The sidebar list that has the keyboard focus. When the focus is elsewhere, such as in the editor, the Explorer's selection; else the first sidebar list that has one. When the list has no selected row on screen, Beans says so (a target, right-click and resize do; "bean this" and "downer this" stay silent, as they do for a hint that isn't on screen).
- **Every row or the first.** In a target, "this" is every selected row. Where a command takes one row (pick, right-click, scroll, resize, rename, new file, new folder, find in, a move's destination), and as the end of a range ("this past drum"), it's the first selected row. "bean this" clicks it, which leaves only that row selected.
- **Only the rows on screen.** The sidebar lists only draw the rows on screen, so Beans can't see selected rows that are scrolled away. When it can tell the selection may go on past the screen, what happens depends on the command:

  | Commands                                                                                       | When the selection may go on past the screen                                                            |
  | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
  | delete, move (what's moved), discard, stage, unstage                                           | Beans does nothing and says why: these change files or Git, and would change only part of the selection |
  | open, split, copy path, copy local, expand, collapse, parent, select, reveal, diff             | Beans uses the selected rows on screen, and says that's all it used                                     |
  | rename, new file, new folder, find in, a move's destination, and everything that takes one row | Beans uses the first selected row, as always                                                            |

  Beans can tell when a selected row sits at the top or bottom edge of the list with more rows beyond it, so a selection that ends exactly on the edge row counts too: scroll until a row past each end of the selection shows. It can also tell when a selected row is drawn just past the edge, as Theia does, and, in VS Code, when only one of several selected rows shows. The same goes for "this" as a range's end ("bean delete this past drum"). It can't tell when rows selected one by one, far apart, are scrolled away while others show; then "this" is the ones that show.

### Resize commands

`beans.resize` takes `{ target, by }` (steps, negative to shrink), `{ target, to }` (pixels) or `{ target, max: true }`. The target is `"sidebar"`, `"secondary"` (the secondary sidebar), `"panel"`, or `{ hint }` for the sidebar view holding that row or header. It drags the divider in the page like a mouse would, so VS Code keeps the new size as if you'd dragged it. A step is 60px for a width and 44px (two rows) for a height. A collapsed view is expanded first. When VS Code stops the divider short, because a view is at its smallest or largest, Beans says where it stopped.

| Talon                                                  | What it does                                         |
| ------------------------------------------------------ | ---------------------------------------------------- |
| bar bigger [N] / bar smaller [N]                       | Sidebar width, by N steps (1 if left out)            |
| bar size N                                             | Sidebar width, to N pixels                           |
| right bar bigger / smaller / size                      | The same for the secondary sidebar                   |
| panel bigger [N] / panel smaller [N] / panel size N    | Height of the bottom panel (width if it's on a side) |
| view H bigger [N] / view H smaller [N] / view H size N | Height of the sidebar view holding hint H            |
| view H max                                             | That view as tall as it can go                       |

"right bar" is the secondary sidebar, which is on the right unless you've moved the primary sidebar there. If you have, you can change the words in your copy of `beans.talon`.

### Tab hints

Every editor tab, in every split, gets letters in a pill before its name. Tab letters are apart from the sidebar's, so a tab can be A while a row is A too: "slot air" switches to the tab, "bean air" clicks the row. A tab keeps its letters for as long as it's open, whatever `beans.stableHints` says: closing or opening another tab doesn't change them, and a tab scrolled out of its tab strip still has them, so you can say them without scrolling to it. `beans.slot` activates the tab in the page, as a click would, so the strip scrolls to show it.

The pill is as wide as its letters. Tabs sized to fit their name (`workbench.editor.tabSizing` `"fit"`, the default) show it between the file icon and the name, and grow by its width. Tabs that keep their width (`"shrink"` or `"fixed"`, and pinned tabs with `workbench.editor.pinnedTabSizing` `"shrink"`) show it in place of the file icon, so the name keeps its room; without a file icon theme there's no icon to replace, and the name shows a little less. A compact pinned tab (`workbench.editor.pinnedTabSizing` `"compact"`) shows its letters in place of its icon too. `bean toggle` hides tab hints with the rest.

| Talon          | What it does                                                     |
| -------------- | ---------------------------------------------------------------- |
| slot <letters> | Switches to the tab with those letters, in whichever split it is |

What doesn't work yet:

- With `workbench.editor.showTabs` set to `"single"` or `"none"`, there are no tabs to hint.
- Beans tells tabs apart by their split and their file's name, so two tabs with the same name in one split, such as two `index.ts` files or a file and its diff, can trade letters when one of them closes.
- Renaming a file, or saving it under a new name, can change its tab's letters.
- A tab dragged to another split gets new letters there.
- Floating editor windows get no hints.
- Reloading the window forgets the letters, and so does changing a Beans setting.
- Theia's tabs get no hints.

### Target commands

These take one object, `{ target }`, where a target is `{ items: [{ hint } | { from, to }] }`. In Talon, a target is hints and ranges joined with "and": "harp past ink and made" is H to I, plus M. Ranges include both ends. "this" is the selected rows (see above). Rows that aren't files, such as search matches, are skipped with a warning. The extension reads the rows' paths from the page through the debug pipe.

| Talon                                | Command                                            | What it does                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| bean open T                          | `beans.open`                                       | Opens files, toggles folders                                                                                                                                                                                                                                                                                            |
| bean split T                         | `beans.split`                                      | Opens files to the side                                                                                                                                                                                                                                                                                                 |
| bean delete T                        | `beans.delete`                                     | Moves to the Trash with the Explorer's own delete and confirmation; Cmd+Z (Ctrl+Z on Windows and Linux) in the Explorer undoes it. Rows from other views are deleted after Beans asks, into the Trash where there is one; in a remote window, or with `files.enableTrash` off, the question says the delete is for good |
| bean move T to T / to root           | `beans.move` (`destination`: a target or `"root"`) | Moves into that folder, or the folder of that file, with the Explorer's cut and paste; Cmd+Z or Ctrl+Z in the Explorer undoes it. Moves to root, and rows from other views, use an edit that can't be undone                                                                                                            |
| bean copy path T / bean copy local T | `beans.copyPath`, `beans.copyRelativePath`         | One path per line                                                                                                                                                                                                                                                                                                       |
| bean expand T [deep N]               | `beans.expand` (`levels`)                          | Expands rows in any view, such as folders, Search files, Outline symbols or view headers (a header only when said by its own hint or as a range's end, not from inside a range). Explorer folders go N levels deep, skipping folders that `files.exclude` hides                                                         |
| bean collapse T                      | `beans.collapse`                                   | Collapses rows in any view, as expand does                                                                                                                                                                                                                                                                              |
| bean parent T                        | `beans.collapseParent`                             | Collapses the folder holding each item                                                                                                                                                                                                                                                                                  |
| bean select T                        | `beans.select`                                     | Selects the rows in the Explorer                                                                                                                                                                                                                                                                                        |
| bean reveal T                        | `beans.revealInFinder`                             | Reveals in Finder, File Explorer, or the Linux file manager                                                                                                                                                                                                                                                             |
| bean stage T / bean unstage T        | `beans.stage`, `beans.unstage`                     | Through the Git extension's API                                                                                                                                                                                                                                                                                         |
| bean discard T                       | `beans.discard`                                    | Discards changes after asking; can't be undone                                                                                                                                                                                                                                                                          |
| bean diff T                          | `beans.diff`                                       | Opens the changes                                                                                                                                                                                                                                                                                                       |
| bean rename T                        | `beans.rename`                                     | VS Code's rename box (first item only)                                                                                                                                                                                                                                                                                  |
| bean new file T / bean new folder T  | `beans.newFile`, `beans.newFolder`                 | VS Code's new file or folder box, inside that folder or next to that file                                                                                                                                                                                                                                               |
| bean find in T [text]                | `beans.findInFolder`                               | Searches in that folder                                                                                                                                                                                                                                                                                                 |

## Settings

- **`beans.hintSpacing`**: `"default"` draws a pill with room for two letters and a little space around it; `"comfortable"` draws a wider pill with VS Code's own space after the icon, which is more; `"compact"` draws a narrower pill close to the icon and the name. A change shows at once in every window.
- **`beans.stableHints`**: off by default, so Beans letters the rows top to bottom and a row's letter changes when you scroll or expand a folder above it. Turned on, each row gets a letter no other row has and keeps it, even after it scrolls away and comes back. Once the single letters are taken, new rows get two letters. Switching a sidebar to another view, such as from Explorer to Source Control, forgets that sidebar's letters, and so does closing it; reloading the window or changing a Beans setting forgets them all. Two rows that look the same, such as a file in both Staged Changes and Changes, can trade letters when they scroll away and come back.
- **`beans.tabHints`**: on by default, so every editor tab gets letters for "slot". Turned off, the tabs have no hints.

## Development

Beans has two halves, both TypeScript in `src/`:

- **`src/page/` runs in the window's page**, bundled into one script with `media/beans.css`. It labels the visible sidebar rows, including ones half scrolled out of view, `a`…`z`, then `aa`, `ab`…, and clicks a row when asked. Every VS Code class name it relies on is in `src/page/selectors.ts`.
- **The rest runs in the extension host.** On startup, `inject.ts` runs the page files in every window through the debug pipe, which `cdp-relay.ts` holds (`relaunch.ts` starts it). `target-commands.ts` has the commands that act on files and folders by hint.

The toolchain is [Vite+](https://viteplus.dev) (`vp`), which bundles, formats, lints, type-checks and tests, and [pnpm](https://pnpm.io). Install both, then the dependencies:

```bash
curl -fsSL https://vite.plus | bash
```

```bash
pnpm install
```

Then:

| Command                      | What it does                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vpr dev`                    | Opens a separate VS Code (its own settings and extensions under `.dev/`) running this checkout, with hints working from the start. It rebuilds on every change: the page script is re-injected, and a change to the extension host side reloads the window. `vpr dev <folder>` opens another folder. **Attach to Extension Host** in the Run and Debug view gives you breakpoints. |
| `vp check`                   | Formats, lints and type-checks. `vp check --fix` fixes what it can. The pre-commit hook runs it on the files you commit.                                                                                                                                                                                                                                                           |
| `vp test`                    | Runs the unit tests in `test/`.                                                                                                                                                                                                                                                                                                                                                    |
| `vpr test:integration`       | Downloads VS Code into `.vscode-test/` (once), opens it with this checkout on a small workspace and checks the hints, expand and collapse, the Command Palette numbers and a pick through the debug pipe. CI runs it on every pull request against the newest VS Code and the oldest `engines.vscode` allows, and weekly against VS Code Insiders.                                 |
| `vpr test:integration:theia` | The same test in the Theia IDE desktop app, downloaded into `.theia-test/` (once; set `THEIA_VERSION` for another release, or `THEIA_PATH` to an installed app). Linux and macOS only. CI runs it on every pull request against a pinned Theia, and weekly against the newest.                                                                                                     |
| `vp pack`                    | Builds `dist/`.                                                                                                                                                                                                                                                                                                                                                                    |
| `vpr package`                | Builds and packages the `.vsix`.                                                                                                                                                                                                                                                                                                                                                   |

Without the global `vp`, every command also works as `pnpm exec vp …` or through the `pnpm` scripts: `pnpm dev`, `pnpm check`, `pnpm test`, `pnpm build`, `pnpm package`.

The dev window and your everyday VS Code both answer Talon through command-server's shared signal folder, so close the everyday one while you try voice commands, or expect both to react.

### Contributing

- Every change goes through a pull request; `main` only takes squash merges. CI runs the checks and the tests, and keeps the packaged `.vsix` as an artifact, so a change can be tried in VS Code before it's merged.
- A release is a pull request that bumps `version` in `package.json` and moves the "Unreleased" entries in `CHANGELOG.md` under that version; CI fails the pull request if that section is missing. Once it's merged, CI publishes the extension to the Marketplace and Open VSX and makes the GitHub release, with that section as its notes. A merge that doesn't bump the version releases nothing.
- `beans-talon/` holds the Talon commands; it's mirrored to the [beans-talon](https://github.com/david-tejada/beans-talon) repo on every merge, so changes to it go through this repo too.
