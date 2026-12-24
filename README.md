# FoundryVTT Manager

A desktop app for Windows, macOS and Linux that keeps several FoundryVTT instances side by side, each on its own Foundry version. Playsets choose which modules a world has on, any module can be kept at its own version in one instance, and modules and game systems are updated without opening Foundry. You need your own Foundry licence.

## Run it

    npm install
    npm start

## Test it

    npm test

## Package it

    npm run dist

The two Node versions Foundry needs are fetched while packaging and shipped inside the app, so nobody has to install or download Node.

This builds for the system you run it on. `.github/workflows/build.yml` builds all three when you push a version tag such as `0.1.0`, and puts the files on a draft release.

The packages are not code signed. Windows shows a SmartScreen warning the first time, and macOS asks you to allow the app in Privacy & Security.

## Where things go

New Foundry versions, instances, backups, module versions no longer in use and the manager's own records are kept in one folder:

| System | Folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\FoundryVTT Manager` |
| macOS | `~/Library/Application Support/FoundryVTT Manager` |
| Linux | `~/.local/share/foundryvtt-manager` |

An existing Foundry data folder stays where it is. Module folders with a `.git` folder, or that are links, are never replaced.

## Code

| Folder | What it holds |
| --- | --- |
| `src/core` | Versions, instances, worlds, playsets, updates and starting Foundry. No Electron. |
| `src/main` | The window, file dialogs and downloads from foundryvtt.com. |
| `tools` | Fetches the Node versions that ship with the app. |
| `src/ui` | The Stage and Workbench layouts. |

This project is not affiliated with Foundry Gaming LLC.

## License

MIT. The fonts in `src/ui/fonts` have their own licenses beside them.
