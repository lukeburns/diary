# Sync and mobile — design

Date: 2026-11-08. Written by Claude; decisions are Luke's where attributed, otherwise mine and marked **(my call)**. Extends `2026-11-08-diary-lab-design.md`; the PearPass analysis in `docs/research_notes/.../pearpass_autopass.md` (in the earlier app's repository) informs it.

## 1. Intent

The phone is "just another way to do the same" (Luke): the same diary, written and read on either device, one practice. Self-to-self sync first, designed so that the same primitives later carry a chosen witness or a live public page, which are performances and get their own cores.

## 2. Goals

1. Two devices hold the same diary. An entry written on one appears on the other, finished or still open.
2. Pairing is a one-time act by invite; afterwards sync is silent and needs no server of ours.
3. Nothing of the diary ever travels except to paired devices, and only encrypted.
4. The phone runs the same core code (storage, journal, sync) and the same renderer code as the desktop.
5. The desktop keeps working alone, unchanged, when no device is paired.

## 3. Non-goals

- Sharing with other people, witness, public face, performances. Later; the cores and keys here are shaped for it.
- Resolving conflicts. There are none: every entry has one writer and is immutable.
- An always-on mirror of ours in v1. Direct sync when both devices are awake; a blind peer on Luke's spoon node is the next step and the design leaves room for it.
- Native mobile UI. The renderer runs in a WebView.

## 4. Anti-goals

- Autobase. Entries never need ordering across writers; a shared linearized view would add the one component PearPass users complain about most. Replication by union instead **(my call, Luke agreed in conversation)**.
- Any central account or relay we run. The DHT and, later, a blind peer.
- Sync state the writer has to think about. No "syncing…" chrome beyond what the quiet date line can carry.

## 5. Shape

**Per device:** the index Hyperbee and the journal Hypercore from the storage design, both encrypted with the diary key. New: `peer/<deviceId>` records in each index, holding a paired device's index key and journal key.

**One key.** The first device's store key becomes the diary key. Pairing carries it to the new device inside the pairing confirmation; the new device's cores are created under it. Per-device keychain wrapping stays as it is.

**Replication by union.** Each device opens its own cores and every known peer's cores in its Corestore and replicates them all over any connection. The entry list is the union of all index records across devices, newest first. A remote open entry is followed live from the remote journal with the same `follow()`.

**Discovery.** One Hyperswarm topic per diary, derived from the diary key (`hash("diary" ‖ key)`), joined as both client and server. Peers found there are given the Corestore replication stream. Later, a blind peer joins the same topic and mirrors blocks it cannot read.

**Pairing.** blind-pairing over the swarm: the inviting device creates a single-use invite (z32 text and QR); the candidate device presents it with its own device record; the inviter confirms with `{ diaryKey, indexKey, journalKey, deviceId }` and records the candidate's `peer/` record; the candidate records the inviter's. Both then join the topic. The desktop shows the invite in the drawer's foot; the phone pastes or scans it **(my call)**.

**Canonical store per device (my call).** Desktop: files canonical, journal mirrors (unchanged). Phone: journal canonical; no files. The core exposes the same operations either way; `files.js` is a desktop-only mirror behind the interface.

**Core as a worklet.** `src/core/` holds storage, journal, sync and pairing, written against the Node-and-Bare common surface (hypercore stack, `fs` via the compat layer, no Electron). Desktop keeps running it in the Electron main process for now; the phone runs it under react-native-bare-kit with an RPC over the kit's IPC. Moving the desktop to a Bare sidecar is possible later and not required.

**Phone app.** Expo with react-native-bare-kit for the core and react-native-webview for the renderer. The renderer's `window.diary` bridge is implemented over the WebView message channel with the same method names as the preload. The lab surface, still, replay and scrubber are the same files.

## 6. Constraints

- hyperswarm 4.17, blind-pairing 2.3, hyperdht 6.36 for a local test network; react-native-bare-kit 0.17; Expo current.
- Tests for sync and pairing run in-process on a local DHT testnet, never the public network.
- The desktop's existing tests stay green throughout.
- iPhone 17 simulator first; Luke's own phone requires his Apple ID signing step in Xcode, which only he can do.

## 7. Stages

1. **Sync core** (`src/core/sync.js`, `src/core/pairing.js`): two desktop data directories pair and replicate on this Mac. Union list, remote follow, reconnect.
2. **Desktop wiring**: invite in the drawer foot; the drawer lists remote entries with the device label; a remote open entry opens live.
3. **Worklet**: `src/core/` runs under Bare; a tiny RPC; verified by running the core under `bare` on the Mac.
4. **Phone**: Expo app, bare-kit worklet, WebView renderer, pairing by paste. Simulator first.

## 8. Left to the builder

Topic derivation details, reconnect backoff, invite expiry, RPC framing, Expo project layout, how the drawer labels devices.
