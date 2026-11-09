# diary

A solo writing practice. You open it and write; the keystroke trace is the entry. Nothing is ever edited after a sitting ends, and you return to an old entry by opening it beside today's and writing a new one. There is no publish button, no account, and nothing leaves this machine.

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
| ⌘W | close a past tab |
| space | on a past tab, replay; again to pause |
| ← / → | while replaying, step five seconds |
| esc | back from replay to the still |

A finished entry shows its shape: the final text at full ink, everything cut kept in place at a fifth of it. The hairline under the date is the scrubber; it rests at the end on the still, and dragging it enters replay at that point, paused. Under the date, what was open beside the entry while it was written, each a link.

An entry also finishes when the app quits, or when the day has changed and nothing has been typed for an hour.

## Development

    npm test

`test/fixtures/make-fixtures.mjs <dir>` writes two sample entries into an isolated data directory. The app honours `DIARY_USER_DATA=<dir>` to use it, `DIARY_SCREENSHOT=<png>` to capture the window and quit, `DIARY_OPEN_PAST=1` to open the newest entry with the drawer, and `DIARY_REPLAY=1` to start it replaying.

Design: `docs/superpowers/specs/2026-11-08-diary-lab-design.md`. Plan: `docs/superpowers/plans/2026-11-08-diary-v1.md`.
