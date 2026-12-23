# Loophole extension verification checklist

This checklist separates evidence that can be produced without Ableton from evidence that
requires the licensed SDK, a packaged `.ablx`, or a running Live instance. Do not mark a gate
complete because an earlier gate passed. Record the exact commit, commands, machine, Live
build, and artifacts for every completed run.

## Recorded gate status

| Gate            | Current status        | Required evidence                                                                                                                         |
| --------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `CI_SAFE`       | [x] `PASS_AT_86EAE1C` | Frozen install, typecheck, lint, format check, build, tests, and packed MCP consumer proof on the commit being evaluated.                 |
| `SDK_TYPECHECK` | [x] `PASS_AT_86EAE1C` | Genuine licensee-local SDK declarations, exact SDK version and hashes, and a clean `tsconfig.live.json` typecheck transcript.             |
| `PACKAGE_ABLX`  | [ ] `NOT_RUN`         | Successful `package:live` transcript, `.ablx` filename, size, SHA-256, manifest contents, SDK/CLI versions, and clean source-tree status. |
| `LIVE_RUNTIME`  | [ ] `NOT_RUN_NO_LIVE` | Package load, menus, bridge discovery, authenticated client read/write, undo history, and complete logs from the exact Live run.          |

The two passes above are bounded to source commit
`86eae1c5f9f3047c416f71b15292a00aee3fa0fa` and the receipts below. The current
environment has neither a resolvable Extensions CLI nor an Ableton Live installation.
`PACKAGE_ABLX` and `LIVE_RUNTIME` have not been run.

## Recorded receipts for `86eae1c`

### `CI_SAFE`

- Clean no-hardlink verification passed the frozen script-free install, recursive typecheck,
  lint, formatting, 632 coverage tests (core 302, MCP 205, extension 125), recursive build,
  packed MCP consumer smoke with 12 tools, and production dependency audits.
  (That receipt is for `86eae1c`, which had 12 tools. The MCP server on the device-identity
  branch has 43; re-run the consumer smoke against the commit being evaluated.)
- GitHub CI run `33304814551`, security run `33304814550`, and docs tools drift run
  `33304814555` all completed successfully on the same exact commit.
- This proves the SDK-free contracts and distribution checks only. It does not prove the
  licensed adapter bundle or Live behavior.

### `SDK_TYPECHECK`

- Command: `pnpm exec tsc -p packages/extension/tsconfig.live.json --noEmit`
- Result: exit code `0`, with a clean source tree before and after.
- Toolchain: TypeScript `5.9.3`, pnpm `10.13.1`, Node `24.12.0`.
- Licensee-owned SDK metadata: `@ableton-extensions/sdk@1.0.0-beta.0`.
- SDK archive SHA-256:
  `A10EC4D85D1B3AF32DE924FF77454B05BF3CFD5A0BFCD3B8A6C2BD74069D7A6C`.
- Exact mapped declaration SHA-256:
  `3653B5E139C4D2FFD2BCA3A1DD5127E3300A8C4C4FBF0CDF890C0DBA5AAC0D44`.

The SDK archive came from the licensee's local Ableton beta bundle; the hash identifies the
exact input but is not a vendor-signature claim. No SDK declaration or documentation content is
reproduced here. Node `24.12.0` is below this package's `>=24.14.1` packaging/runtime floor, so
this receipt proves declaration compatibility only. Re-run under a compliant Node version before
packaging or Live testing.

## Gate 1: `CI_SAFE`

Run from the repository root on the commit under evaluation:

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test:coverage
pnpm build
pnpm --filter @othmanadi/ableton-mcp test:artifact
```

Record the commit SHA, Node and pnpm versions, exit codes, and test totals. This gate proves
the SDK-free contracts only. It does not prove the adapter, package, or Live runtime.

## Gate 2: `SDK_TYPECHECK`

On a licensed machine, install the SDK and CLI from that user's Ableton Beta Program
downloads, create the gitignored `packages/extension/tsconfig.live.json`, and run:

```bash
pnpm exec tsc -p packages/extension/tsconfig.live.json --noEmit
```

Record the exact SDK archive version and hash, CLI version, Node version, command output, and
commit SHA. Do not copy SDK source or declarations into an issue, log bundle, or commit.

## Gate 3: `PACKAGE_ABLX`

Run:

```bash
pnpm --filter @othmanadi/loophole-extension run package:live
```

Record all of the following:

- command transcript and exit code;
- produced filename, byte size, and SHA-256;
- packaged manifest fields and entry-point path;
- SDK and Extensions CLI versions;
- `git status --short`, proving no SDK archive, declaration, token, or generated package was staged.

Do not publish the artifact as part of this gate. Package creation and release publication are
different actions.

## Gate 4: `LIVE_RUNTIME`

### Package load and issue #1 diagnostics

Issue [#1](https://github.com/OthmanAdi/loophole/issues/1) reported that the `.ablx` did not
load on Live 12.4.5b4 for macOS and that no `bridge.json` appeared. Retest the package on the
current available beta. If the reporter build is still available, run it as a separate case.
Never treat a current-beta pass as proof that the reported b4 case did not occur.

For each attempt, record:

1. OS version and architecture, exact Live edition/build/channel, default or custom template,
   Set used, `.ablx` SHA-256, manifest version, and install path.
2. Whether the extension appears in Settings, whether activation is attempted, whether all
   five menu actions appear, and whether `bridge.json` is created.
3. The complete logs copied immediately after that exact attempt:
   - Windows Extension Host log:
     `%APPDATA%\Ableton\Live x.x.x\Preferences\ExtensionHost.txt`
   - macOS Extension Host log:
     `/Users/[username]/Library/Preferences/Ableton/Live x.x.x/ExtensionHost.txt`
   - Windows Live log:
     `%APPDATA%\Ableton\Live x.x.x\Preferences\Log.txt`
   - macOS Live log:
     `/Users/[username]/Library/Preferences/Ableton/Live x.x.x/Log.txt`
4. SHA-256 hashes for both copied logs. Preserve timestamps, Extension Host console output,
   activation lines, and complete uncaught exception stacks. Redact only secrets such as the
   bearer token. Do not submit a filtered excerpt or screenshot as the sole evidence.
5. A second run with a new empty Set based on Live's default template. This distinguishes
   package activation from a Set or template-specific failure.

### Bridge and client contract

- Confirm the listener is bound only to `127.0.0.1`.
- Confirm an unauthenticated request is rejected.
- Read `bridge.json`, merge the emitted client block into one MCP client, and restart or reload
  that client as required.
- Call `live_get_song_overview` and confirm the real Set data is returned.
- Confirm returned object references are opaque, type-tagged session references. Pass one
  returned value through unchanged. After a structural edit, re-list and use the new value.
- Confirm a stale or wrong-kind reference fails safely and does not target a different object.

### Kit actions and undo receipts

Use a disposable Set and save a separate copy before destructive cases.

- Send to Loophole: for each scope (audio and MIDI Arrangement selection, a multi-slot Session
  selection, a single slot, clip, track and scene), confirm the entry appears in the right-click
  menu and that `live_get_last_selection` returns it with `sequence` +1, correct names, and the
  beat range or slots you selected. Confirm the Undo menu is unchanged after the click, a take
  lane selection reports its parent track, then delete a sent track and confirm `stale: true`.
  Record what a time selection spanning several tracks actually passes in `selected_lanes`.
- Track list: with a group track holding two tracks, a return track and an armed track, call
  `live_list_tracks` and confirm `groupTrackId` and `groupTrackName` on the members, `isGroup` on
  the group, mute, solo, `mutedViaSolo` (solo one track) and `arm`, and the fader `volumeDb`.
  Record what a group track reports as `kind`, and whether reading `mute`, `solo` or
  `mutedViaSolo` on the main track and `arm` on a return track throws (the adapter reads those
  only where Live has the control; the main track is expected to report null for all three).
- Take lanes: on a MIDI track and an audio track, show take lanes in Live and call
  `live_create_take_lane` (with and without a name), `live_list_take_lanes`,
  `live_rename_take_lane`, `live_create_take_lane_midi_clip` and
  `live_create_take_lane_audio_clip`. Record what Live names an unnamed lane, whether the Undo
  menu shows one entry for an unnamed lane and two for a named one, whether the clip appears on
  the lane, (proven: `live_list_clips` does not list it). Then fill the MIDI lane clip with
  `live_set_notes`, confirm `live_delete_clip` on a lane clip returns UNSUPPORTED and the clip stays, and
  try a clip that overlaps another on the lane.
- Clip read and environment: call `live_get_clip` on a warped audio clip and an unwarped one and
  record the `warpMarkers` (do `sampleTime` and `beatTime` arrive as numbers) and `startMarker`
  for a clip trimmed at the start. Call `live_get_environment` and confirm `tempDirectory`,
  `storageDirectory` and `language` and that no user id appears.
- Progress dialog: call `live_render_track` and `live_analyze_track_loudness` on an audio track
  with a clip, and `live_build_drum_kit` with 8 or more pads, from the MCP client while Live is
  in the foreground and then while it is in the background. Confirm Live shows its progress
  dialog with the text the tool set, the dialog closes by itself, and the tool call returns.
  Record whether the dialog blocks Live's UI, whether two calls fired together queue behind each
  other, what Cancel does during a render (the render is expected to finish) and during a
  drum kit (the build is expected to stop between pads with `SDK_REJECTED` naming the rack), and
  whether the Undo menu has any extra entry.
- Send to Loophole on devices: right-click a Drum Rack, a Simpler on a MIDI track, a Simpler
  inside a Drum Rack pad and a Simpler on a return track, and confirm each shows the entry.
  `live_get_last_selection` should return `kind` `device` (with the right `type`, track and, for
  a pad, `chainId`). A sample's waveform must not show the entry: the "Sample" scope is not
  registered because Live 12.4.25b2 passes a handle with id 0 for it (proven 2026-11-27 with
  0.3.4's log line). Record whether the entry also appears for a Simpler nested in an Instrument
  Rack. Swap the sample with
  `live_load_sample` and confirm a second read reports the new path.
- Scale Lock: confirm selected MIDI notes change as previewed, then record the actual undo entry.
- Humanize: confirm timing, velocity, and probability stay within the shown limits, then record
  the actual undo entry.
- Humanize and Lock to Scale as tools: call `live_humanize` and `live_lock_to_scale` on two MIDI
  clips at once and record how many undo steps one call takes (one is expected: every clip is
  written in one transaction). Run `live_humanize` twice from the same notes with the returned
  seed and confirm both results are equal. Call `live_lock_to_scale` with `dryRun` and confirm
  nothing changes, then with Scale Mode off and record which scale it used.
- Session to Song, Clean Up Set and Gain Stage as tools: run each with `dryRun` (Clean Up Set
  without `fixes`) and confirm the undo history does not change. Build two sections and compare
  clip starts, notes and cue points; repeat and confirm it is refused without `replaceExisting`.
  Confirm a group track is not listed as empty. Record the undo steps of each write.
- Drum setup: call `live_build_drum_setup` with three pads, two effects on one pad, a value given
  by label, a pad `volumeDb` and an effect in `trackDevices`. Confirm the devices sit after each
  Simpler and after the rack, Live shows the pad at that dB, a misspelt parameter name comes
  back in `notWritten` with the rest written, and the progress dialog closes by itself. Record
  the undo steps for the whole build and for the values alone (one is expected for the values).
- Dropped note writes: write random notes to one clip with `live_set_notes` many times (100 or
  more), reading the clip with `live_get_notes` after each call. Every read must show the notes
  just written. Count the calls whose result has `noteRewrites`, and for one of them confirm the
  undo history holds one extra step. Check `ExtensionHost.txt` after a Humanize or Lock to Scale
  from the clip menu for a "Live kept the old notes" line when a rewrite happened.
- Gain Stage Doctor: use audio plus silent tracks. Confirm analysis is read-only, the review shows
  measurements and marks silence, cancel writes nothing, and explicit Apply skips silent rows.
  Submit a stale, out-of-range, or non-finite reviewed plan through a controlled harness and
  confirm it fails before any mixer write. Compare applied values with Live's displayed values.
- Set Janitor: verify deselected fixes do not run. Confirm the bundled command reports no color
  issue because it supplies no complete verified palette. In a controlled core caller, verify
  palette detection/recoloring occurs only when the same verified palette is supplied. Confirm
  selected value changes share one undo entry and each opted-in structural deletion adds one.
- Session-to-Song success: verify three receipt cases separately. A no-op reports 0 intended undo
  entries; a cue-only build reports 2; a build that clears, creates physical clips, and populates
  them reports 3. Confirm the physical repetition and cue counts, then compare the reported count
  with Live's actual undo history.
- Session-to-Song recovery: with controlled failures, verify create failure after clear reports
  `undoStepsToRestore: 1`, and population failure after clear plus create reports
  `undoStepsToRestore: 2`. Apply exactly that many Undo commands, confirm the pre-run Set is
  restored, then re-list and run a fresh preflight before retry.

For every case, record expected result, actual result, timestamp, relevant log range, and whether
the Set returned to its saved state. A checkbox without this evidence is not a pass.
