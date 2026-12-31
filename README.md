# J.A.R.V.I.S

A holographic assistant that floats over your desktop. Talk to it, write in the air with your finger, and move notes around with your hand.

- **Voice:** hold up an open palm and speak. Speech is recognized **on your laptop** (Whisper), not in the cloud.
- **Air writing:** point your index finger and write. Hold an open palm to send it.
- **A brain:** Claude works out what you meant and acts on it: saves notes, sets reminders, answers questions about your notes, opens apps and web pages.
- **Holographic HUD:** see-through overlay, glowing hand skeleton, particle ink, an arc-reactor orb that reacts to your voice, and note cards you can grab and fling.
- **Learns your handwriting:** a two-minute training run, and every correction you make ("no, it says milk") teaches it more.
- **Hands-free:** optionally just say "Jarvis, …".
- **Works with your other apps:** puts events in Google Calendar or your calendar app, drafts emails, and sends notes to Notion.

## Install

**With an installer:** run `Jarvis-…-arm64.dmg` (Mac with Apple Silicon), `Jarvis Setup ….exe` (Windows) or `Jarvis-….AppImage` (Linux). How to build them is under [Building the installers](#building-the-installers).
The installers aren't signed yet, so the first time:
- **Mac:** right-click Jarvis in Applications → **Open** → **Open**.
- **Windows:** on "Windows protected your PC", click **More info** → **Run anyway**.

**From the source:** you need [Node.js](https://nodejs.org) 20 or newer.

```bash
cd jarvis
npm install
npm start
```

Either way you need a webcam and a microphone.

The first start downloads the speech model (about 80 MB, once). The HUD shows progress next to **VOICE**.

**Claude key.** Click the ⚙ (top right of the HUD) or **Settings…** in the tray menu, and paste your API key. It's encrypted with your system keychain. Or sign in once from a terminal instead:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

Without a key, Jarvis still takes voice notes and opens or closes apps. Reminders, questions, handwriting and smart replies need Claude.

**macOS:** the first time, allow Camera and Microphone access when asked (System Settings → Privacy & Security).

## Gestures

| Gesture | What it does |
|---|---|
| ☝ Point your index finger | Write in the air |
| Fold the finger / relax your hand | Lift the pen |
| ✋ Hold an open palm (0.7 s) | Talk to Jarvis, or send what you wrote. While listening, a second palm means "done talking" |
| ✌ Hold two fingers (0.6 s) | Clear the ink, cancel, dismiss a reminder |
| 🤏 Pinch a note card | Grab and move it. Flick it to the right to archive it |

A ring fills around your cursor while you hold a gesture.

**Keyboard:** `Ctrl+Shift+Space` (`Cmd+Shift+Space` on Mac) talks to Jarvis; `Ctrl+Shift+J` shows or hides the HUD. The mouse can drag cards too. Everywhere else, clicks pass through to your desktop.

## Teach it your handwriting

Tray menu → **Train my handwriting…**. A word appears at the top of the screen: write it in the air, then hold up your palm. Twelve words in all, about two minutes. Two fingers redo a word, or stop early (what you've written so far is kept).

From then on, Jarvis shows Claude a few of your samples alongside everything you write. When it misreads something, just say what it really says ("no, it says oat milk"). That's saved as a new sample, and the note is fixed. Settings → Handwriting shows how many samples it has, and can forget them all.

## Hands-free: "Jarvis, …"

Switch on **Listen for "Jarvis"** in Settings. Then say "Jarvis, remind me to…" in one go, or "Jarvis", wait for the green orb, then speak.

The microphone stays on while this is switched on, and your Mac or Windows will show its microphone indicator. Every burst of sound is transcribed **on your computer**. Anything that doesn't start with "Jarvis" is thrown away and never sent anywhere. It costs some CPU while people are talking nearby. The HUD's palm gesture and shortcut still work as before.

## Connections

Set these up in Settings → **Connections**.

- **Calendar:** "Add lunch with Priya Friday at 1 to my calendar." Jarvis opens the event filled in, in **Google Calendar** (your browser) or **your calendar app** (Apple Calendar, Outlook…). You click Save.
- **Email:** "Email Sam that I'm running late." Jarvis writes a draft and opens it in **your mail app** or **Gmail**. It never sends anything itself.
- **Notion:** "Send my shopping notes to Notion." Each becomes a page under a page you choose. One-time setup:
  1. Go to [notion.so/my-integrations](https://www.notion.so/my-integrations) → **New integration**. Name it Jarvis and copy its secret.
  2. In Notion, open the page you want things to go under → **•••** → **Connections** → add Jarvis.
  3. In Jarvis Settings, paste the secret and that page's link.

The Notion secret is stored encrypted, like the Claude key, and is only ever sent to Notion.

## Things to say

- "Remind me to call Raj at 4."
- "Note: the Wi-Fi password for the office is on the fridge."
- "What did I note about the office?"
- "Move the Raj reminder to 5." / "Cancel it."
- "Open Spotify." / "Close Chrome."
- "Search for flights to Goa next weekend."
- "Put dinner with Anu on Saturday at 8 in my calendar."
- "Email priya@example.com the notes from today's call."
- "Send everything tagged work to Notion."

## Settings and files

- **Settings** (⚙ or tray menu): API key, Claude model (Opus is smartest; Haiku is fastest and cheapest), spoken replies, the camera preview, the wake word, connections, handwriting samples.
- **Apps Jarvis can open:** tray menu → **Edit apps list**. Only apps listed there can ever be opened or closed. The file explains the format.
- **Your notes:** tray menu → **Open notes file** (a readable `notes.md`). Everything lives in your user data folder, shown in Settings.

## Privacy

- Speech recognition and hand tracking run entirely on your computer. The camera image never leaves it.
- The microphone is only on while the orb is green (listening), unless you switch on the "Jarvis" wake word.
- What gets sent to Claude: the transcribed words of what you said, or the picture of what you wrote in the air (with your handwriting samples), plus the current time and your recent exchanges. Nothing goes out until you hold a palm, press the shortcut or say "Jarvis".
- Calendar events and emails are only opened for you to confirm; Jarvis never saves or sends them by itself.

## Tips

- Light your hand from the front. The HUD's **CAMERA** line shows frames per second; under 20 means more light is needed.
- Write big and at a steady speed. A few words at a time read best.
- Keep your hand within the middle of the camera's view: that area maps to your whole screen.

## Building the installers

Each installer has to be built on its own system:

```bash
npm install
npm run dist:mac      # on a Mac      → dist/Jarvis-0.2.0-arm64.dmg
npm run dist:win      # on Windows    → dist/Jarvis Setup 0.2.0.exe
npm run dist:linux    # on Linux      → dist/Jarvis-0.2.0.AppImage
```

Or let GitHub build all three: put this folder in a GitHub repository, then **Actions** → **Build installers** → **Run workflow** (see `.github/workflows/build.yml`). The installers appear under the run's **Artifacts**. Pushing a tag such as `v0.2.0` also attaches them to a Release.

The speech model (about 80 MB) is downloaded on first start rather than bundled, so the installers stay around 180 MB.

## Development

```bash
npm test          # storage, app matching, connections, handwriting samples, offline behaviour
npm run test:e2e -- <data-dir> <model-cache-dir> <speech.wav>                # the full app in Electron (Linux, xvfb)
npm run test:e2e2 -- <data-dir> <model-cache-dir> <"Jarvis, add lunch…".wav>  # wake word, training, calendar, email, Notion
```

The end-to-end tests run the real app with a synthetic camera, a WAV file as the microphone, and a local stand-in for Claude and Notion. Set `JARVIS_EXE=dist/linux-unpacked/jarvis` to test the packaged app instead.

`src/main.js` is the main process (window, tray, reminders, settings), `src/brain.js` the Claude tools, `src/connect.js` calendar, email and Notion, `src/handwriting.js` your handwriting samples, `src/asr.mjs` speech recognition, and `renderer/` the HUD.
