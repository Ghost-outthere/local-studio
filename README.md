# Local Studio

Desktop chat app for every model in your local Ollama install.

- **Model dropdown** â€“ all installed models, searchable, with vision / tools / thinking badges and memory warnings.
- **Separate chats** â€“ one JSON file per chat, own model, system prompt and connector set.
- **Connectors** â€“ built-in Time, Web, Files, Shell plus any MCP server (stdio or HTTP). Actions ask for approval.
- **Skills** â€“ SKILL.md folders; use `/skill-name` in a message or let tool-capable models load them.
- **Plugins** â€“ folders bundling skills + connectors (own `plugin.json` or Claude-style layout).
- **Library (RAG)** â€“ index folders/PDF/DOCX/text/code with a local embedding model; attach libraries per chat (or per schedule) and answers cite their sources.
- **Voice** â€“ dictate with the mic (Windows offline recognizer or any audio-capable Ollama model such as gemma4) and have replies read aloud.
- **Schedules** â€“ interval / daily / weekly / once; every run becomes its own chat; lives in the tray.

Run: double-click `Local Studio.vbs`, or `npm start`. Test: see `test/e2e.js`
(`LS_TEST=test/e2e.js LS_DATA=<tmp> electron .`). Data lives in `%APPDATA%\LocalStudio`.

## Installer and auto-update

Build the installer: `npm run dist` â†’ `dist/Local-Studio-Setup-<version>.exe` (+ `latest.yml`, `.blockmap`).

**Publishing an update** (feed = the GitHub releases of https://github.com/Ghost-outthere/local-studio, already set as the default)
1. Bump `version` in `package.json` and run `npm run dist`.
2. Commit, tag and push: `git tag vX.Y.Z; git push origin main --tags`.
3. Publish a release with the three files:
   `gh release create vX.Y.Z dist/Local-Studio-Setup-X.Y.Z.exe dist/Local-Studio-Setup-X.Y.Z.exe.blockmap dist/latest.yml --title "Local Studio X.Y.Z" --notes "..."`

Installed copies pick up the newest non-prerelease release. The Update feed URL in Settings overrides the default (empty = use the default). Installed copies check at startup and every 6 hours, download in the background, and show **Restart to update** in the sidebar; the update also installs when the app is closed. Only the installed app can update (not `npm start`).

Note: the installer is not code-signed, so integrity relies on GitHub and https. Use a code-signing certificate and `publisherName` in the build config for stronger guarantees.
