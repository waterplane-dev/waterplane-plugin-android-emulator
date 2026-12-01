# Android emulator

This puts a picture of a running Android emulator's screen on a repo's card on waterplane's Home screen. Under the picture it says which emulator it is, which app is in front and how long the emulator has been running. When two or more emulators run, a row of their names sits above the picture: tap one to show it. It only looks: nothing is sent to the emulator. It never takes a picture of your desktop screen. The latest picture is kept in this plugin's own folder and overwritten each time; nothing goes into a repo.

## Where to find it
- **Repo card on Home** — a tile called "Android emulator", on the cards of the repos you switch it on for: in this plugin's card in Settings › Plugins, or in the repo's ⋯ › set up this repo › Simulators. Off for every repo until you do. Tap the picture to enlarge it, use its refresh button, or switch on the tile's 2-second auto-update.
- **Settings, Plugins, Android emulator** — the status line says which emulator is shown, or that none is running or adb was not found.

## Settings
- **adb program** — optional. The full path of `adb`. Empty = it looks on the PATH, then in the Android SDK folder (`$ANDROID_HOME`, `$ANDROID_SDK_ROOT`, `~/Library/Android/sdk` on a Mac, `~/Android/Sdk` on Linux).
- **Emulator** — optional. A serial such as `emulator-5554`. Empty = the first running emulator. An emulator picked on the tile wins over this field until that emulator stops; the pick is kept in this plugin's folder (`chosen.json`), so it survives a restart. A USB phone is never shown.

## For developers

- `emulator.mjs` — pure parsers (`parseDevices`, `parseForeground`, `parseAvdName`, `runningSeconds`, `formatRunning`) and `readTile`, which runs only `adb devices -l`, `emu avd name`, `getprop`, `dumpsys activity activities`, `exec-out screencap -p` and `ps` (all `execFile`, 6 s timeout, bounded output).
- Frame: on macOS the PNG is downscaled with `sips -Z 800` to JPEG quality 70 in `api.dataDir`; elsewhere the PNG is passed through if at most 2 MB (core's `PLUGIN_TILE_FRAME_MAX`), else no frame and a note.
- "Running for" comes from `ps` elapsed time of the one process whose command has `-avd <name>` (or `-port <n>`); no exact single match leaves the line out.
- Choices (plugin API 2.14): `read()` answers `choices` (one per running emulator, at most 8, labelled by AVD name, else serial) and `chosen`; `choose(id)` keeps the pick in memory and in `api.dataDir/chosen.json`. A pick is forgotten only when `adb devices` answers without it.
- The manifest declares `apiVersion` 2.13 on purpose: a host refuses a plugin that declares a newer minor than its own, and a 2.13 host ignores `choices`/`choose` (no row is drawn, everything else works). A 2.14 host draws the row.

Install: add this directory to `~/.config/waterplane/plugin-paths.json`, then `npm run restart` in usmc. Test: `npm test`.
