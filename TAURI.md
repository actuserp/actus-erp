# Actus ERP as a desktop app (Tauri)

Actus runs as a local web app: `start.bat` starts a Next.js server on
http://localhost:3000 and you open it in a browser. The Tauri shell in
`src-tauri/` wraps that same app as a real Windows desktop app, so Actus
gets its own window and its own icon on the taskbar, and you can pin it
there like any other program.

It is a shell, not a rewrite. The ERP itself is still the Next.js app in
`src/`. Nothing in the app was changed for this build.

## How it works

1. You open Actus ERP. The shell looks for the app folder (the folder
   with `package.json` and a built `.next` directory).
2. It checks whether a Next.js server is already answering on port 3000.
   If one is, for example you already ran `start.bat`, it reuses it.
   If not, it starts one itself with `npm run start`, with the app folder
   as the working directory, and waits until it answers.
3. Only then does the window open, at http://localhost:3000/erp, so you
   never see a blank window while the server is starting.
4. Closing the window hides Actus to the system tray. To stop it fully,
   right-click the Actus tray icon and choose Quit. Quit also stops the
   server, but only if the shell started it; a server you were already
   running is left alone.
5. The tray menu has Show, a "Start on login" tick box (off by default),
   and Quit.

The server must run with the app folder as its working directory,
because the app reads its database from `<app folder>/data/actus.db`
and its seed data from `<app folder>/seed-data/*.json`. Running it from
anywhere else would silently create a second, empty database.

## What you need on the Windows machine

- Node.js LTS (https://nodejs.org), installed and on the PATH. The
  installer does **not** bundle Node yet. If Node is missing, Actus
  shows an error saying so instead of a blank window.
- Rust, stable, installed from https://rustup.rs (see "Build the
  installer" below). Rust is only needed to build the installer, not
  to run Actus afterwards. Install the Tauri CLI once with
  `cargo install tauri-cli --version "^2"`; that is what the
  `tauri:dev` and `tauri:build` npm scripts call.

## Build the installer (on Windows)

From a terminal in the Actus folder:

```bat
npm install
npm run build
npm run tauri:build
```

What each step does:

- `npm install` installs the web app dependencies.
- `npm run build` builds the Next.js production app into `.next`.
- `npm run tauri:build` builds the Tauri shell and the installer. It
  runs `npm run build` again first, so the second step is really a
  safety net if you skipped it.

The installer lands in:

```
src-tauri\target\release\bundle\nsis\Actus ERP_0.1.0_x64-setup.exe
```

Run it. It installs for the current user only (no admin rights needed)
and puts Actus ERP in the Start menu. Open it once, then right-click
its icon on the taskbar and choose "Pin to taskbar".

To build an MSI instead of the NSIS installer, change
`bundle.targets` in `src-tauri/tauri.conf.json` from `["nsis"]` to
`["msi"]` and install the WiX Toolset first (https://wixtoolset.org).
NSIS is the default because it needs no extra tooling: one `.exe`
installer, current-user install, no admin prompt.

## Develop it (on Windows or Linux)

```bat
npm install
npm run tauri:dev
```

`tauri:dev` runs the Tauri shell in debug mode. In debug mode the shell
starts `npm run dev` instead of `npm run start`, so you get hot reload,
and it opens the window at the ERP page once the dev server answers.
If a dev server is already running, it reuses it.

Set `ACTUS_APP_DIR` to the Actus folder if you run the shell from
anywhere else and it cannot find the app files.

## Why the installer is large

The installer bundles the whole app folder the server needs to run:
`.next` (the built app), `node_modules` (Next, React, and friends),
`public`, `seed-data`, `scripts`, and `src`. On disk that is roughly
550 MB before compression (about 360 MB of `node_modules`, 185 MB of
`.next`). NSIS compresses it, but the download is still big.

That is the price of the `next start` model: the server needs its real
dependencies. A follow-on worth doing is a Next.js standalone build
(`output: "standalone"` in `next.config.ts`, which is not a static
export: API routes and SQLite keep working), which would cut the
bundled files to roughly 50-80 MB. It was not done in this build
because the app reads `seed-data` and `data` relative to its working
directory, and that path has to be re-verified end to end before the
packaging model changes.

## What is NOT in this build

- **No Windows `.exe` was produced in this repository.** The scaffold
  was built on a Linux machine, which cannot produce a Windows
  installer. The installer is built on your Windows machine with the
  steps above. The `tauri.conf.json` installer settings (NSIS,
  current-user install, Actus icon) were validated by reading the
  config, not by running a Windows build.
- **No native Whisper engine yet.** The transcription build was clear
  that local Whisper does not run in a browser, and the desktop app is
  where that gets fixed, because a Tauri app can run a real native
  binary next to it. That piece is not built here on purpose. The hook
  is in `src-tauri/src/whisper.rs`: it documents the intended design
  (a whisper.cpp binary shipped as a Tauri sidecar, plus the model file
  the settings page already downloads) and its `transcribe_local`
  function returns a plain "not available yet" error until the sidecar
  exists. Local only mode in the desktop app behaves exactly like
  Local only mode in the browser until then: it shows the setup steps.
- **No Chrome extension.** That is a separate, later piece: a companion
  extension for quick capture, including pulling a company or a person
  you are researching (for example on LinkedIn) into the CRM.
- **No bundled Node.js.** See "What you need" above.

## Files

- `src-tauri/Cargo.toml` - the Rust package: Tauri v2, single-instance,
  autostart, and dialog plugins.
- `src-tauri/tauri.conf.json` - app name, identifier
  (`com.actuserp.app`), window is opened from code, NSIS installer,
  bundled resources, Actus icons.
- `src-tauri/src/main.rs` - the whole shell: find the app folder, start
  or reuse the Next.js server, wait for it, open the window at `/erp`,
  tray icon and menu, close-to-tray, first-run note, clean shutdown.
- `src-tauri/src/whisper.rs` - the clearly marked hook for the native
  Whisper sidecar follow-on. Not wired to anything yet.
- `src-tauri/capabilities/default.json` - Tauri v2 permissions: core
  window behaviour, the first-run dialog, the autostart toggle.
- `src-tauri/icons/` - Actus icons generated from `src/app/icon.png`
  (the rounded-A logo): 32x32, 128x128, 128x128@2x, icon.png, and
  icon.ico with sizes from 16 to 256 for the Windows taskbar. There is
  no `icon.icns` here: that is the macOS icon format, and this build
  only targets Windows. Generate it with `cargo tauri icon` if macOS
  is ever targeted.
