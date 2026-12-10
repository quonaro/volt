# Building and launching Volt from sources: the pitfalls

What actually goes wrong when a source build of Volt does not show its interface, and how to build
and install it like a release. Written down after a day of debugging: every item below was a real
failure, with its cause and its fix. Arch + Hyprland + NVIDIA is what it was hit on, but only the
window-manager parts are specific to it.

## The symptoms, and what they mean

| What you see | What it is |
| --- | --- |
| Window opens as an empty skeleton: sidebar dividers, no title, no icons, no status bar | The browser window exists, the renderer never painted. The workbench JS did not load (or the renderer died at once). |
| `The window terminated unexpectedly (reason: 'clean-exit', code: '0')`, `Reopen` loops | The renderer process exited (code 0) and the main process keeps the window it drew last. |
| "Application Not Responding" from the desktop shell | A window that never answers: its renderer is gone or the main process is stuck before creating the workbench. |
| Clicking the desktop entry does nothing | Another Volt main process, one without a window, holds the profile and swallows the launch request. |
| `Received signal 7 BUS_ADRERR` in the terminal output, then `seccomp-bpf failure in syscall nr=0x25` | A child process (renderer/GPU) faulted on a memory-mapped region; its crash handler then called `alarm()`, which the sandbox blocks, so the handler kills the process too. Look at the *first* signal, `alarm` is only the aftermath. |

Where to look:

- `~/.config/Volt/logs/<timestamp>/main.log` — `CodeWindow: renderer process gone (...)`, startup steps.
- `~/.config/Volt/logs/<timestamp>/windowN/renderer.log` — **missing** `windowN` means the renderer
  never initialized its log service.
- `journalctl -k` — segfaults/bus errors with pids; `coredumpctl list` / `coredumpctl info <pid>` for
  the command line of the process that dumped.
- Launch the binary from a terminal instead of the desktop to see stderr live.

## Cause 1 (most common): a corrupted Chromium cache in the profile

The renderer/GPU crashes (`BUS_ADRERR`) and the window stays blank when the profile carries cache
directories written by an older or killed instance: `kill -9` in the middle of a start, a dev build
sharing the release profile, a profile carried across versions.

Fix — the caches are all regenerable, none of the user's state lives there:

```bash
pro=~/.config/Volt
rm -rf "$pro/Cache" "$pro/CachedData" "$pro/Code Cache" "$pro/GPUCache" \
       "$pro/DawnGraphiteCache" "$pro/DawnWebGPUCache" "$pro/blob_storage" \
       "$pro/Service Worker"
```

Sessions, `settings.json`, MCP config and chat history are untouched (they live in `User/`,
`globalStorage/`, `agentServer/`). After this a source build that crashed on every start launches
normally — verified by diffing against a copy of the profile with the caches left out.

Do not look for a corrupted build first: the same binaries work with a clean profile and fail with a
dirty one. Test that early, it saves hours.

## Cause 2: a stale main process without a window

A window that dies leaves its main process alive: it shows the `Reopen` dialog, holds the profile,
and every later launch only hands it the request — nothing appears. There is no `Singleton*` file to
clean; the process is the lock.

```bash
# The main process runs with a *relative* path in its cmdline (`.build/electron/code-oss .`),
# so a pkill or pgrep by the absolute repository path misses it. Match the binary, not the folder.
pkill -9 -f "[e]lectron/code-oss"          # a source/dev build
pkill -9 -f "local/share/volt/vol[t]"      # an installed package (~/.local/share/volt/volt)
```

The brackets keep the pattern from matching the shell that runs it. Alt-tab through
`ps -eo pid,args | grep electron` if a process survives: an extension host or an agent server can be
left behind and be mistaken for "no Volt running".

A launcher can tell "a window exists" from "a process exists" by the workbench logs: a renderer that
never started leaves no `windowN/` directory in the newest `~/.config/Volt/logs/<session>/`, and its
main process stays in `poll_schedule_timeout` without a client window. Renderers forked from the
zygote keep `--type=zygote` in `/proc/<pid>/cmdline`, so `pgrep --type=renderer` finds nothing even
for a healthy window — do not use it as the check.

## Cause 3: running the window from the wrong display environment

A desktop shell may start an app without the Wayland/X variables (Hyprland's `exec` passes its own
environment; `wayland-0`/`wayland-1` and `XDG_SESSION_TYPE` can be missing). Electron then picks a
display it cannot talk to: either no window at all, or a window that dies at once.

```bash
: "${XDG_RUNTIME_DIR:=/run/user/$(id -u)}"
if [[ -z "${WAYLAND_DISPLAY:-}" ]]; then
	for s in "$XDG_RUNTIME_DIR"/wayland-[0-9]*; do [[ -S "$s" ]] && export WAYLAND_DISPLAY="${s##*/}" && break; done
fi
[[ -n "${WAYLAND_DISPLAY:-}" ]] && export XDG_SESSION_TYPE=wayland ELECTRON_OZONE_PLATFORM_HINT=wayland
```

## Cause 4: the extension sandbox without its network bridge

`volt.extensions.sandboxMode` is `required` on Linux by default: third-party extensions run in their
own bubblewrap hosts. With `http.proxy` configured, the sandbox must bridge that proxy port inside
the namespace, which needs `socat` (and `nsenter`); without it the host refuses to start and the
extensions stay off behind "Run Without Sandbox / Keep It Off" prompts, and a half-started host can
take the window down with it.

- Better: install `socat`, reload the window — sandbox and proxy both work.
- Or, if the machine has direct network: drop `http.proxy`.
- Or set `"volt.extensions.sandboxMode": "optIn"` (extensions run as in older releases, unsandboxed),
  or answer "Run Without Sandbox" per extension (`volt.extensions.runWithoutSandbox`).

## Build pitfalls

### Node version

Use the version in `.nvmrc` (22.x). On Node 26:

- `npm install` refuses git dependencies (`EALLOWGIT`) and blocks install scripts: use
  `npm install --allow-git=all`, then `npm install-scripts approve <pkg>` for the blocked ones
  (electron, ripgrep, spdlog, sqlite3, node-pty, native-keymap, ...). npm 12 also appends an
  `allowScripts` block to `package.json`; do not commit that.
- `gulp vscode-linux-x64` dies in `build/node_modules/buffer-equal-constant-time` (`Cannot read
  properties of undefined`), the packager's dependency chain does not support it. Node 22 builds
  fine. Without nvm, a Node 22 tarball in `/tmp` is enough:
  `curl -O https://nodejs.org/dist/v22.19.0/node-v22.19.0-linux-x64.tar.xz && tar -xJf ...`, then put
  its `bin` first in `PATH` for the build.

### Electron binary: the unpacker leaves only `locales`

On Node 26 `node node_modules/electron/install.js` and `npm run electron` report success but extract
only `locales/`: the binary is missing and `scripts/code.sh` fails. The zip in the cache is fine —
unpack it by hand:

```bash
zip=$(ls ~/.cache/electron/*/electron-v37.6.0-linux-x64.zip)  # version from package.json devDependencies
unzip -q "$zip" -d node_modules/electron/dist
echo -n electron > node_modules/electron/path.txt
# for the dev launcher scripts/code.sh looks in .build/electron, with the product's binary name:
unzip -q "$zip" -d .build/electron
mv .build/electron/electron ".build/electron/$(node -p "require('./product.json').applicationName")"
echo -n 37.6.0 > .build/electron/version   # must equal the version gulp would download, or it redownloads
```

### `npm run compile` fails on errors that are not yours

`npm run compile` (gulp-tsb, tsc) forces `declaration = true` (`build/lib/tsb/builder.js`), which
turns the exported anonymous class in `src/vs/workbench/contrib/voltAgent/browser/ide/voltTestController.ts`
(`voltTestRoots`, private members) into `TS4094`, and the build's import-cycle collector reports two
existing cycles (`agentSurfaceHost` ↔ `agentPullRequestUi`, `workflowExpressions` ↔
`workflowNodes`). `npm run compile-check-ts-native` (tsgo) is clean.

So for a working emit:

- dev (what `watch-client` produces): `npm run transpile-client-oxc` — no type check, ~6 s, emits `out/`.
- packaged: `VOLT_BUILD_IGNORE_TYPE_ERRORS=1 gulp vscode-linux-x64` — reports the cycles and still
  emits/packages. Product builds use tsgo, which is also clean on types.

Do not "fix" the cycles to make the build pass unless you mean to untangle those modules; they are
older than any local patch.

### Packaging and installing (release-like)

`gulp vscode-linux-x64` writes `../VSCode-linux-x64` (506 MB) using `.build/electron`. It is not a
release yet: `product.json` in the package still carries the OSS identity, so the app would use
`~/.config/.vscode-oss` and a fresh extensions folder. To install it the way the release runs:

1. `cp -a ../VSCode-linux-x64/. ~/.local/share/volt/`
2. In `~/.local/share/volt/resources/app/product.json` set
   `applicationName: "volt"`, `nameShort`/`nameLong: "Volt"`, `dataFolderName: ".volt"`,
   `urlProtocol: "volt"`, `quality: "stable"`, `linuxIconName: "volt"`, the `server*`/`tunnel*`
   names, and delete `updateUrl` (otherwise the update check offers the older release from the feed).
   That gives `~/.config/Volt` for data and `~/.volt/extensions` for extensions, i.e. the release's
   own folders.
3. `mv code-oss volt`, point the launcher at it (`~/.local/bin/volt` → `~/.local/share/volt/volt`).
4. Desktop entry: `StartupWMClass` must match the window's Wayland app id (on this machine the
   packaged window reports `code-oss`, not the product name).

Rebuild after patching means repeating steps 1–3; a small script that does
`gulp vscode-linux-x64` → install → patch `product.json` → rename is worth keeping outside the repo.

## Window placement on a multi-monitor setup

The window opens on the monitor/workspace that has focus at spawn time (the compositor decides;
the app has no say), so a launcher on another monitor makes the app "open somewhere else". If the
placement matters, pin it in the compositor, e.g. a Hyprland rule:

```
windowrule = match:class ^(code-oss|volt)$, workspace 1
```

The installed release reads window geometry from its state; after moving a window by hand the next
start follows the saved position, not the rule, until the state is reset.

## Quick checklist

1. Blank window or "not responding": copy the profile to `/tmp` and launch with
   `--user-data-dir` there; if it renders, clear the caches (Cause 1).
2. Nothing at all on a second launch: kill the leftover main process (Cause 2), then start again.
3. Blank window right after a packaged install: check `product.json`/window class and the display
   variables (Causes 1 and 3).
4. Extensions stay off with a sandbox message: `socat`, or `sandboxMode: optIn` (Cause 4).
5. Build failures: Node 22, manual Electron unpack, `transpile-client-oxc` for dev,
   `VOLT_BUILD_IGNORE_TYPE_ERRORS=1` for packaging.
