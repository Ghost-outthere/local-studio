# Local Studio

Desktop chat app for every model in your local Ollama install.

- **Model dropdown** – all installed models, searchable, with vision / tools / thinking badges and memory warnings.
- **Separate chats** – one JSON file per chat, own model, system prompt and connector set.
- **Connectors** – built-in Time, Web, Files, Shell plus any MCP server (stdio or HTTP). Actions ask for approval.
- **Skills** – SKILL.md folders; use `/skill-name` in a message or let tool-capable models load them.
- **Plugins** – folders bundling skills + connectors (own `plugin.json` or Claude-style layout).
- **Library (RAG)** – index folders/PDF/DOCX/text/code with a local embedding model; attach libraries per chat (or per schedule) and answers cite their sources.
- **Voice** – dictate with the mic (Windows offline recognizer or any audio-capable Ollama model such as gemma4) and have replies read aloud.
- **Schedules** – interval / daily / weekly / once; every run becomes its own chat; lives in the tray.

Run: double-click `Local Studio.vbs`, or `npm start`. Test: see `test/e2e.js`
(`LS_TEST=test/e2e.js LS_DATA=<tmp> electron .`). Data lives in `%APPDATA%\LocalStudio`.

## Installer and auto-update

Build the installer: `npm run dist` → `dist/Local-Studio-Setup-<version>.exe` (+ `latest.yml`, `.blockmap`).

**Publishing an update**
1. Bump `version` in `package.json`, run `npm run dist`.
2. Upload `latest.yml`, `Local-Studio-Setup-<version>.exe` and the `.blockmap` to one https folder (any static host, or the files of a GitHub release).
3. In the app: Settings → Updates → set **Update feed URL** to that folder. (To ship it pre-set, add `"updateFeed": "https://…/"` to `package.json`.)

Installed copies check at startup and every 6 hours, download in the background, and show **Restart to update** in the sidebar; the update also installs when the app is closed. Leaving the URL empty disables all update traffic. Only the installed app can update (not `npm start`).

Note: the installer is not code-signed, so integrity relies on the feed host being yours and https. Use a code-signing certificate and `publisherName` in the build config for stronger guarantees.
