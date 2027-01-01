# A. I. Studio

Desktop chat app for every model in your local Ollama install.

- **Model dropdown** – all installed models, searchable, with vision / tools / thinking badges and memory warnings.
- **Auto** – the first entry in the model menu picks a model for each message: a quick one for simple questions, one that can see for pictures, your big one for hard questions. It prefers what is loaded already, says under each answer which model it was and why, and never picks a cloud model by itself. Settings → *Models for tasks* sets your own choices.
- **Separate chats** – one JSON file per chat, own model, system prompt and connector set.
- **Connectors** – built-in Time, Web, Files, Shell plus any MCP server (stdio or HTTP). Actions ask for approval. A model that says a tool is missing although it is there is told so, and goes on with it. The files with your sign-ins and connector keys stay closed to every file and shell tool.
- **Skills** – SKILL.md folders; use `/skill-name` in a message or let tool-capable models load them.
- **Plugins** – folders bundling skills + connectors (own `plugin.json` or Claude-style layout).
- **Library (RAG)** – index folders/PDF/DOCX/text/code with a local embedding model; attach libraries per chat (or per schedule) and answers cite their sources.
- **Voice** – dictate with the mic (Windows offline recognizer or any audio-capable Ollama model such as gemma4) and have replies read aloud.
- **Schedules** – interval / daily / weekly / once; every run becomes its own chat; lives in the tray.

Run: double-click `A. I. Studio.vbs`, or `npm start`. Test: see `test/e2e.js`
(`LS_TEST=test/e2e.js LS_DATA=<tmp> electron .`). Data lives in `%APPDATA%\LocalStudio`.

## Everyday features

- **+ menu** in the chat box: files, folders, photos, saved prompts, slash commands, plugins. You can also drag files, folders and photos onto the window.
- **Context meter** next to the model name; when a chat outgrows the model's context, older messages are summarised instead of dropped.
- **Memory & prompts** (left bar): facts every chat should know, and prompts you reuse. Click the bulb under a message to remember it.
- **Search**: the sidebar search looks inside messages; **Ctrl+F** finds text in the open chat; **Ctrl+K** opens a command palette for chats, models, prompts and screens.
- **Star** messages and jump between them. Code blocks have Copy and Save.
- **Branch** a chat to try something else: a copy goes on by itself and the original stays as it is, also while a reply is being written. Use the icon under a message, *Branch this chat* in the ⋯ menu, or the button on the phone. From one of your questions, the words come back into the box to be changed. The copy keeps the model, connectors, project and what you allowed for the chat, and a line in it leads back to the original. `/branch name` gives it a name; `/fork write the caption` starts a copy on that task while you stay where you are.
- **Recently deleted** – deleted chats stay for 30 days and can be put back.
- **Compare**: send one prompt to up to three models and read the answers side by side, with speed numbers. Models on your PC take turns, so each runs at its full speed.
- **Usage**: replies, tokens and average speed per model, from your own chats.
- **Backup / restore** in Settings, and a **starter skills** browser on the Skills screen.
- Colibri models start automatically when you pick one while Colibri is stopped.

## Colibri (very large models)

[Colibri](https://github.com/JustVugg/colibri) runs very large open models from disk through its own engine. A. I. Studio talks to its OpenAI-compatible server (default `http://127.0.0.1:8000`), so Colibri's models appear in the model menu next to your Ollama ones, with streaming, reasoning, tool calling (connectors/skills) and image input where the loaded model supports them.

- **Models screen** shows Colibri's status with Start / Stop buttons (it uses the `coli` launcher that Colibri's setup installed).
- **Settings → Colibri** sets the address, an optional API key (`COLI_API_KEY`) and an on/off switch.
- Colibri serves one request at a time, so a second chat waits or gets a "busy" message.
- Colibri reads every tool description before its first word, so its chats only get the connectors you ask for: "search the web for…", "which files are in my folder?", "draw me…", "schedule my short for Friday" (Metricool), or a connector by name. They stay for the rest of the chat.
- It goes on from what it has read of a chat. A picture stops that, so in long chats a picture is put away two questions later, or after three steps of a longer job. It comes back when a question is about it, and the model can take it out again itself.
- Colibri keeps the share of the graphics card that was free when it was loaded. If another program had the card then, the chat says so, and the app loads Colibri again as soon as there is room.
- Colibri and Ollama models take turns, because they rarely fit on the graphics card together. An Ollama chat waits for the step Colibri is on, not for its whole reply. Then Colibri makes room, and loads again when the other chat is answered. If another program pushes Colibri off the card in the middle of a step, the app loads it again once there is room and repeats that step.

## Installer and auto-update

Build the installer: `npm run dist` → `dist/AI-Studio-Setup-<version>.exe` (+ `latest.yml`, `.blockmap`).

**Publishing an update** (feed = the GitHub releases of https://github.com/Ghost-outthere/local-studio, already set as the default)
1. Bump `version` in `package.json` and run `npm run dist`.
2. Commit, tag and push: `git tag vX.Y.Z; git push origin main --tags`.
3. Publish a release with the three files:
   `gh release create vX.Y.Z dist/AI-Studio-Setup-X.Y.Z.exe dist/AI-Studio-Setup-X.Y.Z.exe.blockmap dist/latest.yml --title "A. I. Studio X.Y.Z" --notes "..."`

Installed copies pick up the newest non-prerelease release. The Update feed URL in Settings overrides the default (empty = use the default). Installed copies check at startup and every 6 hours, download in the background, and show **Restart to update** in the sidebar; the update also installs when the app is closed. Only the installed app can update (not `npm start`).

Note: the installer is not code-signed, so integrity relies on GitHub and https. Use a code-signing certificate and `publisherName` in the build config for stronger guarantees.

## Code signing

`npm run dist` builds an unsigned installer (fine for development). `npm run dist:signed` signs the installer, the app exe and the uninstaller with a SHA-256 signature plus a trusted timestamp.

Certificate is taken from the environment:

| Variable | Meaning |
|---|---|
| `CSC_LINK` | path (or https URL / base64) of a `.pfx`/`.p12` code-signing certificate |
| `CSC_KEY_PASSWORD` | its password |
| `LS_PUBLISHER_NAME` | optional: exact certificate subject CN to pin; installed copies then only accept updates signed by that publisher |

With nothing set, `dist:signed` uses a **self-signed test certificate** from `%USERPROFILE%\.local-studio-signing\` (created locally, never in the repo). It proves the pipeline and detects tampering, but Windows does not trust it, so SmartScreen still warns and `Get-AuthenticodeSignature` reports `UnknownError`. Do not publish builds signed this way with `LS_PUBLISHER_NAME` set: updates would fail to verify on other PCs.

To remove the SmartScreen warning, get a certificate from a trusted authority and run, for example:

```powershell
$env:CSC_LINK = "C:\path\to\cert.pfx"; $env:CSC_KEY_PASSWORD = "…"; $env:LS_PUBLISHER_NAME = "Your Name or Company"
npm run dist:signed
```

Options: an OV/EV code-signing certificate from a CA; Azure Trusted Signing; or SignPath Foundation (free for open-source projects, applied for separately). Keep the certificate and password out of the repo (use a local secret store or CI secrets).

## Newer features

- **A second panel on the right** – the two buttons at the right edge of the window. *In the background* shows what is going on outside the chat: replies, goals, pictures, videos, downloads and running programs, each with a way to open or stop it. *Browser* is a small browser beside the chat; you can hand the page you are reading to the model.
- **Your videos on a board** – Create → *My videos*, on the PC and the phone: choose the folder your video projects lie in, and see for each one how far it is (script, voice, pictures, captions, video, check). A step you wrote down once on the PC can be started from there, also from the phone.
- **Your own narrator** – *Your voices…* in *Make a short* and the Clip editor: 10 to 20 seconds of your own voice, or of one you have the right to use, and the narrator speaks in it. This needs the free program Qwen3-TTS on your PC; the recording never leaves it.
- **Fact check for a script** – Create → *Fact check*, on the PC and the phone: a model picks out the names, dates and numbers, looks each one up on the web and shows what it found, with the page and the sentence. You decide what to change.
- **Check it before you post** – in *My videos* and under a finished video in the Gallery, on the PC and the phone: the app looks through the whole video for black or frozen pictures, silence, sound that is too loud or too quiet, captions that differ from the script, and a shape or length that YouTube Shorts or TikTok do not take. Each finding has its moment in the video.
- **Real photos from free archives** – Create → *Archive photos*, on the PC and the phone: searches the Library of Congress and Wikimedia Commons, shows what the archive says about the rights, and keeps the credit line with the picture. Put a photo into a short or into the folder of a video with one press, and take it out again with *Undo*.
- **Thumbnails** – Create → *Thumbnails*, on the PC and the phone: three designs for a video, each with a title, from a moment of the video, a photo or a new picture. You see them as small as on a phone too, and the app says when the words are too small to read.
- **What works** – Create → *What works*, on the PC and the phone: the numbers of your YouTube and TikTok accounts on one page. It compares topics, lengths, openings and posting times, and only calls a difference clear when it is more than chance. With few videos it says that it is too early to tell.
- **The same video in a second language** – Create → *Second language*, on the PC: the sentences are translated one by one, your narrator reads them, also in your own voice, and the captions are made again. Ten languages. Every sentence begins where the old one began, and changed numbers are pointed out. Let somebody who speaks the language check the first ones.
- **Libraries that keep up** – a library notices new, changed and deleted files in its folders and reads only those again, while the PC has nothing else to do.
- **Voice notes** – on the phone, Chats → *Voice notes*: tap, talk, put the phone away. It works while the PC is off; later the PC writes the note down as an idea for a video, a to-do or a message to a chat.
- **Work on a goal** – type `/goal make a small web page about our bakery`, use + → *Work on a goal*, or press *Goal* in a chat on the phone. The model writes a plan that stays above the chat, does one step after the other, and ticks a step off only after a check: a file is there, a text is in it, or a command ran without an error. A step that leaves nothing to look at counts on the model's word and is marked *not checked*. It goes on past every step limit, after errors and after a restart, until it is done, your time limit is reached, it gets nowhere or it needs you. At the start you choose once what it may do without asking, such as changing files in one folder. Deleting, posting, sending and anything outside the folder still ask, and all its file changes can be undone together. For a job that fits in one reply an ordinary chat is quicker; a goal is for work with several steps. Say plainly what has to be checked: “work out every line, the tax and the total anew” finds a wrong figure that “check whether it adds up” may miss.
- **Helpers** – a Researcher, a Coder and a Reviewer, each with its own instructions, tools and, if you like, its own model. During a goal the model can hand them a task, or you ask in any chat (“ask the reviewer to check this”). Only a short report comes back, so the chat stays short. Change them or add your own under Skills → *Helpers*.
- **Looks at the page it made** – when a goal ends in a web page, the app opens it out of sight, as on a wide screen and as on a phone. Missing pictures, errors in scripts and an empty page make the check fail; text on other text or a page that is too wide has to be put right or confirmed. A model that can see also gets the pictures and has to look before the step counts. If the model at work cannot see, another one on your PC is asked once. The app itself measures in every case. This also goes for a page that a small web server of the goal shows. In any chat with a folder a model can do the same (“look at index.html”). Only files in the folder and pages on this PC are opened, and a file gets nothing from the internet.
- **Programs that keep running** – a small web server, an app being tried out or a long build runs beside the chat instead of being cut off after a minute. The list under the plan shows each one, with what it printed, *Stop* and *Start again*; the phone can look and stop. They are closed when the goal ends, when the chat is deleted and when the app closes. If another program has the port already, the app says which one, so that the model takes another port instead of trying again and again. Four at a time per chat.
- **Recipes** – when a goal is reached, the model writes down in a few lines what helped and what did not. You read it on the goal card and choose *Keep it*, *Change it* or *Throw it away*. Only what you kept is used: the next goal that is like it begins with these lines, and the start window shows which, so you can leave them out. All of them are under Skills → *Recipes*, where you can also switch this off. Lines that look like a key or a password are left out.
- **Goals that start by themselves** – in a schedule, tick *Work on it as a goal* and choose the folder, the time and what it may do. Or under Schedules → *When a new file lands in a folder*: each new file gets a folder of its own with a copy in it, and a goal works there (up to 10 files a day). Empty files are left alone, because a download often begins as one. They work one after the other, and the phone tells you when one is done or needs you. Deleting, posting, sending and anything outside the folder still ask each time. *Pause all tasks* holds them too.
- **Which model is good at goals?** – Models → *Which one for goals?* gives the models you choose the same four small jobs: add up numbers from files, repair a script, make a web page, find mistakes in an offer. The app checks the results itself and shows what was right, how long it took, and who should plan, write code and review. *Use these* sets that. It takes about 5 to 40 minutes for each model. The script job needs Node.js.
- **All goals on one screen** – *Goals* in the menu, and under Automate on the phone: what needs you, what is at work, what is paused and what is done. While one works, put the next ones in a line. They start one after the other, you can change the order, and pausing a goal yourself also holds the line until you let it go on.
- **A goal is offered by itself** – when what you type clearly has several steps, a line above the box offers to work on it as a goal. Nothing changes if you ignore it. Settings → *Offer to work on a goal* switches it off.
- **What changed, before and after** – *What it changed* on a goal, or under a reply that changed files, shows each file before and after. Keep a file, or take back just that one: the model hears of it with your next message. Works on the phone too.
- **Word, Excel and PDF** – a model reads them like any other file and makes new ones, also in a goal: headings, lists and tables, and in Excel real numbers, several sheets and formulas whose results it is told. In a finished file it changes only the words or cells it is asked to, and the look stays. It does not write such a file anew if you made it, unless you say so. A step of a goal can be checked by what is in the file.
- **Websites** – switch on *Websites* under Connectors and a model can open a site in a window of the app, press buttons, fill in forms and collect what it finds, in a chat or a goal. A list on several pages it reads in one go, only the lines it looks for if you name them. In a goal the app then checks that none of the lines it found is missing from the file. Whatever sends, buys, deletes or agrees to something asks you every time, with a picture of the page and a frame around the button, on the PC or the phone. If a harmless looking button tries to send something after all, that is held back. Passwords, codes and card numbers are never typed by a model: it hands you the window, and goes on when you are done. Nothing is downloaded or uploaded, and pages of your home network stay closed. The window has its own sign-ins, apart from your browser. Some sites refuse that kind of window, or block programs in general.
- **Right sums** – when a model reads a CSV or Excel table, or you attach one, the app adds up its columns itself and hands over the exact figures. At the end of a goal it also compares them with the result: a total that is close, but not right, goes back once.
- **Questions first, a second look at the end** – before a goal starts, the model asks up to three questions, lists what has to be there in the end and says which permissions it will need. Answer once and walk away. When it says it is done, a fresh look that did none of the work compares the result with your request and sends back what is missing. Both can be switched off in Settings.
- **Routines** – a goal that went well can be saved with its exact steps: *Save as a routine* on the goal card. Next time it follows them instead of finding its own way, also in a schedule, for new files or for a certain email.
- **One job for a whole list** – Goals → *Job for a list*: give it an Excel or CSV file, or a folder, and say what to do with each row or file. Each one becomes a small goal of its own, the results go into one table, and if one fails the rest carry on. Your own file stays as it is.
- **Email and calendar** – add your own mailbox under Connectors → *Email* and a calendar under *Calendar*, on the PC. A model can then look for emails, read them, save what is attached, write drafts, put emails away, see what is planned and add appointments. Sending an email and changing or removing an appointment ask every time, with everything shown; emails are never deleted. Under Schedules → *When an email arrives*, an email from a certain sender or with certain words starts a goal. Emails are written by others, so once a chat has read one, commands, unknown web addresses and other services ask each time, whatever you had allowed. Works with Gmail, iCloud, Yahoo, Fastmail, GMX and other providers that allow IMAP, mostly with an app password. Outlook.com and Hotmail do not let such programs in. A Google calendar can only be read; for a new appointment you get a link that opens it filled in.
- **Answers that never end** – a model that thinks in circles is told to act or to answer, and one that writes the same over and over is ended, with a note under the reply. With Ollama every reply also has an upper limit; a step that was cut off there is tried again in smaller parts, and when nothing is to be seen for a while the chat says that the model is still at work. If you say no to a request, exactly the same one is turned down by itself instead of asking you again; after your next message it may ask once more.
- **Images with ComfyUI** – type `/image a red fox in snow` in any chat (or turn on *Images (ComfyUI)* under Connectors so a model can call it). Settings → ComfyUI holds the address, the ComfyUI folder (so A. I. Studio can start it), the default model and image size. GPU memory is freed around each image. When a picture is in the chat (attached, or made there), just say what you want: “turn this picture into a video”, “make the sky darker”, “animate the second picture”. The app offers to do it with that picture, and models can do it with their tool, from the phone too.
- **Change only a part of a picture** – under a picture, *Change…* → *Paint only a part*: brush over it or draw a line around it (with a finger on the phone), then say what should be there, or say nothing to remove it. Everything you did not paint stays exactly the same. Needs Flux 2 Klein 4B or Flux Kontext in ComfyUI.
- **A picture becomes a clip** – *Animate…* under a picture makes a clip of about 3 seconds that starts from it. A few words are enough, for example “the sun goes down”: the video model does not follow short words well, so a model that can see the picture writes them out in full first. People, animals, boats and vehicles that are neither in the picture nor in your words are named to the video model as unwanted, so fewer passers-by and birds turn up; this needs the node pack ComfyUI-KJNodes in ComfyUI. *Words…* under the clip shows that text; change it and make the clip again if it did not do what you wanted.
- **Continue a clip** – *Continue…* under a video makes the next few seconds from its last picture and joins the two.
- **Four versions at once** – `/image x4 a red fox in snow`, or *Four to choose from* in *Make a picture* on the PC and the phone. Open the one you like to change, enlarge or save it; a model that can see can be asked which is best.
- **Your own characters** – save a person, an animal or a figure from a picture (*Save as character* under it, or *New* above the Gallery) and give them a name, on the PC and the phone. Write that name in a description, also after `/image` or `/video`, or choose them in *Make a short*, and they look the same every time. Up to three can be in one picture. For the likeness ComfyUI needs Flux 2 Klein 4B; other models only get the words. Small things can still go wrong, so look before you post. Save a real person only if they said yes to it.
- **Make a short** – Create → *Make a short*, on the PC and the phone: give a topic, or your own text. A model writes the scenes (change what you like), ComfyUI draws a picture for each, a narrator reads it, and you get one upright video with captions and music. When the story is about one person or one animal, they are described once and put into every picture, so they look alike in all of them. If the story shows them first young and later old, or in quite different clothes, each of these is described once, and every picture gets the right one. Pictures zoom slowly, or are turned into moving scenes (about 2 to 5 minutes each). When you put in your own facts, scenes that say more than you wrote are marked, so you know what to check before you post: models can be wrong.
- **Best moments** – open a video of 45 seconds or longer in the Clip editor and press *Find the best moments*: it listens to the talk, looks for loud peaks and suggests up to 10 clips with a reason for each. *Use* trims the video to it and writes the captions. Works best when people talk.
- **Finished clips in one go** – open a long video in the Clip editor and press *Make the clips*: its best moments become up to 8 upright clips with captions, all by themselves. The cut follows the person who is speaking, with the face finder that is built into Windows; who is speaking is judged by how a mouth moves, so it can be wrong. The clips go to the Gallery and wait in the Post queue for your OK. Nothing is posted by itself.
- **Narrator** – in the Clip editor, type a text or let a model write it, and a voice reads it over your clip with captions that match. Natural voices need the Ollama model `lfm3-audio`; the voices of Windows work without it.
- **Your own music** – Create → *Music*, on the PC and the phone: say what it should be like, for example “calm piano”, and a model on your PC plays it, up to 3 minutes long. *Add music* in a short or a clip also makes music that fits what is said there. Needs ACE-Step 1.5 (turbo) in ComfyUI.
- **Share on the phone** – pictures and clips have a *Share* button for TikTok, YouTube, Messages and other apps. On Android, A. I. Studio is also in other apps' Share menus, for photos, videos and text. Both need the https address of the phone page, and receiving needs the icon on the Home screen.
- **The phone page without the PC** – once it was opened from its https address, the phone page also opens while the PC is off or out of reach. Your 30 newest chats and those you opened are there to read. What you write waits on the phone and is sent when the PC is back; Chrome on Android can do that with the page closed. *This phone* → *Without your PC* turns the copies off, and unpairing removes them.
- **Allow or deny in the alert** – on Android, the alert “Needs your OK” shows what exactly is asked, fetched straight from your PC, with *Allow once* and *Deny*. Shell commands, warnings and long requests must be opened first. iPhones show no buttons in alerts.
- **Clip editor** – Create → *Clip editor*, on the PC and the phone: trim, join, make upright (9:16), add captions (typed, or heard from the video) and music. Your own videos are never changed; the finished clip goes to the Gallery or the Post queue. What you are working on is kept for a day, also when the phone closes the page or the app restarts. Needs ffmpeg.
- **Work in a folder** – + menu → *Work in a folder*. The model can list, read, search and edit files there; edits and writes ask first.
- **Run code** – Python, JavaScript and PowerShell code blocks have a *Run* button (asks first, 30 s limit, temp folder).
- **Per-chat settings** – the gear in a chat sets temperature, context length and thinking for that chat only.
- **Pinned models and task models** – star models in the picker; Settings → *Models for tasks* adds Coding / Writing / Vision / Quick chips to the picker.
- **Edit a reply** and continue from it; **export** a chat as Markdown, PDF or HTML.
- **Thinking time** – replies show “Thought for Ns” and the reasoning collapses when the answer starts.
- **Quick ask** – press Ctrl+Shift+Space anywhere for a small box that asks your default model (change it in Settings).
- **Ask about your screen** – press Win+Shift+Q anywhere, draw a box around an error message, a chart or a text in another language, and ask about it. The screen is looked at only when you press it, and only what is in the box is kept. A model on your PC that can see looks at it; the small window says which one. If only a model in the cloud can see, it says so before anything is sent. Change or turn off the shortcut in Settings.
- **Voice conversation** – the speaker button next to the mic: talk, hear the answer, talk again; say “stop listening” to end.
- **Digest** – Schedules shows recent results with a *Summarize new* button.
- **Error log** – Settings → Diagnostics → *View log*.
