# Diary (solo lab) — design

Date: 2026-11-08. Written by Claude from a brainstorming session with Luke Burns. Decisions are Luke's unless marked **(my call)**. The prior-art research behind this is in `docs/reports/Diary and writing practice prior art.md`; the mockups Luke reacted to are in `.superpowers/brainstorm/`. This document lives in the the earlier app repo because the new app has no repo yet; it moves with the app.

## 1. Intent

A standalone desktop app for a solo writing practice. The writer opens it and writes. What is kept is the trace: every insertion, deletion, selection and scroll, with timestamps. The final text is one view of an entry; the trace is the entry. Entries are dated and never edited once finished. Return to an old entry happens by opening it beside today's and writing a new one, and the new entry records what was present while it was written. There is no publish button, no sharing, no account, and no network requirement. Luke's phrase for it: lab time, solo labbing, a place to practice listening through writing.

**Why this and not the earlier app.** the earlier app (SvelteKit + Firebase, 138 entries since June 2024) proved the recording idea but its entries feel provisional. Each post is once-and-done, the presentation is a feed of cards, and the whole thing lives behind a login on a platform built for a crowd before there was one. Substack's pull has faded for Luke for related reasons. The practice he wants is less concerned with the final product and returns to integrity of process, listening, following.

**The line this app does not cross.** A writing practice has two faces, sorted by who is present during the writing. If no one is, it is diary. If an audience is, whether watching live or anticipated as the reader of a draft, it is performance. This app is the diary face only. Performances (the erasure poems of March 2026, the earlier app's bulletin, a future public face) are a separate surface for a separate project. Nothing moves from the diary to a performance intact; a performance is written anew, the way an improviser carries the studio onto the stage without bringing the studio. The diary's second job is to be where the writer attends to the forces that pull toward that line, so the tool must not resolve the tug by making crossing easy.

**Seeds.** the earlier app itself, and its untracked `lab/` directory: a dependency-free record-and-replay engine (textarea plus measuring mirror, a requestAnimationFrame sampler that records minimal splices, a clock-driven player, keyframes every 200 events, and a power-law pause compression with separate writing-time and watch-time clocks). The engine moves over unchanged.

## 2. Goals

1. Luke wants to open it daily. That is the success condition; everything else serves it.
2. The trace is the entry. Everything typed is kept. Nothing is ever removed from the record.
3. Return without once-and-doneness. Open an old entry, write a new one in its presence, and the new entry carries that presence as provenance.
4. Words and their shape. No editor chrome, no formatting, nothing pretending to be paper. A finished entry shows what was cut in place, at about a fifth of the ink.
5. Private by structure. Nothing leaves the machine. Storage on the Holepunch stack so that a second device can later be paired the way PearPass pairs devices, without migrating.
6. Portable. The record format depends on nothing in the Pear layer, and every entry also exists as a plain file on disk.

## 3. Non-goals for this project

- Publishing, sharing, a public face, feeds, comments, witness, parallel play. These belong to a later project once this one is in daily use.
- Rich text. Plain text with newlines. the earlier app's ProseMirror was only ever used as a textarea.
- Editing a finished entry. Ever.
- A mobile app. Storage must be ready for one; the app is not built here.
- Audio, signatures or verification, anything AI.
- Converting the 138 the earlier app entries. Desirable, specified as a stretch in §9, not required for v1.

## 4. Anti-goals

Things that would make this a failure even if they worked.

- **Counting.** No streaks, goals, badges, dashboards, or any number presented as a target. Duration and keystroke count may appear as plain facts in an entry's record, the way a lab notebook notes the time. The research shows how reliably counting creeps back in (NaNoWriMo's arc, 750 Words, Day One streaks, even Logseq's reference counter).
- **A publish button**, or any affordance that aims an entry at an audience.
- **Timing as proof.** Keystroke rhythm is voice, never verification. A January 2026 paper (arXiv 2601.17280) shows timing forgery evades detection almost completely; the design should never imply otherwise.
- **A feed.** A column of cards tells the writer each item is over.
- **Hidden sync.** Nothing replicates unless the writer has paired a device. When a public face exists later, it is a separate store, not a visibility flag on the private one. Anytype's 2026 local-only leak is the cautionary case.
- **Pretending to be paper.** No ruled lines, textures, page curls or notebook chrome. Luke rejected these in mockups.

## 5. Constraints

- **Platform.** macOS desktop first, on Luke's Mac. Electron Forge app. Holepunch modules at their current upstream versions (hypercore 11, corestore 7, hyperbee 2, hyperblobs 2, autobase 7 if used), pinned. No spoon forks; the storage layer sits behind a small interface so it can be ported into spoon later.
- **Engine reuse.** `lab/session/{state,recorder,player,timeline,surface}.js` are the trace engine. They are browser-side, dependency-free, and come over as is, extended rather than rewritten.
- **No account, no server, no network** for any v1 feature.
- **Keyboard model (Luke's spec).** ⌘\ toggles the left drawer with the entry list. Tabs across the top. ⌘[ and ⌘] move to the previous and next entry within a tab. ⌘⇧[ and ⌘⇧] move between tabs.
- **Visual (from the accepted mockup).** Neutral field, not warm paper. Georgia (or the system serif) for the words at about 17px with line-height 1.65 and a measure near 58 characters. A small grey sans for dates. Pink `#c41a6e` only for the present: the caret, today's date, the moving clock during replay. Cut text in a finished entry at roughly 20% ink, in place, with no strikethrough or marks.

## 6. Concepts and behavior

### 6.1 Entry

An entry is one sitting's trace. It begins when the writer types the first character into a blank today-page and ends when it is finished (§6.6). An entry has:

- `id`: random 32 bytes, hex.
- `device`: the device's id (see §7.2).
- `started`: wall-clock start as ISO 8601 with the local UTC offset, plus the IANA time zone name.
- The event stream (§6.2), including presence events (§6.4).
- Derived, never stored as truth: final text, duration, keystrokes, characters typed and deleted, the still view.

Multiple entries per day are normal; the earlier app's record shows days with eight. An entry with no events is never created, so a blank page costs nothing. An entry whose final text is empty but whose trace is not (Luke has written these deliberately) is a real entry.

### 6.2 Trace format

The lab's event shape, kept so the engine's code moves unchanged, with a header line added:

```
{"v":1,"id":"…","device":"…","started":"2026-11-08T11:09:36.000-08:00","tz":"America/Los_Angeles"}
{"t":0,"d":[0,0,"i"],"s":1,"e":1,"dir":"none"}
{"t":118,"d":[1,0," "],"s":2,"e":2,"dir":"none"}
{"t":2410,"top":24,"left":0}
{"t":61000,"p":{"open":"<entryId>"}}
…
{"end":true,"t":539000}
```

- One JSON object per line (NDJSON). `t` is milliseconds since `started`, as in the lab. A frame records only what moved: `d` is a splice `[position, deletedCount, insertedText]` against the previous text, `s`/`e`/`dir` the selection, `top`/`left` the scroll, `p` a presence change (§6.4).
- Positions are UTF-16 code unit indices, matching the textarea's `selectionStart`. The lab's `diff()` guarantees any single edit is one contiguous splice.
- The final `{"end":true}` line seals the entry. A sealed file is never appended to.
- Pause compression, idle thresholds and keyframes are playback and analysis concerns, never stored. Raw gaps are always preserved. (asciicast v3 makes the same choice: relative intervals in the data, `idle_time_limit` only as a header hint.)
- Keyframes every 200 events are computed on load; a cache may be kept beside the file but is disposable.

### 6.3 Views of an entry

- **Writing.** Today's open entry is a plain textarea via the lab's surface. Cut text vanishes as the writer types, as in any textarea. No ghosts, no counters, no indicators while writing **(my call)**: the writing surface stays quiet, and the shape is something you see on return.
- **Still.** The default view of a finished entry. The final text at full ink, with every span that was cut kept in place at about 20% ink, so the shape of the entry on screen is the shape of its writing. Computed deterministically from the trace by a tombstone sequence: keep a list of every character ever inserted in document order, each alive or dead; a splice's position counts alive characters only; an insertion goes after the position's alive prefix; a deletion marks characters dead. Where dead characters already sit at the insertion boundary, placement is chronological **(my call)**: the dead text comes first and the new text follows it, and within a single replace-splice the cut text precedes its replacement. So deleting "teh" and retyping gives `teh the`, with the first word at a fifth of the ink. The still is read-only, selectable, copyable.
- **Replay.** The lab's clock-driven player on the lab's surface, started and paused with the space bar on a finished entry's tab; Esc returns to the still **(my call)**. Deletion vanishes during replay, exactly as the writer saw it; the alternative where deletion fades in place is an experiment for after the framework exists, not v1. The date line is the only control and clock: the entry's start time stays, and the current clock time advances in pink as it plays. Pauses are compressed with the lab's default pace (pass-through below 400 ms, power 0.3 above). No scrubber in v1.

### 6.4 Return and presence

- **Tabs.** Each tab shows one entry. There is at most one writing tab (today's open entry) and any number of past-entry tabs. The writing tab cannot navigate away from its entry; ⌘[ in the writing tab opens the previous entry in a new tab **(my call)**.
- **Presence.** While the writing tab has an open entry, opening or closing any other entry in another tab appends a presence event to the open entry: `{"t":…,"p":{"open":"<id>"}}` and `{"t":…,"p":{"close":"<id>"}}`. Provenance is therefore part of the trace, with timing, and means exactly "this entry was open beside me while I wrote." It is recorded always and shown quietly: a finished entry's still shows one small sans line under the date, `beside: Sunday 8 November 2026, 11:09` **(my call)**, listing the entries that were present. Nothing is ever aggregated across entries.
- **Drawer.** ⌘\ toggles a left drawer listing every entry, newest first, grouped by year, each row showing the date and the first words of the final text. Today's open entry sits at the top. Click opens the entry in the current tab; ⌘-click opens a new tab **(my call)**.
- **Within a tab**, ⌘[ and ⌘] replace the tab's entry with the chronologically previous or next one. Faraday's lesson from the research: an old entry read with its neighbors keeps its sense, so stepping through sequence is the primary way to move.

### 6.5 Dates

Each entry shows one date line in small grey sans: weekday, day, month, year and start time in the zone where it was written, for example `Sunday 8 November 2026, 11:09`. Today's shows in pink. An ordinal (the entry's position in this diary, Faraday's numbered paragraphs) is shown at the right of the date line, computed at render time from the index **(my call)**; entries are referenced internally by id, never by ordinal.

### 6.6 Finishing an entry

An entry finishes, and becomes immutable, when the first of these happens **(my call)**:

- the writer presses ⌘↩ on the writing tab, or
- the writer starts a new entry with ⌘N, which finishes the current one, or
- the app quits, or
- the local calendar date has changed and the entry has had no events for an hour.

Finishing appends the `end` line. A finished entry accepts no events. There is no undo of finishing and no reopening; the way to continue a thought is a new entry with the old one open beside it.

**What the writing tab becomes (my call; Luke agreed on 2026-11-08 "for now, will have to feel it to know," so revisit after a week of use).** A blank writing tab always exists, on launch and after every finish, and it cannot be navigated away from. When an entry finishes by ⌘↩ or ⌘N, the writing tab clears to a blank today-page; the finished entry does not stay on screen, and is reachable from the drawer or by ⌘[ in a new tab. This follows the design's own rule that the shape is something you see on return, and Goldberg's and Cameron's deferral of rereading. It also keeps provenance honest: if the finished entry stayed open beside the new blank page, every entry would record its predecessor as present at t=0 and the beside line would mean nothing. ⌘↩ and ⌘N on a blank writing tab do nothing.

**An unsealed entry found at startup (my call).** A crash, force-quit or power loss leaves a file with no `end` line. On startup it is sealed as of its last event, exactly as if the app had quit then. It is never resumed. Nothing is lost, the storage interface stays strictly append-to-a-new-file, and the recorder never has to start from a non-blank state. To continue the thought, the writer opens the sealed entry beside a new one.

**Revised 2026-11-22, after two weeks of use.** Luke, from the phone: "when I turn off the phone or change apps, it auto-finishes; I'd like for it to remain unfinished so I can return and continue." Leaving the app is not finishing. The phone has no quit: locking it, switching apps, or the system ending the app in the background are pauses in a sitting, not its end. What is written is flushed when the app leaves the foreground; an unsealed entry found at startup that still belongs to the current sitting (same local day, or less than an hour since its last keystroke, the same rule as the rollover above) is **taken up again**: its words so far are frame zero on the writing surface, the caret at their end, and the recorder's clock runs on from the entry's start, so the pause is in the trace as a pause. An unsealed entry from an earlier sitting is sealed at its last event, as before. The desktop keeps quit = finish, a quit being a deliberate act; a crash there still seals, since the desktop seals at startup before the page lists. The journal mirrors a taken-up entry live from the file so far, and closing a live range checks the journal against the file and appends the whole file afresh if a batch was missed.

**Tabs, revised the same day.** A past entry is open in at most one tab: opening it again, from the drawer or by stepping, goes to its tab. The tab in hand, when it is a past entry, carries the one way to put it down (a ×; ⌘W still works on the desktop). When the tabs no longer fit, the row scrolls and the tab in hand stays in view.

## 7. How it gets made

### 7.1 App shell

- **Electron Forge**, plain JavaScript ES modules, no UI framework **(my call)**. The lab is vanilla DOM and the UI is small: a drawer, tabs, one textarea surface, a still renderer, a date line. Svelte (the earlier app) is not carried over.
- **Process layout.** The renderer holds the engine and the views. Storage runs in the Electron main process (Node) for v1 **(my call)**, behind a small IPC interface (`listEntries`, `readEntry`, `appendEvents`, `finishEntry`, `openEntryForWriting`). The storage module is written against the subset of APIs that both Node and Bare provide, so that it can move into a Bare worker later (the shape Pear 3 sanctions for OTA updates, and the shape PearPass uses to share code with mobile) without rewriting. pear-runtime and OTA are not part of v1.
- **Lifecycle.** Quit through `app.quit()`, never `app.exit()`, so storage closes cleanly; a lingering process holding the Corestore lock makes the next launch hang (documented Holepunch trap). On quit, finish the open entry first.

### 7.2 Storage

Two layers, with a clear statement of which is canonical for what.

**Files are canonical for entry content.** During a sitting, events are appended to a plain NDJSON file at `<userData>/entries/<YYYY>/<started-iso>.ndjson`, flushed at least once a second and on every presence event. Appending to a file is crash-safe and cheap, and it is the writer's copy regardless of the app ("file over app"). On finish, the final text is also written beside it as `<started-iso>.txt`. The NDJSON file is the entry.

**The Holepunch layer is canonical for the index, and is the sync surface.** A Corestore at `<userData>/store` (RocksDB) holds:

- an index Hyperbee keyed by `entry/<id>` whose value is a JSON record with the header fields plus `status` (open or finished), derived stats, the presence list, and a content pointer `{device, blobId}`, and
- one Hyperblobs core **per device**, this device's own, into which each finished entry's sealed NDJSON is appended; the blob reference goes into the index record.

On startup the app reconciles: any `.ndjson` on disk not in the index gets indexed; any finished index record without a blob gets its file appended. Either layer can be rebuilt from the other, and the index can always be rebuilt from the files alone.

**Multi-device readiness, decided against PearPass's actual code (my call).** PearPass is built on Holepunch's `autopass` library: an Autobase in which every paired device is a writer and indexer, a HyperDB-on-Hyperbee view of small records, `blind-pairing` invites, `encrypt: true` on all cores with the vault key wrapped by an Argon2id-derived passphrase key, and no server, only DHT bootstrap plus encrypted blind-peer mirrors. That is the right end state for this diary. It is not the right starting point:

- PearPass was paused from active development on 2026-08-14, and its dominant user complaint is pairing reliability.
- Autobase has an open writer-freeze bug (holepunchto/autobase #374) with fix PRs dated 2026-11-04, and maintainers advise non-default `ackInterval` settings.
- autopass stores whole records as single blocks and caps files at 6 MiB; it is built for passwords, not event logs.

So v1 uses the plain index Hyperbee above, one device, no Autobase. The record shapes are chosen so that pairing later is mechanical and follows the pattern two community projects (PearSync, PearNote) already use on this stack: **Autobase as the manifest, per-device Hypercores for content.** When a second device is wanted, the app creates an Autobase whose first writer is this device, rebuilds the index into its view from the files (the index is derived data), keeps the per-device blobs cores exactly as they are, and adds the new device as a writer through a blind-pairing invite. Entry content is never linearized or merged by Autobase; an entry has one writer and is sealed. The storage interface in §7.1 does not change across that step.

**Device identity.** A random 32-byte device id generated on first run and stored in the index as `device/<id>` with a human label (the hostname by default). The device's blobs core key is stored in the same record.

**Encryption at rest.** Hypercore's `encryption` option on the index and blobs cores with a key generated on first run and stored in the macOS keychain via Electron's `safeStorage` **(my call)**. No passphrase prompt in v1. At pairing time the shared vault key replaces the device key, which means new encrypted cores and a reimport from files, a cost accepted now because it keeps v1 free of a passphrase and because the files make the reimport trivial. The plain NDJSON files are not encrypted by the app; they are protected by FileVault like the rest of Luke's home directory, a trade made deliberately so the files stay readable by anything.

**Versions.** Pin to the versions current on 2026-11-08 or later: hypercore 11.40.x, corestore 7.16.x, hyperbee 2.27.x, hyperblobs 2.13.x; autobase 7.28.x if used. Hypercore 11 requires RocksDB storage, not random-access-storage.

### 7.3 Trace engine

Lift `lab/session/*.js` into a `trace/` package in the new repo. Extend, don't rewrite:

- A header record and a persistence hook on the recorder: emitted frames are batched and sent over IPC to be appended to the entry file.
- Presence events, appended by the shell when another tab opens or closes an entry.
- The still renderer (tombstone sequence, §6.3), as a pure function from events to a list of `{text, alive}` runs.
- Tests on the pure modules with `node:test`: splice round-trips, `stateAt` against full replay, timeline monotonicity, still renderer against hand-built traces including the empty-final case.

### 7.4 UI

- Window title: today's date. Tabs in the title bar area, labeled by date. The drawer on the left. Main column centered, max 58ch.
- Three views per §6.3. The writing view is the lab surface with the textarea editable; the still is static DOM; replay reuses the surface read-only with the lab's drawn caret and selection.
- No toolbar, menu beyond macOS defaults, settings UI, or preferences in v1. A JSON config file in `userData` may hold the font and pace values.
- Reduced motion respected; keyboard focus visible; the drawer and tabs fully keyboard operable.

### 7.5 Not building

No sync, pairing, public face, export UI, search, tags, images, or audio in v1. Search across entries is likely wanted soon after and should be cheap to add on top of the index; it is left out to keep the first build small.

## 8. Research findings that shaped the decisions

- Lejeune defines the diary as "a series of dated traces" and says an edited, published diary ceases to be one. This is the warrant for immutable dated entries and for keeping the public face a separate object.
- Goldberg's rule "Don't cross out. Even if you write something you didn't mean to write, leave it" and Elbow's nonediting describe the trace in words. Cameron and Goldberg both defer rereading; the app does not force rereading, it only makes return possible.
- Faraday's numbered, never-erased diary and the finding that fragments read out of sequence lose their sense argue for ordinals and for stepping through neighbors.
- Wei and Carrera & Lee: readers do not want the raw replay as the primary view. The still is primary; replay is a second reading.
- Upwelling: "Full history is a privacy liability." This is why the trace never leaves the machine in this project and why any later public face is a separate store.
- asciicast v3 and Inputlog: keep raw intervals, treat idle compression as a playback parameter.
- Pear reversed its runtime architecture between 2024 and 2026; Holepunch's own sanctioned shape is now an Electron app with a Bare worker. Hence: depend on hypercore and friends directly, keep the record format independent of Pear, pin versions.
- No journaling app records the writing process, and no Pear or hypercore diary exists. The niche is empty.
- PearPass's sync model (Autobase writers per device, blind-pairing invites, end-to-end encryption, blind-peer mirrors, no server) is the target for multi-device, but PearPass is paused as of August 2026 and Autobase has open reliability bugs, so v1 stays single-device on a plain index and reaches Autobase only at pairing time. Notes in `docs/research_notes/Diary and writing practice prior art/pearpass_autopass.md`.

## 9. Stretch: converting the the earlier app record

A one-off script, not part of the app: fetch Luke's entries from Firestore, replay each entry's ProseMirror transactions headlessly, emit lab-format splices. The prototypes for both steps are in `tools/firestore-replay/` in the the earlier app repo (`fetch.mjs` pages every collection through the public REST endpoint; `analyze.mjs` and `trace.mjs` replay transactions through a headless ProseMirror state and compute text, cuts and stats). Luke wrote under two Google accounts, `<second email>` and `lukemburns@gmail.com` (confirmed by him). Entries carry either an `email` or only a Firebase `author` uid depending on which route saved them, so the converter selects on the union: those two emails plus the uids `<uid>` (the 2024 diary, certainly Luke) and `<uid>…` (the 2025 and February 2026 entries, by content and because only those two accounts were his). Before importing, the converter prints the date and first words of every selected entry for an eyeball pass, since the uid mapping for the second account was inferred rather than looked up. Everything else in the record belongs to friends and stays out. The converter should emit lab-format splices with `t` from the transaction timestamps and selection from the transaction's selection, write one NDJSON file per entry with `device: "the earlier app"` and `started` from the first transaction, and let the app's startup reconciliation index them. Two entries in the record are byte-identical double-saves and should be deduplicated by content hash. Pasted entries (two or three transactions carrying thousands of characters) convert faithfully as single large splices.

## 10. Left to the builder

- Electron Forge template, packaging, and whether to sign (an unsigned local build is fine for Luke).
- Exact IPC message shapes and error handling.
- How the still renderer wraps long dead spans and whether ligatures are disabled (the earlier app disabled them in the editor).
- Drawer row layout, year grouping, keyboard focus order.
- Flush intervals, crash recovery of a partially written NDJSON line, keyframe cache format.
- The config file schema.
- Choice of test runner for UI smoke tests, if any.
