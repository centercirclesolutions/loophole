# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## Loophole Kit versions

The `.ablx` carries the version in `packages/extension/manifest.json`. The scheme is
`0.<wave>.<build>`: wave 1 is 0.1.x, wave 2 is 0.2.x, wave 3 is 0.3.x, and the last number counts
builds inside a wave. The same number is the MCP `serverInfo.version` and the `.ablx` file name.
These entries were written afterwards from the commit history; builds before 0.3.1 were all
labelled 0.1.0 in the manifest.

### 0.3.16 (2026-12-23)

- `live_make_variations`: 1 to 8 variations of a MIDI clip in empty Session slots. It removes,
  repeats, moves or re-accents a share of the notes, and steps melodies in the Set's scale. The seed
  is returned, so a result can be repeated. The source clip is not changed.
- `live_double_part`: double MIDI clips on a new track, one or more octaves away, with the same
  instrument and effects. The source track is not changed.
- `useSelection: true` on both, and on `live_humanize` and `live_lock_to_scale`: act on what the user
  last sent with "Send to Loophole". 61 tools.

### 0.3.15 (2026-12-23)

- Audio tools no longer fail on files outside Ableton's extension folders. Live 12.4.25 refuses to
  copy such a file into the project, and gives no reason. When `importIntoProject` is left out, the
  tools now use the file where it is and say why in `notImported`. Live's Collect All and Save brings
  the audio into the project.
- `importIntoProject: true` and `live_import_audio` still fail when Live refuses the copy, with an
  error that gives the reason and names a folder to copy the file into first. Before, the error was
  "Unexpected internal failure".

### 0.3.14 (2026-12-23)

- `live_get_set_report`: the whole Set in one read. Song facts, every track with its group, fader,
  clip counts and devices, and findings: devices showing almost no parameters (usually a plug-in that
  needs Configure), Simplers without a sample, MIDI clips without notes, and what
  `live_clean_up_set` would list. It reads only. Levels are fader settings, and the SDK gives no CPU
  load. 59 tools.

### 0.3.13 (2026-12-23)

- Session to Song, as a tool and as the menu command, failed on every clip without a name, which is
  what a new clip in Live has. It now leaves the new clip unnamed too.
- Session to Song failed when a cue point was already at a section start, after it had cleared the
  Arrangement range. Live allows one cue point per position, so it now renames that one. The tool
  asks for `replaceExisting` before it renames a cue point.

### 0.3.12 (2026-12-22)

- Note writes no longer get lost when one clip is written twice in quick succession. Live 13.0b32
  drops the second write when it comes within about 25 ms of the first, and a read straight after
  it still shows the new notes, so the 0.3.10 read-back missed it. Loophole now waits 60 ms after
  every notes write before the next write and before the read-back.
- `live_session_to_song`, `live_clean_up_set` and `live_gain_stage`: the last three menu commands
  as tools. The first and third take `dryRun`; the second only lists issues until it is told which
  to fix. `live_session_to_song` refuses to replace existing Arrangement clips unless
  `replaceExisting` is true. 58 tools.
- Clean Up Set no longer calls a group track, or a track whose only clips are on take lanes, empty.
  Choosing that fix would have deleted the group with the tracks in it.
- Gain Stage deletes the temp files it renders.
- `live_list_scenes` says that a scene whose tempo or time signature was switched off still shows
  its last values. The SDK gives no way to tell.

### 0.3.11 (2026-12-18)

- Built with Extensions SDK 1.0.0-beta.2 instead of beta.1. No Loophole behaviour changes. With
  beta.2, scene time signatures come through as numbers where beta.1 gave BigInt; the scene
  converter already accepted both, and the code comments now say which SDK did what.

### 0.3.10 (2026-11-29)

- Note writes are read back. Live 12.4.25b2 sometimes keeps a clip's old notes when they are
  replaced, with no error and nothing in the log (seen at rates from about 1 write in 6 to none
  in 90, cause unknown; writing the same notes again landed every time). `live_set_notes`,
  `set_notes` in `live_batch`, `live_humanize`, `live_lock_to_scale` and the Humanize, Lock to
  Scale and Session to Song commands now read every written clip back and write a clip that kept
  its old notes again, by itself, up to twice. Each rewrite is one more undo step; the result
  lists the clips in `noteRewrites` with `extraUndoSteps`, and the clip commands log a line to
  `ExtensionHost.txt`. A clip that still keeps its old notes fails the call with `SDK_REJECTED`
  and names the clip.
- The label example in `live_set_param` and `live_build_drum_setup` is "High-pass", Live 12.4.25's
  Auto Filter label.

### 0.3.9 (2026-11-29)

- `live_humanize` and `live_lock_to_scale`: the Humanize and Lock to Scale clip commands as
  tools, on one or more MIDI clips, through the same core handlers. Humanize is seeded and returns
  the seed, so a result can be repeated. Lock to Scale has a `dryRun` count and writes nothing when
  every note is already in the Set's scale. Both read every clip first, so a stale or audio clip
  changes nothing.
- `live_build_drum_setup`: a whole Drum Rack setup in one call. It makes the track (or uses an
  empty MIDI track), builds the kit, inserts audio effects after each pad's Simpler and after the
  rack, then writes every parameter value and pad level (`volumeDb`, pan) in one batch. A value
  that does not match the device Live made is reported in `notWritten` with the reason, and the
  rest are written. Backlog item 8.
- The `humanize_clip` prompt and the humanize recipes point at `live_humanize` first. 55 tools.

### 0.3.8 (2026-11-28)

- `live_get_chain_mixer` gives chain volume in dB (`volumeDb`), and `live_set_chain_mixer` takes
  `volumeDb` instead of `volume`. Measured in Live 12.4.25b2 with a -6 dBFS 1 kHz sine through one
  Drum Rack pad: chain volume follows the track fader curve at 7 points from internal 0.2 to 1.0,
  every one within 0.02 dB. Below 0.2 (about -34 dB) the track curve is assumed.
- `live_insert_device` returns each parameter's `value`, `min` and `max`, so a write can follow
  the insert without another read.
- `live_get_device_params` pages its parameters (`offset`, `limit`, `nextOffset`,
  `parameterCount`). Before, Operator's 195 parameters were over the result size cap and the read
  returned 163 of them, with nothing in the summary to say so (seen in Live 12.4.25b2).

### 0.3.7 (2026-11-27)

- Measured with 0.3.6 in Live 12.4.25b2: a chain insert is one undo step; a rack chain holds one
  instrument (an Operator next to a pad's Simpler is refused); and Live refuses an audio effect
  placed in front of the instrument, on a track and in a chain. Live only says "Failed to insert
  device", so `live_insert_device` now adds these reasons as the hint, and its description states
  them. The fake bridge refuses a second instrument in a chain the same way.

### 0.3.6 (2026-11-27)

- `live_insert_device` takes a `chainId` as well as a `trackId`, so a built-in device can go
  inside one rack chain: an effect on one Drum Rack pad, or into a chain of an Instrument or Audio
  Effect Rack. An instrument only goes into a chain whose rack sits on a regular MIDI track, and an
  index past the end of the chain is refused before anything is written. Whether Live accepts a
  second instrument in one chain is not verified.

### 0.3.5 (2026-11-27)

- "Send to Loophole" no longer appears on a sample's waveform. 0.3.4's log line showed that Live
  12.4.25b2 passes a handle with id 0 for that menu scope, so a click there cannot say which
  sample it was. The id fallback from 0.3.4 is removed. Send the Simpler instead (its title bar);
  `live_get_last_selection` and the extension README say so.

### 0.3.4 (2026-11-27)

- Fix attempt: "Send to Loophole" on a Simpler's sample waveform failed every time in Live
  12.4.25b2, because the SDK refused the handle that scope passes ("Invalid object
  reference"); the Simpler scope on the same device worked. Loophole now falls back to
  matching the raw handle id with each Simpler's sample, then with each Simpler, and logs
  what Live passed and how it was matched.

### 0.3.3 (2026-11-27)

- Security: `@modelcontextprotocol/sdk` 1.30.0 to 1.32.2 and `zod` 4.5.4 to 4.6.7, which bring in
  `express` 5.3.0, `body-parser` 2.4.0, `proxy-addr` 2.0.8 and `fast-uri` 3.1.9. `pnpm audit`
  no longer reports high or critical findings. The docs site's packages are updated for the
  same reason, including `sharp` 0.35.5.
- CI: the packed artifact smoke test expected 12 tools; it now expects 52. The SDK import check
  now allows `send-selection.command.ts`, which wave 3 added.

### 0.3.2 (2026-11-27)

- Docs: the core README said the Bridge has 43 tools; it has 52 since wave 3.

### 0.3.1 (2026-11-27)

- Fix: `live_delete_clip` on a take lane clip reported success and left the clip (proven in Live
  12.4.25). It now refuses with UNSUPPORTED, and every clip delete checks the clip is really gone.
  `live_list_clips` gains a `takeLanes` summary because lane clips are not in the Arrangement list.

### 0.3.0 (2026-11-27)

- Wave 3: `live_list_tracks`, `live_get_environment`, five take lane tools, start marker and warp
  markers in `live_get_clip`, Send to Loophole on a Drum Rack, a Simpler or a sample, and Live's
  progress dialog around the render, loudness and drum kit tools. 52 tools.

### 0.2.4 (2026-11-27)

- Wave 2c3: the Send to Loophole menu action and `live_get_last_selection`. 45 tools.

### 0.2.3 (2026-11-27)

- Wave 2c2: `live_analyze_track_loudness`, a pre-FX loudness read tool.

### 0.2.2 (2026-11-26)

- Wave 2c1: dB-labelled track volume from the fader curve measured in Live 12.4.25, refusals for a
  second instrument on a MIDI track, and audio paths passed to Live when the host refuses `stat`.

### 0.2.1 (2026-11-25)

- Wave 2b: rack chains and their mixers, audio import, Session and Arrangement audio clips, warp
  settings, `live_load_sample` and `live_build_drum_kit`.

### 0.2.0 (2026-11-25)

- Wave 2a: the mixer (return and main tracks included), structure tools for tracks, scenes, cue
  points and devices, Arrangement clip tools, `live_get_clip` and `live_set_clip_props`.

### 0.1.0 (2026-11-24)

- Wave 1: device identity on parameters, `live_list_devices`, labelled `live_set_param` writes and
  `live_batch`, on top of upstream `4b5d000`.

### Added

- Initial repository skeleton: pnpm monorepo, strict TypeScript base, ESLint plus Prettier, Vitest.
- The `LiveBridge` port and its in-memory `FakeLiveBridge`, exported from `@othmanadi/ableton-mcp` so the server is testable without Ableton Live.
- Serializable DTOs, stable path-id scheme, typed error model, and pure note transforms (`clampPitch`, `transposeNotes`, `humanizeTiming`).
- Contract tests pinning the SDK semantics the fake reproduces (pitch clamp, stale-id throw, one transaction equals one undo).
- CI workflow running typecheck, lint, format check, tests with coverage, and build on Node 22 and 24.

### Fixed

- The extension bundle no longer takes the Ableton Extension Host down while it loads. The host evaluates extensions in a `vm` context without Node's web globals (`Headers`, `URL`, `Event`, `global` and others), and the bundled HTTP layer read `Headers.prototype` at load time, so the host exited with code 1 and every installed extension vanished from Live. `sandbox-shim.ts` now fills the missing globals before anything else in the bundle runs. Verified in Live 12.4.15b2 with the bridge answering an authenticated `initialize`.

### Thanks

- Contributors are credited here and in `CONTRIBUTORS.md`, not in commit trailers.
