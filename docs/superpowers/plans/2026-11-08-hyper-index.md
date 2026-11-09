# Hypercore index and blobs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the Holepunch layer under the diary as spec §7.2 describes: a Corestore holding an index Hyperbee and this device's Hyperblobs core, encrypted at rest, derived from the files and rebuildable from them, so the drawer lists from the index and a second device can be paired later without migrating.

**Architecture:** `src/main/hyper.js` is a pure-Node module over corestore/hyperbee/hyperblobs, tested on temp directories. Files stay canonical during a sitting (`files.js` unchanged). After every finish, and at startup, `reconcile()` brings the index up to date and appends each newly sealed entry's NDJSON into this device's blobs core. `diary:list` is served from the index. The Electron main process owns the key (generated once, wrapped with `safeStorage`, stored beside the store).

**Tech Stack:** corestore 7.16.1, hyperbee 2.27.3, hyperblobs 2.13.0, hypercore 11.40.3 (installed, pinned by lockfile). Electron `safeStorage`. node:test.

**Spec:** `docs/superpowers/specs/2026-11-08-diary-lab-design.md` §7.2.

## Global Constraints

- Files remain canonical for entry content; nothing in the renderer changes.
- The index is derived: deleting `<userData>/store` and relaunching must rebuild it from the files with no loss.
- Record shapes as the spec gives: `entry/<id>` → `{ id, device, started, tz, status, stats, presence, blob: { device, id } | null, file: { size, mtime } }`; `device/<id>` → `{ id, label, blobsKey }`.
- Both cores encrypted with the same 32-byte key. In tests the key is passed in; in Electron it comes from `safeStorage`.
- Always close the Corestore before the process exits (lock trap).
- No network code. Hyperswarm is not installed.

## Review Focus

- Relaunch after deleting the store directory: index rebuilt, every finished entry gets a blob, list identical. Test in Task 1 (`reconcile` on a fresh store equals the file list).
- An entry finished while the previous reconcile is still running: no duplicate blob, record updated once. Task 1 serializes `reconcile` calls.
- A file edited by hand after it was indexed (size/mtime changed): re-read and re-indexed, blob re-appended, old blob left (append-only) but record points at the new one. Task 1.
- Wrong key on open: the store must fail closed, not return garbage. Task 1.
- Quit during reconcile: store closed cleanly; next launch resumes. Task 2 `before-quit` ordering.

---

### Task 1: `hyper.js` with reconcile, list and blobs

**Files:**
- Create: `src/main/hyper.js`
- Test: `test/main/hyper.test.js`

**Interfaces:**
- Consumes: `createStore(root)` from `files.js` (`listEntries`, `readEntry`, and each row's `path`); `fs.stat` for size/mtime.
- Produces: `createHyper(storeDir, { key: Buffer(32), device: { id, label } }) -> hyper` with `ready()`, `reconcile(fileStore) -> { indexed, blobbed, unchanged }`, `list() -> rows` (same shape as `files.listEntries()` rows plus `blob`), `readBlob(id) -> Buffer|null`, `close()`. Keys: `store.get({ name: 'index', encryption: { key } })`, `store.get({ name: 'blobs-' + device.id, encryption: { key } })`.

- [ ] **Step 1: Write failing tests.** Given a file store with two finished entries and one open: `reconcile` returns `{ indexed: 3, blobbed: 2 }`; `list()` is newest first with statuses and `blob` null for the open one; `readBlob(finishedId)` equals the file's bytes; a second `reconcile` returns `{ indexed: 0, blobbed: 0, unchanged: 3 }`; finishing the open entry then reconciling blobs it; appending a line to a finished file by hand (changing size) re-indexes and re-blobs; opening the same `storeDir` with a different key rejects (`ready()` or first read throws); `device/<id>` record exists with `blobsKey` (hex).
- [ ] **Step 2: Run, expect FAIL** "Cannot find module".
- [ ] **Step 3: Implement** `src/main/hyper.js`: serialized `reconcile` (promise chain); per-row compare `file.size`/`file.mtimeMs` with the record; blob put only for finished rows whose file changed or whose record has no blob.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(main): hypercore index and per-device blobs, derived from files`.

### Task 2: Key, wiring, and list from the index

**Files:**
- Create: `src/main/key.js` (`loadOrCreateKey(userData, safeStorage) -> Buffer`), file `<userData>/store.key` holding the `safeStorage.encryptString(hex)` bytes.
- Modify: `src/main/index.js` (open hyper after the file store; `diary:list` from `hyper.list()` once ready, falling back to files; reconcile after `sealUnsealed`, after every `diary:finish`, and after `createEntry`; close hyper in the quit path after finishing).
- Test: `test/main/key.test.js` with a fake `safeStorage` (`isEncryptionAvailable`, `encryptString`, `decryptString`).

- [ ] **Step 1: Write failing test:** first call creates the file and returns 32 bytes; second call returns the same bytes; a fake that reports encryption unavailable makes it throw.
- [ ] **Step 2: Implement `key.js`, run, PASS.**
- [ ] **Step 3: Wire `index.js`.** The quit path becomes: finish open entry → `hyper.close()` → quit. The close hook becomes: finish → destroy window (hyper stays open until quit).
- [ ] **Step 4: Verify** with the screenshot hooks (drawer lists from the index: same two fixture rows) and with the type-and-close hook (file sealed, then relaunch with `DIARY_SCREENSHOT` shows the new entry in the drawer, i.e. reconciled). Then delete `<userData>/store` and relaunch: drawer identical.
- [ ] **Step 5: Commit** `feat(main): encrypted store key, list from the index, reconcile on finish and at launch`.

### Task 3: README and ledger

- [ ] README: where the store lives, that it is derived (safe to delete), and that the files remain the diary.
- [ ] Commit `docs: storage layer`.
