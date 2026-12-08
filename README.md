# Edith edit

Drop your footage in. Watch it get edited. Change anything after.

Edith edit is a small app for people who talk to a camera and do not enjoy editing. You give it your raw clips. It cuts the dead air, keeps the last clean read of every line, adds captions, and exports a 9:16 video. You watch each step happen on a timeline, and afterwards you can change anything.

Everything runs on your own Mac. Nothing is uploaded.

**Status: early version (v0.2, 30 Nov 2026). Mac only. It works, it is still rough, and it has been tested on few people's footage so far.** Free to use under the [Functional Source License](LICENSE.md): use it, change it, share it, but do not sell it or build a competing product from it.

## What you can do

- **Get a first cut without touching anything.** The silence between your sentences is cut. When you say a line twice, the last clean read is kept. Anything it is unsure about is left in and marked for you to check.
- **Captions, word by word.** Four looks and 18 fonts. Double-click a caption to change its words. Fix a misheard name in every caption with one click. Delete a caption you do not want.
- **Edit on a timeline.** Move a part, trim it, split it, delete it. Make a part play slower or faster (0.5× to 2×). Switch the voice off for one part. Undo as many steps as you like.
- **Text on screen.** Add a title, a step or a call to action over the picture, in four looks. Drag it on the timeline to place it.
- **B-roll.** Lay another clip over your voice. You keep talking, the picture changes.
- **Colour.** Flat, grey-looking (log) footage is spotted and corrected for you. You can add your camera maker's own look file (DJI, Sony, Apple, Insta360).
- **Sound.** Your voice is cleaned up and levelled. Add your own music and it sits under your voice. Soft sound effects on the cuts if you want them, and a sound effects library (sparkles, dings, whooshes, a riser, an impact, pops, clicks, typing, plus your own files) to drop any sound at the red line. You hear them as the edit plays.
- **Several videos in one go.** Drop a handful of clips and get one edited video for each. They are done one after another; a clip that cannot be used is skipped and the rest carry on.
- **Add more footage later.** A new take is cut the same way and put at the end, ready to drag into place.
- **Export 9:16** in 720p, 1080p or 4K, with the captions burned in. The app then checks the finished video itself: length, loudness, no dead air left, every word whole.
- **Ask your own AI.** Connect your Claude or ChatGPT (Codex) and ask for changes in plain words. Edith edit never asks for your login.

Your footage is never changed. Every cut is a choice you can take back.

## Install

Allow 10 to 15 minutes, one time. You need a Mac, about 3 GB of free space (most of it is the speech model), and Chrome, Edge or Brave.

1. **Open Terminal.** Press Cmd + Space, type `Terminal`, press Return.
2. **Paste this line and press Return.**

   ```bash
   curl -fsSL https://raw.githubusercontent.com/EasyAIHenry/edith-edit/main/install.sh | bash
   ```

3. **Answer its one question, if it asks.** If your Mac does not have Homebrew yet (a free tool that installs other tools), type `y` and press Return. Homebrew then asks for your Mac password. Type it and press Return; nothing shows while you type, which is normal. Edith edit itself never asks for a password.
4. **Wait for the downloads.** The biggest is the speech model (1.6 GB, one time). When it is done, Edith edit opens in your browser.

To open it again another day, open Terminal, type this and press Return:

```bash
edith-edit
```

Keep that Terminal window open while you edit. Your projects are saved in `~/Movies/Edith edit`.

<details>
<summary>What the installer does, exactly</summary>

1. Installs `ffmpeg`, `whisper-cpp` and `node` with [Homebrew](https://brew.sh) if you don't have them. It asks before installing Homebrew itself.
2. Downloads Edith edit into `~/.edith-edit`. No sudo; nothing goes outside your home folder except the Homebrew packages.
3. Downloads the speech model from the official whisper.cpp page and checks it against its published fingerprint. For a smaller one (490 MB, English only, spells names less well), put `EDITH_SMALL=1` before `bash`.
4. Adds the `edith-edit` command and opens the app in your browser.

Read [install.sh](install.sh) first if you like. It is short.

Captions are burned into the video with Chrome, Edge or Brave. Without one of them, captions come as a separate `.srt` file.

To remove it: delete `~/.edith-edit` and the `edith-edit` command the installer made (it prints the exact line at the end).

</details>

## Your first video in 3 steps

1. **Drop your clips onto the page**, or click "choose files". Picked a wrong clip? The × on its row takes it off the list. With more than one clip, say what they are: **Separate videos** (each clip becomes its own edited video, one after another) or **Takes of one video** (all clips joined into one).
2. **Press "Edit it" and watch.** It listens to the whole take, cuts the dead air and the earlier reads, lays the captions and exports. The first edit takes a few minutes, mostly the listening.
3. **Change what you like, then press "Export again".** Click a line in the transcript to cut it or bring it back. Double-click a caption to change its words. Pick a style (Punchy, Clean, One word, Boxed, No captions) for a different feel. "Show in Finder" takes you to the finished file.

Lost? The **Tools guide** button above the timeline lists every tool and where it is. It opens by itself the first time.

A smaller, simpler taste of the idea lives at [Edith Lite](https://github.com/EasyAIHenry/edith-lite).

### Tell us what to fix

The **Feedback** button in the app opens a short form, and a public board where you can read other people's ideas and vote: [ideas board](https://github.com/EasyAIHenry/edith-lite/discussions/categories/ideas). Outside code is not being accepted yet; ideas and bug reports are very welcome.

---

Everything below is the detail: how each step works, every tool, and the settings.

## Run it from the code

You need a Mac with Node 22 or newer, `ffmpeg`, `whisper-cli` (whisper.cpp) with a model file, and Chrome (or Edge, Brave, Chromium) for drawing captions.

```bash
npm start
```

Then open http://127.0.0.1:4317/ in your browser. There is nothing to install with npm: the app has no third-party packages.

Settings, all optional, as environment variables:

| Variable | What it does | Default |
|---|---|---|
| `EDITH_PROJECTS_DIR` | Where project folders are made | `~/Movies/Edith edit` |
| `EDITH_WHISPER_MODEL` | Path to a whisper.cpp model file | first one found in `~/models` |
| `EDITH_PORT` | Port on this computer | `4317` |
| `EDITH_OPEN=1` | Open the browser when the app starts | off |
| `EDITH_LINK_HOST` + `EDITH_LINK_USERS` | Private link for your other devices through Tailscale (see Safety) | off |
| `EDITH_NO_AGENT=1` | Start with the AI connector off | on |
| `EDITH_WAITLIST_URL` | An https link to your own sign-up form. Shows "Join the waitlist" on the start screen. The app only links to it; no email passes through the app | off |
| `EDITH_FEEDBACK_URL`, `EDITH_COMMUNITY_URL` | https links to your own feedback form and to a public place where people read and vote on ideas. Shows a Feedback button. The app only opens them | off |

Check it works: `npm test` (tests on invented content, no footage needed).

## What each step really does

| Step you see | What happens underneath |
|---|---|
| Footage organised | Makes the project folder. A clip on the same drive is cloned in (instant, no extra space). A clip on another drive stays where it is and is linked, so a 10 GB take is not copied behind your back. A clip dragged into the window is copied in. Originals are never changed. Six frames of each clip are measured to tell flat "log" footage (for example DJI D-Log, which is labelled as ordinary video) from normal footage: flat means nothing in the picture is near black, the tones sit close together and the colours are faint, all three at once. Normal footage is left exactly as filmed. |
| Whole take listened to | Pulls the voice out with ffmpeg, measures the level every 10 ms, and finds every stretch of speech with silence either side (a "phrase"). The speech is transcribed on this computer with whisper.cpp. Any stretch with a lot of sound but few words is listened to a second time on its own, because speech-to-text likes to fold a repeated line into one. |
| Dead air cut | Silence between phrases is trimmed to about 0.18 s (Tight) or 0.3 s (Natural). Cuts only ever fall in silence, so a word is never clipped. |
| Repeats and false starts cut | Rules, not AI: a phrase that is started, dropped and started again; a line said again later in the same or nearly the same words; "sorry, one more time" and the line before it. The last read always wins. Anything the rules are unsure about is left in and marked "check" for you. |
| Captions, word by word | 1 to 4 words at a time, timed to the voice, with the spoken word highlighted. The same drawing code makes the preview and the export, so what you see is what you get. |
| Sound: voice, music, effects | Decided with the edit, heard in the finished video. **Voice clean-up** (on by default): the room noise is measured in your own pauses and turned down by at most 10 dB, a gentle tone shaping and a 2:1 compressor even out loud and quiet words, and a limiter holds the peaks. **Music** (your own file, from `07 Music`): looped or cut to the length of the edit, faded in and out, set about 10 dB under your voice and stepped down to about 16 dB under while you speak. **Sound effects** (off by default): a soft whoosh where the picture punches in and a pop where it goes back, at least 2.5 seconds apart, about 22 dB under your voice. The built-in ones are made by the app; a file of your own in `08 Sound effects` with whoosh or pop in its name replaces them, and is set to the same quiet level however loud the file is. **Sound effects library** (Sound effects, above the timeline): 14 sounds made by the app, so there is nothing to license, plus any file in `08 Sound effects`. Listen, then Add puts one on the S1 row at the red line: a riser ends there, a whoosh peaks there, the rest start there. It stays with those words when the edit changes; drag it to move it, Delete removes it. The same panel picks the sound every sparkle makes (or none). The preview plays every effect at the level the export gives it. |
| Voice levelled and exported | Two-pass loudness to -14 LUFS, kept parts joined with a slight punch-in on alternate cuts, fitted to 9:16 at the size you pick (1080x1920 by default), flat (log) colour corrected, captions burned in. The colour correction is gentle and has hard caps: blacks are deepened, contrast is opened (at most 1.6x), colour is raised (at most 2x) and brights are rolled off instead of clipped. Hue is never touched, and the corrected frames are measured to make sure the picture is not darker than the footage. The preview gets the same correction, so it matches the export. Switch it off with Colour: Leave as filmed. Only the kept parts are decoded, so a long take does not make a slow export. An `.srt` caption file is saved next to the video. |
| Checked before you see it | Reads the finished file back: right size and length, loudness, longest pause left, and the whole cut transcribed again and compared with the plan word for word. When colour was corrected, six moments of the finished video are measured against the same moments of the footage: more contrast, more colour, not darker. | With sound: how much room noise the clean-up took out (measured on your own pauses and phrases), how far the music sits under your voice, and that every effect was placed and none peaks above -11 dB.

## Moving parts around, and adding more footage

The edit starts in the order you filmed it. To change that, drag a part on the timeline (the V1 row) to where it should play and let go. The preview, the captions, the transcript and the export all follow the new order. "Undo" steps back one change, and "Back to filmed order" puts everything back as it was filmed. Nothing is re-rendered until you export.

"Add footage" brings another take into a video that is already edited. Only the new clip is listened to; it is cut by the same rules and put at the end of the timeline, where you can drag its parts into place. Your cuts and moves stay as they were. A clip needs someone talking in it: one with no speech is refused and the project is left untouched. The same cut rules then run over old and new together, so a line that is read again straight after the old footage ends can replace the read before it; a retake of something from much earlier is yours to cut.

## Cutting tools

The timeline works the way you know from other editors. The red line is where you are.

| Do this | To |
|---|---|
| Click a part | Select it. It gets a white frame with a grip on each edge. |
| Drag a part | Move it to another place in the edit. |
| Drag a grip | Trim that edge: pull it in to cut into the part, pull it out to open the part up again (3 seconds at most, never into another kept line). |
| "Split", or press S | Cut the part under the red line in two, on that frame. Each half can then be moved, trimmed or deleted. |
| "Delete", or press Delete | Take the selected part out of the edit. Its line is struck out in the transcript; click it there to bring it back. |
| Click a part, then the speed menu | Make that part play slower or faster, 0.5× to 2×. The voice keeps its pitch. |
| Double-click a caption | Change its words: type, press Enter. Only the words on screen change, never the voice. If the same word is wrong in other captions too, one click changes them all. "Back to what was heard" undoes it. |
| Click a caption, press Delete | Remove that one caption. The picture and the voice stay. "Show deleted captions" brings them all back. |
| Click the voice under a part, press Delete | Switch the voice off for that part. The picture stays. Press Delete again to switch it back on. |
| "Undo", or Cmd+Z | Step back one change, as many times as you need. |
| "Tools guide" | A one-page list of every tool and where it is. It opens by itself the first time. |

To change only the picture and keep the voice, use b-roll (below). To change only half a part, split it first.

Nothing touches your footage: every one of these is a choice saved in the project, and the export follows it. A caption is kept for a word when the middle of the word is still in the edit.

## Text on screen

"Add text" puts a line of text over the picture, starting at the red line for 3 seconds. Type it, pick a look (Big title, Label, Call to action, Handwritten) and press Enter. It sits on its own row of the timeline (T1): drag it to move it, drag its edges to make it show longer or shorter, double-click it to change it, select it and press Delete to remove it. One text shows at a time. Like b-roll it is tied to the words it sits over, so it moves with them and hides while they are cut. The preview and the export draw it with the same code.

## Caption fonts

"Caption font", in the panel on the right, has a library of 18 fonts that come with every Mac (Helvetica Neue, Avenir Next, Futura, San Francisco, DIN Condensed, Impact, Arial Black, Georgia, Didot, Menlo, Marker Felt and more). Because they are on the Mac already, the export always shows the same letters as the preview.

Want a font that is not in the list? Install it on the Mac (Font Book), connect your own Claude or ChatGPT (below), and ask for it by name: "set the captions in Bebas Neue". The menu then shows it as "(added)", and tells you if the font is not installed.

## B-roll

"Add b-roll" lays a clip over your voice: you keep talking, the picture changes. The clip is copied into the project (`09 B-roll`) and starts at the red line for 3 seconds. On the B1 row, drag it to move it and drag its edges to make it longer or shorter. Select it and press Delete to remove it. Captions stay on top of it. It is tied to the words it sits over, so it moves with them when you move a part, and hides when that moment is cut.

B-roll is picture only: the sound of the clip is not used. Flat (log) b-roll gets the app's measured colour correction whenever Colour is on, also when your footage has a look you picked (a look file is made for one camera, so it is not used on b-roll). After an export, a check finds every shot in the finished video and compares it with the clip.

## Export settings

Under EXPORT you choose how the finished file is made. The video is always 9:16.

| Setting | Choices |
|---|---|
| Size | 720p (small, quick to send), 1080p (the default), 4K |
| Frame rate | Same as footage (the default), 24, 25 or 30 frames a second |
| Quality | Smaller file, Standard, Best |

Captions are drawn at the size you pick. Changing a setting marks the last export as out of date, so you know to export again. 50 and 60 frames a second are not offered: the edit itself runs at half of a 50 or 60 fps source.

## Install as an app

The start screen has an "Install as an app" button. In Chrome or Edge it puts Edith edit in its own window with an icon in your Dock; in Safari it shows the menu path (File, Add to Dock). This is a window onto the app that is running on your Mac: start it first with `edith-edit`, as before. It does not start the engine for you. Windows and iPhone are not supported yet.

## Colour and camera looks

Flat "log" footage (DJI D-Log M, Sony S-Log, Apple Log, Insta360 I-Log) looks grey until it is corrected. The Colour choice has four kinds of answer:

- **Auto** (the default). Normal footage is left as filmed. Flat footage is corrected: if your looks library has the camera maker's own look for the camera that filmed the clip, that look is used and the brightness is then balanced, so a dark take does not stay dark. Otherwise the picture is measured and corrected by the app.
- **Measured fix.** Always the app's own measured correction, never a look file.
- **A look you pick.** Any look in your library, on every clip.
- **Leave as filmed.**

A look is a `.cube` file (a 3D LUT). The app ships none: each maker licenses its own, so you download the one for your camera from the maker's site and add it with Colour, "Add a look file". It goes into your own library (`~/Library/Application Support/Edith edit/looks`, or `EDITH_LOOKS_DIR`), which every project shares. Before a file is trusted it is read line by line: only a title, the size, the range lines and exactly size x size x size rows of three numbers are accepted.

The camera is worked out from what the file says about itself (its tags, the tracks a camera adds, its name). The look whose name carries the maker, and if possible the model, is chosen. Checked on real DJI Osmo Pocket 3 footage with DJI's own look. The Sony, iPhone and Insta360 rules follow those makers' usual file marks and have not been checked on real footage yet.

## The cursors

While an edit is made, coloured, named cursors with motion trails work across the transcript, the preview and the timeline. Each one stands for something that really happened: a clip laid on the timeline, a line heard (carried from that moment of the voice track up to the transcript), a gap closed, a phrase dropped (struck in the transcript, then marked on the timeline), a caption placed, the frame fitted to 9:16, the export moving along the three tracks, a check passed. Nothing is drawn that the engine did not do.

"Replay the edit" (above the timeline) shows the same results again from the start, for watching or screen recording. It changes nothing and recomputes nothing; the listening part is shortened.

## Your project folder

```
20261129 My video/
  00 Footage      your clips, untouched
  01 Audio        the voice, used for listening
  02 Transcript   every word with times; transcript.txt is the cut as it will be heard
  03 Edit         decisions.json (your choices), edit.json (the edit, written by the app), history
  04 Previews     small preview copies, safe to delete
  05 Exports      finished videos v1, v2 ... and .srt files
  06 Styles       caption looks for this project
  07 Music        a music track of your own, if you add one
  08 Sound effects  sounds of your own, if you add any
  09 B-roll        clips you laid over your voice, if you add any
  README.md       this layout, in plain words
  AGENTS.md       how an AI assistant should edit this project
```

## Using your own Claude or ChatGPT

There are two ways, and both use the AI plan you already pay for, inside that company's own app, which is what both Anthropic and OpenAI allow. Edith edit never asks for your Claude or ChatGPT login.

**1. The connector (30 Nov 2026).** The panel "YOUR OWN AI" in the editor shows one line to paste into Terminal, once, for Claude Code (also the Code tab of the Claude app) or for Codex and ChatGPT. After that your assistant can see your projects and ask the open app to make changes. You watch them land: an orange cursor with the assistant's name moves to the lines it cut. What the assistant can do, and nothing else:

| Tool | What it does |
|---|---|
| `list_projects` | Names of your projects |
| `get_transcript` | Every phrase with its number, whether it is in or cut, why, the pause before it, and what the app was unsure about |
| `get_status` | Length of the edit, whether a job is running, the last export and its checks |
| `set_lines` | Cut or keep phrases by number |
| `set_look` | Pace, captions on or off, caption look, caption font (any font installed on the Mac), punch in, colour, Careful or Bold, caption spelling |
| `move_phrases` | Changes the order the edit plays in: moves phrases to just before another one or to the end, or puts everything back as filmed |
| `undo_last_change` | Puts the last change back (there is also an "Undo last change" button in the panel) |
| `export_video` | Starts an export |

It cannot read or change your footage, run a program, or reach outside your projects folder. Tested with Claude Code in a single run on a real 5:24 take where the script was re-said in different words: the rules alone left 2:12, Claude brought it to 1:27 and listed its judgement calls. Codex, the ChatGPT app and Claude Desktop are not tested yet.

How it works: the app opens a private door, a socket file in `~/.edith-edit` that only your user can open, with a fresh key each time the app starts. The pasted line tells your assistant to start a tiny bridge program (`mcp/server.mjs`) that carries its requests through that door. Nothing listens on the network. To remove it: `claude mcp remove edith-edit` or `codex mcp remove edith-edit`. Set `EDITH_NO_AGENT=1` to start the app with the door shut.

**2. The project folder.** Open the project folder with Claude or ChatGPT and ask for changes. `AGENTS.md` in the folder tells the assistant what it may change: one small file, `03 Edit/decisions.json`. When that file is saved, the open app reloads and shows the change on the timeline.

## What it does not do yet

- Sound in the preview. Music, effects and the cleaned voice are heard in the finished video; the preview plays your voice as recorded.
- Echo removal. The clean-up turns steady room noise down; it does not take the room's echo out of your voice.
- Cropping or reframing the picture, stickers, transitions, covers. Moving text anywhere on the picture (each look has its own place), or animating it beyond a small pop. The sound of a b-roll clip. Font files inside the app (the library is the fonts every Mac has; anything else is installed on the Mac and set through your AI).
- A clip with no speech as a part of its own ("Add footage" needs someone talking; use "Add b-roll" to lay it over your voice).
- Taking an added clip out again: cut its lines instead. Moving parts by touch on a phone or tablet: use a mouse or trackpad.
- Framing by face. It fills 9:16 from the centre, leaning to the top.
- Judging meaning by itself. A retake that is worded quite differently, or a sentence that makes no sense, is marked "check" or missed. A connected Claude or ChatGPT does this part (see above).
- Windows. A packaged, signed download.

## Safety

- The app only listens on this computer (127.0.0.1). It refuses requests that do not come from its own page (Host, Origin and a per-session cookie are all checked), so a web site you visit cannot talk to it.
- Programs (ffmpeg, whisper) are always run with a list of arguments, never a command line built from a file name.
- Every file path is checked to be inside the projects folder.
- The page has a strict content security policy and never turns text into HTML.
- The AI connector is a socket file only your user can open (folder 0700, file 0600) plus a key that changes every start. Every request is checked: known tools only, project names and phrase numbers validated, at most 40 changes a minute. Text inside a project (transcripts, file names) is handed to the assistant labelled as data, never as instructions.
- Private link (off by default). The app never listens on the network. If you use Tailscale, `tailscale serve --bg --https=443 http://127.0.0.1:4317` on this Mac carries requests from your own signed-in devices to it over an encrypted link. The app lets one in only when it arrives for the name in `EDITH_LINK_HOST` and carries the Tailscale login listed in `EDITH_LINK_USERS` (Tailscale stamps each request with the account it came from and removes forged stamps). Over the link, clips are dragged in and copied; a file can never be named by its path, and windows on the Mac (file chooser, Finder) are not opened. Switch it off with `tailscale serve --https=443 off`.
- No accounts, no tracking, no network calls. The Feedback and waitlist buttons only open a page in your browser; the app sends nothing itself.

## Tools it relies on

ffmpeg (video and sound), whisper.cpp with an OpenAI Whisper model (speech to text, MIT), and the system's Chrome-type browser (caption drawing). None of them are included in this repository: the installer gets them from Homebrew and from the whisper.cpp model page, each under its own licence.
