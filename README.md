# diary

A solo writing practice. You open it and write; the keystroke trace is the entry. Nothing is ever edited after a sitting ends, and you return to an old entry by opening it beside today's and writing a new one. There is no publish button, no account, and nothing leaves this machine.

Published for reference. It is one person's tool, built for their own machines and not packaged for anyone else's; the design record under `docs/` says why it is the way it is. The trace engine under `src/trace/` is the same one [metalogue](https://github.com/lukeburns/metalogue) carries, where several hands write at once. 0BSD.

## Run

    npm install
    npm start

Entries are plain files under `~/Library/Application Support/diary/entries/<year>/`, one `.ndjson` per entry and a `.txt` of its final text. Those files are the diary. Copy them and the diary moves.

Beside them, `store/` holds two encrypted Hypercores: a journal for this device, where each entry is a run of blocks (its header, one block per second of writing, its end line), and an index that points into it. `store.key` holds their key wrapped by the macOS keychain. The open entry is mirrored into the journal as you write, so a follower of this device's journal would see the writing as it happens; that is the shape device sync and live following will use. The store is derived from the files and rebuilt from them at launch, so deleting `store/` loses nothing.

## Keys

| | |
|---|---|
| type | starts today's entry at the first character |
| ⌘↩ | finish the entry; the page clears |
| ⌘N | finish and begin a new entry |
| ⌘\ | drawer with every entry |
| ⌘] / ⌘[ | back / forward in time within this tab (from the writing tab, ⌘] opens the previous entry in a new tab) |
| ⌘⇧[ / ⌘⇧] | move between tabs |
| ⌘W | close a past tab; the × on the tab in hand does the same |
| space | on a past tab, replay; again to pause |
| ← / → | while replaying, step five seconds |
| esc | back from replay to the still |

A finished entry shows its shape: the final text at full ink, everything cut kept in place at a fifth of it. The hairline under the date is the scrubber; it rests at the end on the still, and dragging it enters replay at that point, paused. At its left end, play: it starts the entry from the beginning, and pauses and resumes it while it runs. Under the date, what was open beside the entry while it was written, each a link.

A past entry is open in one tab at a time: choosing it again, from the drawer or by stepping, goes to that tab. When the tabs no longer fit, the row scrolls and the tab in hand stays in view.

An entry also finishes when the app quits, or when the day has changed and nothing has been typed for an hour. On the phone there is no quit; see below.

## Two devices

The foot of the drawer (⌘\) has two quiet acts. "invite a device" shows a single-use invite, good for ten minutes, for one other device. "join another diary" takes an invite pasted in. Joining recreates this device's store under the shared diary key; its own entry files stay and are indexed again under that key.

Paired devices find each other over the Hyperswarm DHT on a topic derived from the diary key, and replicate each other's index and journal whole, so each holds the entire diary. There is no server. Entries from another device list with its name; an entry still being written there opens and re-reads itself each second. Both devices must be awake to sync; an always-on blind peer is the next step.

## Phone

The same page in a WebView, the same core in a Bare worker, in an Expo app under `mobile/`.

    npm run build:web                 # bundles the page into mobile/web/index.html.js
    cd mobile && npx expo prebuild --platform ios --no-install && (cd ios && pod install)
    npx expo run:ios --device "iPhone 17"

The phone makes its own device id and diary key on first start (kept in the keychain). The entries drawer is the desktop's: swipe in from the left edge and it slides in with the page pushed beside it; a tap on the page, an entry or a tab closes it. "finish" sits at the top right of the writing tab only. To join a desktop diary, open the drawer, tap "join another diary" and paste an invite from the desktop's "invite a device"; the phone drops its own empty diary and adopts the desktop's key. Leaving the app, or locking the phone, does not finish the entry: what is written is flushed to disk and the sitting goes on when you come back, even if the system ended the app meanwhile (the page takes the entry up from disk, words so far in place and the clock running from its start). A sitting ends by "finish", or on its own once the day has turned and nothing has been typed for an hour. Installing on a real iPhone: put the Apple team id in `app.json` under `expo.ios.appleTeamId` (prebuild writes it into the Xcode project), turn on Developer Mode on the phone, connect and unlock it, then

    xcodebuild -workspace ios/diary.xcworkspace -scheme diary -configuration Release \
      -destination 'generic/platform=iOS' -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
    xcrun devicectl device install app --device <name or id> <path to diary.app>

The first run asks the phone to trust the developer under Settings, General, VPN & Device Management. A free personal team's install lasts seven days; a paid developer account's lasts a year. A Release build carries the page and the core inside it and does not need Metro or the Mac.

In a development build the app also polls `http://localhost:8790/command.json` on the Mac, so a test can drive the simulator without tapping it: `{"id": 1, "pair": "<invite>"}` joins a diary, `{"id": 2, "js": "..."}` runs script inside the page. Each id runs once. Serve a directory holding that file with `python3 -m http.server 8790 --bind 127.0.0.1`. (The `diary://pair?invite=` link exists too, but `simctl openurl` shows an "Open in diary?" prompt that only a tap dismisses.)

## Carrying the earlier app in

the earlier app kept each entry as a log of editor transactions. `tools/earlier/import.mjs` replays that log and writes each entry as a sealed diary entry, dated as it was, with `origin: "the earlier app"` in its header so the drawer says where it came from:

    node fetch.mjs /tmp/earlier.json
    node tools/earlier/import.mjs --data /tmp/earlier.json --who you@example.com,<firebase uid> --root ~/Library/Application\ Support/diary --dry-run
    node tools/earlier/import.mjs --data /tmp/earlier.json --who you@example.com,<firebase uid> --root ~/Library/Application\ Support/diary

`--who` lists the emails and Firebase uids you wrote under, since the earlier app saved one or the other depending on the route; only those entries are taken.

Each entry's id is derived from its source, so running it again adds nothing twice. The desktop indexes the new files on its next launch. To take them out again, delete the files whose header says `the earlier app` and the `store` directory beside them; the store rebuilds from the files (and the phone needs pairing again).

## Development

    npm test

`test/fixtures/make-fixtures.mjs <dir>` writes two sample entries into an isolated data directory. The app honours `DIARY_USER_DATA=<dir>` to use it, `DIARY_SCREENSHOT=<png>` to capture the window and quit, `DIARY_OPEN_PAST=1` to open the newest entry with the drawer, `DIARY_REPLAY=1` to start it replaying, `DIARY_TYPE_AND_CLOSE=<text>` to type and press the red button, and `DIARY_DEBUG=1` to log timings. Dev runs render offscreen and never take focus.

Two instances on one machine: `node tools/testnet.mjs` prints a local DHT bootstrap list; pass it as `DIARY_BOOTSTRAP` to both. `DIARY_INVITE_OUT=<file>` makes an instance write an invite; `DIARY_PAIR_WITH=<file>` makes a fresh one join with it. `node tools/pair-probe.mjs <file> '<bootstrap>'` pairs a throwaway Node device with a running instance and reads its newest entry.

Design: `docs/superpowers/specs/2026-11-08-diary-lab-design.md`. Plan: `docs/superpowers/plans/2026-11-08-diary-v1.md`.
