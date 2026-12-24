/**
 * Unit coverage for every tool's Zod input rejection path.
 *
 * The first line of the error model: a malformed argument
 * must be rejected by the tool's Zod schema BEFORE the handler ever runs, so a bad
 * call is a clean validation failure, not a stack trace. Over the MCP wire the SDK
 * parses `args` against this same schema and turns a failure into a clean
 * `isError: true` "Input validation error" result (asserted in the integration
 * tests); here we assert the schema layer directly, which is where the rejection is
 * decided.
 *
 * The cases are driven off `collectTools()`, so EVERY one of the registered tools is
 * covered by construction: each entry below is matched to a real tool by name, the
 * test fails if a tool is missing a case, and each tool's `inputSchema` must accept
 * its `valid` sample and reject every `invalid` sample. A Zod rejection has no
 * BridgeError `code` (that is the bridge layer's surface, tested separately); the
 * claim here is purely `safeParse(...).success === false`.
 */

import { describe, expect, it } from 'vitest';

import { collectTools } from '../tools/index.js';
import type { ToolModule } from '../tools/registry.js';

/** A valid argument sample plus the malformed samples the schema must reject. */
interface ToolInputCase {
  readonly valid: unknown;
  readonly invalid: readonly {
    readonly label: string;
    readonly args: unknown;
    readonly expectedPath?: readonly (string | number)[];
  }[];
}

const TRACK_REFERENCE = 'lhref_trk_0123456789abcdef';
const CLIP_REFERENCE = 'lhref_clip_0123456789abcdef';
const CLIP_SLOT_REFERENCE = 'lhref_slot_0123456789abcdef';
const TAKE_LANE_REFERENCE = 'lhref_lane_0123456789abcdef';
const CHAIN_REFERENCE = 'lhref_chn_0123456789abcdef';
const DEVICE_REFERENCE = 'lhref_dev_0123456789abcdef';
const PARAMETER_REFERENCE = 'lhref_param_0123456789abcdef';
const SCENE_REFERENCE = 'lhref_scn_0123456789abcdef';
const CUE_REFERENCE = 'lhref_cue_0123456789abcdef';

/**
 * One case per tool, keyed by tool name. Every tool in `collectTools()` must have
 * an entry (asserted below), and every `invalid` sample must be rejected by the
 * tool's `.strict()` Zod schema.
 */
const CASES: Readonly<Record<string, ToolInputCase>> = {
  // --- reads ---
  live_get_song_overview: {
    valid: {},
    invalid: [{ label: 'an unknown key (strict)', args: { foo: 1 } }],
  },
  live_get_set_report: {
    valid: { offset: 10 },
    invalid: [
      { label: 'a negative offset', args: { offset: -1 } },
      { label: 'a fractional offset', args: { offset: 1.5 } },
      { label: 'an unknown key (strict)', args: { limit: 5 } },
    ],
  },
  live_get_environment: {
    valid: {},
    invalid: [{ label: 'an unknown key (strict)', args: { userId: true } }],
  },
  live_list_tracks: {
    valid: { offset: 0, limit: 50 },
    invalid: [
      { label: 'a zero limit', args: { limit: 0 } },
      { label: 'a limit over 200', args: { limit: 201 } },
      { label: 'a negative offset', args: { offset: -1 } },
      { label: 'an unknown key (strict)', args: { trackId: 'x' } },
    ],
  },
  live_find_track: {
    valid: { query: 'bass' },
    invalid: [
      { label: 'an empty query string', args: { query: '' } },
      { label: 'a non-string query', args: { query: 7 } },
      { label: 'a missing query', args: {} },
      { label: 'an unknown key (strict)', args: { query: 'bass', extra: true } },
    ],
  },
  live_list_devices: {
    valid: { trackId: TRACK_REFERENCE, includeChains: true, chainOffset: 16, chainLimit: 8 },
    invalid: [
      { label: 'a zero chainLimit', args: { trackId: TRACK_REFERENCE, chainLimit: 0 } },
      { label: 'a negative chainOffset', args: { trackId: TRACK_REFERENCE, chainOffset: -1 } },
      { label: 'a missing trackId', args: {} },
      {
        label: 'a device reference in place of a track reference',
        args: { trackId: DEVICE_REFERENCE },
      },
      { label: 'an unknown key (strict)', args: { trackId: TRACK_REFERENCE, extra: true } },
    ],
  },
  live_get_device_params: {
    valid: { deviceId: DEVICE_REFERENCE },
    invalid: [
      { label: 'a missing deviceId', args: {} },
      {
        label: 'a track reference in place of a device reference',
        args: { deviceId: TRACK_REFERENCE },
      },
      { label: 'an unknown key (strict)', args: { deviceId: DEVICE_REFERENCE, extra: true } },
      { label: 'a negative offset', args: { deviceId: DEVICE_REFERENCE, offset: -1 } },
      { label: 'a zero limit', args: { deviceId: DEVICE_REFERENCE, limit: 0 } },
    ],
  },
  live_batch: {
    valid: {
      ops: [
        { op: 'set_tempo', bpm: 120 },
        { op: 'set_mixer', trackId: TRACK_REFERENCE, volume: 0.5 },
        { op: 'set_clip_props', clipId: CLIP_REFERENCE, props: { muted: true } },
        { op: 'rename_scene', sceneId: SCENE_REFERENCE, name: 'Drop' },
        { op: 'rename_cue_point', cuePointId: CUE_REFERENCE, name: 'Drop' },
        { op: 'delete_clip', clipId: CLIP_REFERENCE },
      ],
    },
    invalid: [
      { label: 'an empty ops array', args: { ops: [] } },
      { label: 'a missing ops key', args: {} },
      { label: 'a creator op', args: { ops: [{ op: 'create_track', kind: 'midi' }] } },
      { label: 'an op with an unknown key', args: { ops: [{ op: 'set_tempo', bpm: 120, x: 1 }] } },
      { label: 'an out-of-range tempo in an op', args: { ops: [{ op: 'set_tempo', bpm: 5 }] } },
      {
        label: 'a set_mixer op with a negative send index',
        args: {
          ops: [{ op: 'set_mixer', trackId: TRACK_REFERENCE, sends: [{ index: -1, value: 0.1 }] }],
        },
      },
      {
        label: 'a set_clip_props op with a color above 0xFFFFFF',
        args: {
          ops: [{ op: 'set_clip_props', clipId: CLIP_REFERENCE, props: { color: 0x1000000 } }],
        },
      },
      {
        label: 'a rename_scene op with a track reference',
        args: { ops: [{ op: 'rename_scene', sceneId: TRACK_REFERENCE, name: 'x' }] },
      },
      {
        label: 'a rename_cue_point op without a name',
        args: { ops: [{ op: 'rename_cue_point', cuePointId: CUE_REFERENCE }] },
      },
      {
        label: 'a delete_clip op with a slot reference',
        args: { ops: [{ op: 'delete_clip', clipId: CLIP_SLOT_REFERENCE }] },
      },
      {
        label: 'more than 64 ops',
        args: { ops: Array.from({ length: 65 }, () => ({ op: 'set_tempo', bpm: 120 })) },
      },
    ],
  },
  live_list_clips: {
    valid: { trackId: TRACK_REFERENCE },
    invalid: [
      { label: 'an empty trackId', args: { trackId: '' } },
      { label: 'a non-string trackId', args: { trackId: 2 } },
      { label: 'a legacy positional trackId', args: { trackId: 'track:0' } },
      { label: 'a missing trackId', args: {} },
    ],
  },
  live_get_notes: {
    valid: { clipId: CLIP_REFERENCE },
    invalid: [
      { label: 'an empty clipId', args: { clipId: '' } },
      { label: 'a missing clipId', args: {} },
      { label: 'a legacy positional clipId', args: { clipId: 'track:0/clipslot:0/clip' } },
      { label: 'an unknown key (strict)', args: { clipId: CLIP_REFERENCE, n: 1 } },
    ],
  },
  // --- writes ---
  live_set_tempo: {
    valid: { bpm: 120 },
    invalid: [
      { label: "a non-numeric bpm ('fast')", args: { bpm: 'fast' } },
      { label: 'a bpm below the 20 floor', args: { bpm: 10 } },
      { label: 'a bpm above the 999 ceiling', args: { bpm: 5000 } },
      { label: 'NaN bpm', args: { bpm: Number.NaN }, expectedPath: ['bpm'] },
      {
        label: 'positive-infinity bpm',
        args: { bpm: Number.POSITIVE_INFINITY },
        expectedPath: ['bpm'],
      },
      {
        label: 'negative-infinity bpm',
        args: { bpm: Number.NEGATIVE_INFINITY },
        expectedPath: ['bpm'],
      },
      { label: 'a missing bpm', args: {} },
      { label: 'an unknown key (strict)', args: { bpm: 120, swing: 1 } },
    ],
  },
  live_set_track_props: {
    valid: { trackId: TRACK_REFERENCE, props: { name: 'Kit', mute: true } },
    invalid: [
      {
        label: 'an empty props object (refine)',
        args: { trackId: TRACK_REFERENCE, props: {} },
        expectedPath: ['props'],
      },
      {
        label: 'an empty name string',
        args: { trackId: TRACK_REFERENCE, props: { name: '' } },
        expectedPath: ['props', 'name'],
      },
      {
        label: 'a non-boolean mute',
        args: { trackId: TRACK_REFERENCE, props: { mute: 'yes' } },
        expectedPath: ['props', 'mute'],
      },
      {
        label: 'an unknown prop key (strict)',
        args: { trackId: TRACK_REFERENCE, props: { color: 1 } },
      },
      { label: 'a missing props', args: { trackId: TRACK_REFERENCE }, expectedPath: ['props'] },
    ],
  },
  live_set_notes: {
    valid: { clipId: CLIP_REFERENCE, notes: [{ pitch: 60, startTime: 0, duration: 1 }] },
    invalid: [
      {
        label: 'a note pitch above 127',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 200, startTime: 0, duration: 1 }],
        },
        expectedPath: ['notes', 0, 'pitch'],
      },
      {
        label: 'a negative note pitch',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: -1, startTime: 0, duration: 1 }],
        },
        expectedPath: ['notes', 0, 'pitch'],
      },
      {
        label: 'a non-integer pitch',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 60.5, startTime: 0, duration: 1 }],
        },
        expectedPath: ['notes', 0, 'pitch'],
      },
      {
        label: 'a non-finite pitch',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: Number.NaN, startTime: 0, duration: 1 }],
        },
        expectedPath: ['notes', 0, 'pitch'],
      },
      {
        label: 'a negative startTime (beats)',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 60, startTime: -1, duration: 1 }],
        },
        expectedPath: ['notes', 0, 'startTime'],
      },
      {
        label: 'a non-finite startTime',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 60, startTime: Number.POSITIVE_INFINITY, duration: 1 }],
        },
        expectedPath: ['notes', 0, 'startTime'],
      },
      {
        label: 'a zero note duration',
        args: { clipId: CLIP_REFERENCE, notes: [{ pitch: 60, startTime: 0, duration: 0 }] },
        expectedPath: ['notes', 0, 'duration'],
      },
      {
        label: 'a non-finite note duration',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 60, startTime: 0, duration: Number.NEGATIVE_INFINITY }],
        },
        expectedPath: ['notes', 0, 'duration'],
      },
      {
        label: 'a non-finite note probability',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 60, startTime: 0, duration: 1, probability: Number.NaN }],
        },
        expectedPath: ['notes', 0, 'probability'],
      },
      {
        label: 'an out-of-range note probability',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 60, startTime: 0, duration: 1, probability: 1.01 }],
        },
        expectedPath: ['notes', 0, 'probability'],
      },
      {
        label: 'a non-finite note velocity',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: Number.POSITIVE_INFINITY }],
        },
        expectedPath: ['notes', 0, 'velocity'],
      },
      {
        label: 'a non-finite velocity deviation',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [
            { pitch: 60, startTime: 0, duration: 1, velocityDeviation: Number.NEGATIVE_INFINITY },
          ],
        },
        expectedPath: ['notes', 0, 'velocityDeviation'],
      },
      {
        label: 'an unknown note key (strict NoteSchema)',
        args: {
          clipId: CLIP_REFERENCE,
          notes: [{ pitch: 60, startTime: 0, duration: 1, channel: 1 }],
        },
      },
      {
        label: 'a non-array notes',
        args: { clipId: CLIP_REFERENCE, notes: {} },
        expectedPath: ['notes'],
      },
      { label: 'a missing notes', args: { clipId: CLIP_REFERENCE }, expectedPath: ['notes'] },
    ],
  },
  live_create_track: {
    valid: { kind: 'midi' },
    invalid: [
      { label: 'a kind outside the enum', args: { kind: 'return' } },
      { label: 'a non-string kind', args: { kind: 1 } },
      { label: 'a missing kind', args: {} },
    ],
  },
  live_create_arrangement_midi_clip: {
    valid: { trackId: TRACK_REFERENCE, startBeat: 8, lengthBeats: 4 },
    invalid: [
      {
        label: 'a negative start',
        args: { trackId: TRACK_REFERENCE, startBeat: -1, lengthBeats: 4 },
        expectedPath: ['startBeat'],
      },
      {
        label: 'a length below the 0.25 minimum',
        args: { trackId: TRACK_REFERENCE, startBeat: 0, lengthBeats: 0.1 },
        expectedPath: ['lengthBeats'],
      },
      { label: 'a missing length', args: { trackId: TRACK_REFERENCE, startBeat: 0 } },
      {
        label: 'a clip reference as the track',
        args: { trackId: CLIP_REFERENCE, startBeat: 0, lengthBeats: 4 },
      },
    ],
  },
  live_create_arrangement_audio_clip: {
    valid: { trackId: TRACK_REFERENCE, startBeat: 8, filePath: 'C:\\Samples\\kick.wav' },
    invalid: [
      {
        label: 'a negative start',
        args: { trackId: TRACK_REFERENCE, startBeat: -1, filePath: 'C:\\a.wav' },
        expectedPath: ['startBeat'],
      },
      {
        label: 'a zero length',
        args: { trackId: TRACK_REFERENCE, startBeat: 0, lengthBeats: 0, filePath: 'C:\\a.wav' },
        expectedPath: ['lengthBeats'],
      },
      { label: 'a missing file path', args: { trackId: TRACK_REFERENCE, startBeat: 0 } },
      {
        label: 'a loop setting with a missing field',
        args: {
          trackId: TRACK_REFERENCE,
          startBeat: 0,
          filePath: 'C:\\a.wav',
          loopSettings: { looping: true, startMarker: 0 },
        },
      },
      {
        label: 'a clip reference as the track',
        args: { trackId: CLIP_REFERENCE, startBeat: 0, filePath: 'C:\\a.wav' },
      },
    ],
  },
  live_create_session_audio_clip: {
    valid: { slotId: CLIP_SLOT_REFERENCE, filePath: 'C:\\Samples\\kick.wav', isWarped: true },
    invalid: [
      { label: 'an empty file path', args: { slotId: CLIP_SLOT_REFERENCE, filePath: '' } },
      { label: 'a missing slot', args: { filePath: 'C:\\a.wav' } },
      {
        label: 'a track reference as the slot',
        args: { slotId: TRACK_REFERENCE, filePath: 'C:\\a.wav' },
      },
      {
        label: 'a non-boolean importIntoProject',
        args: { slotId: CLIP_SLOT_REFERENCE, filePath: 'C:\\a.wav', importIntoProject: 'yes' },
      },
    ],
  },
  live_import_audio: {
    valid: { filePath: 'C:\\Samples\\kick.wav' },
    invalid: [
      { label: 'a missing path', args: {} },
      { label: 'an empty path', args: { filePath: '' } },
      { label: 'an unknown key (strict)', args: { filePath: 'C:\\a.wav', copy: true } },
    ],
  },
  live_load_sample: {
    valid: { deviceId: DEVICE_REFERENCE, filePath: 'C:\\Samples\\kick.wav' },
    invalid: [
      { label: 'no target', args: { filePath: 'C:\\a.wav' } },
      {
        label: 'two targets',
        args: { deviceId: DEVICE_REFERENCE, trackId: TRACK_REFERENCE, filePath: 'C:\\a.wav' },
      },
      { label: 'a missing path', args: { deviceId: DEVICE_REFERENCE } },
      {
        label: 'a track reference as the device',
        args: { deviceId: TRACK_REFERENCE, filePath: 'C:\\a.wav' },
      },
      {
        label: 'a negative index',
        args: { trackId: TRACK_REFERENCE, filePath: 'C:\\a.wav', index: -1 },
        expectedPath: ['index'],
      },
    ],
  },
  live_build_drum_kit: {
    valid: {
      trackId: TRACK_REFERENCE,
      pads: [{ note: 36, filePath: 'C:\\Kit\\kick.wav' }],
    },
    invalid: [
      { label: 'no pads', args: { trackId: TRACK_REFERENCE, pads: [] } },
      {
        label: 'a note above 127',
        args: { trackId: TRACK_REFERENCE, pads: [{ note: 128, filePath: 'C:\\a.wav' }] },
        expectedPath: ['pads', 0, 'note'],
      },
      {
        label: 'a fractional note',
        args: { trackId: TRACK_REFERENCE, pads: [{ note: 36.5, filePath: 'C:\\a.wav' }] },
      },
      {
        label: 'a pad with no file',
        args: { trackId: TRACK_REFERENCE, pads: [{ note: 36 }] },
      },
      {
        label: 'more than 128 pads',
        args: {
          trackId: TRACK_REFERENCE,
          pads: Array.from({ length: 129 }, () => ({ note: 1, filePath: 'C:\\a.wav' })),
        },
      },
      { label: 'a missing track', args: { pads: [{ note: 36, filePath: 'C:\\a.wav' }] } },
    ],
  },
  live_build_drum_setup: {
    valid: {
      trackName: 'Drums',
      pads: [
        {
          note: 36,
          filePath: 'C:\\Kit\\kick.wav',
          devices: [{ name: 'Compressor', params: [{ name: 'Threshold', value: 0.5 }] }],
          volumeDb: -3,
          panning: 0.1,
        },
      ],
      trackDevices: [{ name: 'Reverb' }],
    },
    invalid: [
      { label: 'no pads', args: { pads: [] } },
      {
        label: 'more than 8 devices on a pad',
        args: {
          pads: [
            {
              note: 36,
              filePath: 'C:\\a.wav',
              devices: Array.from({ length: 9 }, () => ({ name: 'Reverb' })),
            },
          ],
        },
        expectedPath: ['pads', 0, 'devices'],
      },
      {
        label: 'a device with an empty name',
        args: { pads: [{ note: 36, filePath: 'C:\\a.wav', devices: [{ name: '' }] }] },
        expectedPath: ['pads', 0, 'devices', 0, 'name'],
      },
      {
        label: 'a non-finite volumeDb',
        args: { pads: [{ note: 36, filePath: 'C:\\a.wav', volumeDb: 'loud' }] },
        expectedPath: ['pads', 0, 'volumeDb'],
      },
      {
        label: 'an unknown key on a parameter',
        args: {
          pads: [
            {
              note: 36,
              filePath: 'C:\\a.wav',
              devices: [{ name: 'Compressor', params: [{ name: 'Threshold', db: -20 }] }],
            },
          ],
        },
      },
      {
        label: 'an empty track name',
        args: { trackName: '', pads: [{ note: 36, filePath: 'C:\\a.wav' }] },
      },
    ],
  },
  live_humanize: {
    valid: { clipIds: [CLIP_REFERENCE], strength: 0.5, swing: 0.2, seed: 42 },
    invalid: [
      { label: 'no clips', args: { clipIds: [] } },
      {
        label: 'a strength above 1',
        args: { clipIds: [CLIP_REFERENCE], strength: 1.5 },
        expectedPath: ['strength'],
      },
      {
        label: 'a negative swing',
        args: { clipIds: [CLIP_REFERENCE], swing: -0.1 },
        expectedPath: ['swing'],
      },
      {
        label: 'a fractional seed',
        args: { clipIds: [CLIP_REFERENCE], seed: 1.5 },
        expectedPath: ['seed'],
      },
      { label: 'the same clip twice', args: { clipIds: [CLIP_REFERENCE, CLIP_REFERENCE] } },
    ],
  },
  live_lock_to_scale: {
    valid: { clipIds: [CLIP_REFERENCE], mode: 'up', dryRun: true },
    invalid: [
      { label: 'no clips', args: { clipIds: [] } },
      {
        label: 'an unknown mode',
        args: { clipIds: [CLIP_REFERENCE], mode: 'sideways' },
        expectedPath: ['mode'],
      },
      { label: 'an unknown key (strict)', args: { clipIds: [CLIP_REFERENCE], key: 'F minor' } },
    ],
  },
  live_make_variations: {
    valid: { clipId: CLIP_REFERENCE, count: 3, amount: 0.5, kinds: ['thin', 'fill'], seed: 1 },
    invalid: [
      {
        label: 'nine variations',
        args: { clipId: CLIP_REFERENCE, count: 9 },
        expectedPath: ['count'],
      },
      {
        label: 'an amount of 0',
        args: { clipId: CLIP_REFERENCE, amount: 0 },
        expectedPath: ['amount'],
      },
      { label: 'an unknown kind', args: { clipId: CLIP_REFERENCE, kinds: ['reverse'] } },
      { label: 'no kinds', args: { clipId: CLIP_REFERENCE, kinds: [] } },
    ],
  },
  live_double_part: {
    valid: { clipIds: [CLIP_REFERENCE], octaves: -1, trackName: 'Sub' },
    invalid: [
      {
        label: 'zero octaves',
        args: { clipIds: [CLIP_REFERENCE], octaves: 0 },
        expectedPath: ['octaves'],
      },
      {
        label: 'five octaves',
        args: { clipIds: [CLIP_REFERENCE], octaves: 5 },
        expectedPath: ['octaves'],
      },
      { label: 'no clips', args: { clipIds: [] } },
    ],
  },
  live_session_to_song: {
    valid: {
      sections: [{ name: 'Verse', sceneId: SCENE_REFERENCE, bars: 8 }],
      timeSignature: { numerator: 6, denominator: 8 },
      dryRun: true,
    },
    invalid: [
      { label: 'no sections', args: { sections: [] }, expectedPath: ['sections'] },
      {
        label: 'zero bars',
        args: { sections: [{ name: 'Verse', sceneId: SCENE_REFERENCE, bars: 0 }] },
      },
      {
        label: 'a blank section name',
        args: { sections: [{ name: '  ', sceneId: SCENE_REFERENCE, bars: 8 }] },
      },
      {
        label: 'a denominator that is no note value',
        args: {
          sections: [{ name: 'Verse', sceneId: SCENE_REFERENCE, bars: 8 }],
          timeSignature: { numerator: 4, denominator: 3 },
        },
      },
    ],
  },
  live_clean_up_set: {
    valid: { fixes: [{ issueId: `emptyTrack:${TRACK_REFERENCE}` }] },
    invalid: [
      { label: 'an empty fix list', args: { fixes: [] }, expectedPath: ['fixes'] },
      { label: 'a bare reference as the issue', args: { fixes: [{ issueId: TRACK_REFERENCE }] } },
      {
        label: 'the same issue twice',
        args: {
          fixes: [
            { issueId: `emptyTrack:${TRACK_REFERENCE}` },
            { issueId: `emptyTrack:${TRACK_REFERENCE}` },
          ],
        },
      },
    ],
  },
  live_gain_stage: {
    valid: { trackIds: [TRACK_REFERENCE], targetRmsDb: -20, dryRun: true },
    invalid: [
      { label: 'no tracks', args: { trackIds: [] }, expectedPath: ['trackIds'] },
      { label: 'the same track twice', args: { trackIds: [TRACK_REFERENCE, TRACK_REFERENCE] } },
      { label: 'a target above 0', args: { trackIds: [TRACK_REFERENCE], targetRmsDb: 3 } },
    ],
  },
  live_set_audio_warp: {
    valid: { clipId: CLIP_REFERENCE, warpMode: 'complex-pro' },
    invalid: [
      { label: 'neither warping nor warpMode', args: { clipId: CLIP_REFERENCE } },
      {
        label: 'a warp mode outside the enum',
        args: { clipId: CLIP_REFERENCE, warpMode: 'unknown' },
      },
      { label: 'a non-boolean warping', args: { clipId: CLIP_REFERENCE, warping: 1 } },
      { label: 'a track reference as the clip', args: { clipId: TRACK_REFERENCE, warping: true } },
    ],
  },
  live_clear_arrangement_range: {
    valid: { trackId: TRACK_REFERENCE, startBeat: 0, endBeat: 8 },
    invalid: [
      {
        label: 'an end equal to the start',
        args: { trackId: TRACK_REFERENCE, startBeat: 4, endBeat: 4 },
        expectedPath: ['endBeat'],
      },
      {
        label: 'an end before the start',
        args: { trackId: TRACK_REFERENCE, startBeat: 8, endBeat: 4 },
        expectedPath: ['endBeat'],
      },
      { label: 'a negative start', args: { trackId: TRACK_REFERENCE, startBeat: -1, endBeat: 4 } },
      {
        label: 'an unknown key (strict)',
        args: { trackId: TRACK_REFERENCE, startBeat: 0, endBeat: 4, x: 1 },
      },
    ],
  },
  live_delete_clip: {
    valid: { clipId: CLIP_REFERENCE },
    invalid: [
      { label: 'a slot reference as the clip', args: { clipId: CLIP_SLOT_REFERENCE } },
      { label: 'a missing clipId', args: {} },
    ],
  },
  live_get_clip: {
    valid: { clipId: CLIP_REFERENCE, includeWarpMarkers: false },
    invalid: [
      {
        label: 'a non-boolean includeWarpMarkers',
        args: { clipId: CLIP_REFERENCE, includeWarpMarkers: 'no' },
      },
      { label: 'a slot reference as the clip', args: { clipId: CLIP_SLOT_REFERENCE } },
      { label: 'an unknown key (strict)', args: { clipId: CLIP_REFERENCE, extra: 1 } },
    ],
  },
  live_set_clip_props: {
    valid: { clipId: CLIP_REFERENCE, props: { name: 'Hook', color: 0xff0000, muted: true } },
    invalid: [
      {
        label: 'an empty props object',
        args: { clipId: CLIP_REFERENCE, props: {} },
        expectedPath: ['props'],
      },
      {
        label: 'a color above 0xFFFFFF',
        args: { clipId: CLIP_REFERENCE, props: { color: 0x1000000 } },
        expectedPath: ['props', 'color'],
      },
      {
        label: 'a negative color',
        args: { clipId: CLIP_REFERENCE, props: { color: -1 } },
        expectedPath: ['props', 'color'],
      },
      {
        label: 'a fractional color',
        args: { clipId: CLIP_REFERENCE, props: { color: 1.5 } },
        expectedPath: ['props', 'color'],
      },
      {
        label: 'an empty name',
        args: { clipId: CLIP_REFERENCE, props: { name: '' } },
        expectedPath: ['props', 'name'],
      },
      { label: 'an unknown prop (strict)', args: { clipId: CLIP_REFERENCE, props: { gain: 1 } } },
      {
        label: 'a track reference as the clip',
        args: { clipId: TRACK_REFERENCE, props: { muted: true } },
      },
    ],
  },
  live_get_mixer: {
    valid: { trackId: TRACK_REFERENCE },
    invalid: [
      { label: 'a clip reference as the track', args: { trackId: CLIP_REFERENCE } },
      { label: 'an unknown key (strict)', args: { extra: 1 } },
    ],
  },
  live_get_chain_mixer: {
    valid: { chainId: CHAIN_REFERENCE },
    invalid: [
      { label: 'a device reference as the chain', args: { chainId: DEVICE_REFERENCE } },
      { label: 'a missing chain', args: {} },
      { label: 'an unknown key (strict)', args: { chainId: CHAIN_REFERENCE, extra: 1 } },
    ],
  },
  live_set_chain_mixer: {
    valid: { chainId: CHAIN_REFERENCE, volume: 0.5, sends: [{ index: 0, value: 0.3 }] },
    invalid: [
      { label: 'no field to write', args: { chainId: CHAIN_REFERENCE } },
      { label: 'a track reference as the chain', args: { chainId: TRACK_REFERENCE, volume: 0.5 } },
      {
        label: 'a negative send index',
        args: { chainId: CHAIN_REFERENCE, sends: [{ index: -1, value: 0.1 }] },
        expectedPath: ['sends', 0, 'index'],
      },
      { label: 'an unknown key (strict)', args: { chainId: CHAIN_REFERENCE, volume: 1, gain: 1 } },
      {
        label: 'volume and volumeDb together',
        args: { chainId: CHAIN_REFERENCE, volume: 0.5, volumeDb: -6 },
      },
      { label: 'a non-finite volumeDb', args: { chainId: CHAIN_REFERENCE, volumeDb: 'loud' } },
    ],
  },
  live_set_mixer: {
    valid: {
      trackId: TRACK_REFERENCE,
      volume: 0.5,
      panning: -0.25,
      sends: [{ index: 0, value: 0.3 }],
    },
    invalid: [
      { label: 'no field to write', args: { trackId: TRACK_REFERENCE } },
      {
        label: 'volume and volumeDb together',
        args: { trackId: TRACK_REFERENCE, volume: 0.5, volumeDb: -6 },
      },
      { label: 'a non-finite volumeDb', args: { trackId: TRACK_REFERENCE, volumeDb: 'loud' } },
      { label: 'an empty sends list alone', args: { trackId: TRACK_REFERENCE, sends: [] } },
      {
        label: 'a negative send index',
        args: { trackId: TRACK_REFERENCE, sends: [{ index: -1, value: 0.1 }] },
        expectedPath: ['sends', 0, 'index'],
      },
      {
        label: 'a fractional send index',
        args: { trackId: TRACK_REFERENCE, sends: [{ index: 0.5, value: 0.1 }] },
        expectedPath: ['sends', 0, 'index'],
      },
      {
        label: 'a non-finite volume',
        args: { trackId: TRACK_REFERENCE, volume: Number.POSITIVE_INFINITY },
        expectedPath: ['volume'],
      },
      { label: 'an unknown key (strict)', args: { trackId: TRACK_REFERENCE, gain: 1 } },
    ],
  },
  live_duplicate_track: {
    valid: { trackId: TRACK_REFERENCE },
    invalid: [
      { label: 'a clip reference as the track', args: { trackId: CLIP_REFERENCE } },
      { label: 'a missing trackId', args: {} },
    ],
  },
  live_delete_track: {
    valid: { trackId: TRACK_REFERENCE },
    invalid: [
      { label: 'a scene reference as the track', args: { trackId: SCENE_REFERENCE } },
      { label: 'an unknown key (strict)', args: { trackId: TRACK_REFERENCE, force: true } },
    ],
  },
  live_list_scenes: {
    valid: {},
    invalid: [{ label: 'an unknown key (strict)', args: { limit: 1 } }],
  },
  live_get_last_selection: {
    valid: {},
    invalid: [{ label: 'an unknown key (strict)', args: { sequence: 1 } }],
  },
  live_create_scene: {
    valid: { index: 1 },
    invalid: [
      { label: 'an index below -1', args: { index: -2 }, expectedPath: ['index'] },
      { label: 'a fractional index', args: { index: 0.5 }, expectedPath: ['index'] },
      { label: 'a non-numeric index', args: { index: 'end' }, expectedPath: ['index'] },
    ],
  },
  live_duplicate_scene: {
    valid: { sceneId: SCENE_REFERENCE },
    invalid: [{ label: 'a track reference as the scene', args: { sceneId: TRACK_REFERENCE } }],
  },
  live_delete_scene: {
    valid: { sceneId: SCENE_REFERENCE },
    invalid: [{ label: 'a track reference as the scene', args: { sceneId: TRACK_REFERENCE } }],
  },
  live_list_take_lanes: {
    valid: { trackId: TRACK_REFERENCE },
    invalid: [
      { label: 'a missing trackId', args: {} },
      { label: 'a take lane reference as the track', args: { trackId: TAKE_LANE_REFERENCE } },
    ],
  },
  live_create_take_lane: {
    valid: { trackId: TRACK_REFERENCE, name: 'Take A' },
    invalid: [
      { label: 'a missing trackId', args: {} },
      {
        label: 'an empty name',
        args: { trackId: TRACK_REFERENCE, name: '' },
        expectedPath: ['name'],
      },
      {
        label: 'a name over 256 characters',
        args: { trackId: TRACK_REFERENCE, name: 'x'.repeat(257) },
        expectedPath: ['name'],
      },
      { label: 'an unknown key (strict)', args: { trackId: TRACK_REFERENCE, color: 1 } },
    ],
  },
  live_rename_take_lane: {
    valid: { takeLaneId: TAKE_LANE_REFERENCE, name: 'Comp' },
    invalid: [
      { label: 'a missing name', args: { takeLaneId: TAKE_LANE_REFERENCE } },
      { label: 'a track reference as the lane', args: { takeLaneId: TRACK_REFERENCE, name: 'x' } },
      {
        label: 'a name over 256 characters',
        args: { takeLaneId: TAKE_LANE_REFERENCE, name: 'x'.repeat(257) },
        expectedPath: ['name'],
      },
    ],
  },
  live_create_take_lane_midi_clip: {
    valid: { takeLaneId: TAKE_LANE_REFERENCE, startBeat: 0, lengthBeats: 4 },
    invalid: [
      {
        label: 'a track reference as the lane',
        args: { takeLaneId: TRACK_REFERENCE, startBeat: 0, lengthBeats: 4 },
      },
      {
        label: 'a negative start',
        args: { takeLaneId: TAKE_LANE_REFERENCE, startBeat: -1, lengthBeats: 4 },
        expectedPath: ['startBeat'],
      },
      {
        label: 'a length under 0.25',
        args: { takeLaneId: TAKE_LANE_REFERENCE, startBeat: 0, lengthBeats: 0.1 },
        expectedPath: ['lengthBeats'],
      },
      { label: 'a missing length', args: { takeLaneId: TAKE_LANE_REFERENCE, startBeat: 0 } },
    ],
  },
  live_create_take_lane_audio_clip: {
    valid: { takeLaneId: TAKE_LANE_REFERENCE, startBeat: 8, filePath: 'C:\\Samples\\kick.wav' },
    invalid: [
      {
        label: 'a negative start',
        args: { takeLaneId: TAKE_LANE_REFERENCE, startBeat: -1, filePath: 'C:\\a.wav' },
        expectedPath: ['startBeat'],
      },
      {
        label: 'a zero length',
        args: {
          takeLaneId: TAKE_LANE_REFERENCE,
          startBeat: 0,
          lengthBeats: 0,
          filePath: 'C:\\a.wav',
        },
        expectedPath: ['lengthBeats'],
      },
      { label: 'a missing file path', args: { takeLaneId: TAKE_LANE_REFERENCE, startBeat: 0 } },
      {
        label: 'a track reference as the lane',
        args: { takeLaneId: TRACK_REFERENCE, startBeat: 0, filePath: 'C:\\a.wav' },
      },
    ],
  },
  live_rename_scene: {
    valid: { sceneId: SCENE_REFERENCE, name: 'Drop' },
    invalid: [
      { label: 'a missing name', args: { sceneId: SCENE_REFERENCE } },
      {
        label: 'a numeric name',
        args: { sceneId: SCENE_REFERENCE, name: 3 },
        expectedPath: ['name'],
      },
      {
        label: 'a name over 256 characters',
        args: { sceneId: SCENE_REFERENCE, name: 'x'.repeat(257) },
        expectedPath: ['name'],
      },
    ],
  },
  live_list_cue_points: {
    valid: {},
    invalid: [{ label: 'an unknown key (strict)', args: { from: 0 } }],
  },
  live_create_cue_point: {
    valid: { beat: 16, name: 'Verse' },
    invalid: [
      { label: 'a negative beat', args: { beat: -1 }, expectedPath: ['beat'] },
      { label: 'an empty name', args: { beat: 0, name: '' }, expectedPath: ['name'] },
      { label: 'a missing beat', args: { name: 'Verse' } },
    ],
  },
  live_rename_cue_point: {
    valid: { cuePointId: CUE_REFERENCE, name: 'Chorus' },
    invalid: [
      {
        label: 'a scene reference as the cue point',
        args: { cuePointId: SCENE_REFERENCE, name: 'x' },
      },
      { label: 'a missing name', args: { cuePointId: CUE_REFERENCE } },
    ],
  },
  live_delete_cue_point: {
    valid: { cuePointId: CUE_REFERENCE },
    invalid: [
      { label: 'a scene reference as the cue point', args: { cuePointId: SCENE_REFERENCE } },
    ],
  },
  live_delete_device: {
    valid: { deviceId: DEVICE_REFERENCE },
    invalid: [
      { label: 'a parameter reference as the device', args: { deviceId: PARAMETER_REFERENCE } },
    ],
  },
  live_duplicate_device: {
    valid: { deviceId: DEVICE_REFERENCE },
    invalid: [
      { label: 'a track reference as the device', args: { deviceId: TRACK_REFERENCE } },
      { label: 'an unknown key (strict)', args: { deviceId: DEVICE_REFERENCE, index: 0 } },
    ],
  },
  live_create_midi_clip: {
    valid: { slotId: CLIP_SLOT_REFERENCE, lengthBeats: 4 },
    invalid: [
      {
        label: 'a length below the 0.25 minimum',
        args: { slotId: CLIP_SLOT_REFERENCE, lengthBeats: 0.1 },
        expectedPath: ['lengthBeats'],
      },
      {
        label: 'a non-numeric length',
        args: { slotId: CLIP_SLOT_REFERENCE, lengthBeats: 'four' },
        expectedPath: ['lengthBeats'],
      },
      {
        label: 'a non-finite length',
        args: { slotId: CLIP_SLOT_REFERENCE, lengthBeats: Number.POSITIVE_INFINITY },
        expectedPath: ['lengthBeats'],
      },
      {
        label: 'a negative-infinity length',
        args: { slotId: CLIP_SLOT_REFERENCE, lengthBeats: Number.NEGATIVE_INFINITY },
        expectedPath: ['lengthBeats'],
      },
      { label: 'an empty slotId', args: { slotId: '', lengthBeats: 4 } },
      {
        label: 'a legacy positional slotId',
        args: { slotId: 'track:0/clipslot:1', lengthBeats: 4 },
      },
      {
        label: 'a missing lengthBeats',
        args: { slotId: CLIP_SLOT_REFERENCE },
        expectedPath: ['lengthBeats'],
      },
    ],
  },
  live_set_param: {
    valid: { paramId: PARAMETER_REFERENCE, value: 1000 },
    invalid: [
      {
        label: 'reset: false (only true is meaningful)',
        args: { paramId: PARAMETER_REFERENCE, reset: false },
        expectedPath: ['reset'],
      },
      {
        label: 'an empty label',
        args: { paramId: PARAMETER_REFERENCE, label: '' },
        expectedPath: ['label'],
      },
      {
        label: 'a non-numeric value',
        args: { paramId: PARAMETER_REFERENCE, value: 'loud' },
        expectedPath: ['value'],
      },
      {
        label: 'a non-finite parameter value',
        args: { paramId: PARAMETER_REFERENCE, value: Number.NaN },
        expectedPath: ['value'],
      },
      {
        label: 'an infinite parameter value',
        args: { paramId: PARAMETER_REFERENCE, value: Number.NEGATIVE_INFINITY },
        expectedPath: ['value'],
      },
      { label: 'an empty paramId', args: { paramId: '', value: 1 } },
      {
        label: 'a legacy positional paramId',
        args: { paramId: 'track:2/device:0/param:0', value: 1 },
      },
      {
        label: 'an unknown key (strict)',
        args: { paramId: PARAMETER_REFERENCE, value: 1, unit: 'hz' },
      },
    ],
  },
  live_insert_device: {
    valid: { trackId: TRACK_REFERENCE, deviceName: 'Reverb', index: 0 },
    invalid: [
      {
        label: 'a negative chain index',
        args: { trackId: TRACK_REFERENCE, deviceName: 'Reverb', index: -1 },
        expectedPath: ['index'],
      },
      {
        label: 'a non-integer index',
        args: { trackId: TRACK_REFERENCE, deviceName: 'Reverb', index: 1.5 },
        expectedPath: ['index'],
      },
      {
        label: 'a non-finite chain index',
        args: { trackId: TRACK_REFERENCE, deviceName: 'Reverb', index: Number.NEGATIVE_INFINITY },
        expectedPath: ['index'],
      },
      {
        label: 'a positive-infinity chain index',
        args: { trackId: TRACK_REFERENCE, deviceName: 'Reverb', index: Number.POSITIVE_INFINITY },
        expectedPath: ['index'],
      },
      {
        label: 'an empty deviceName',
        args: { trackId: TRACK_REFERENCE, deviceName: '', index: 0 },
        expectedPath: ['deviceName'],
      },
      {
        label: 'a missing index',
        args: { trackId: TRACK_REFERENCE, deviceName: 'Reverb' },
        expectedPath: ['index'],
      },
    ],
  },
  live_analyze_track_loudness: {
    valid: { trackId: TRACK_REFERENCE, startBeat: 0, endBeat: 8, targetRmsDb: -18 },
    invalid: [
      {
        label: 'an endBeat equal to startBeat (refine)',
        args: { trackId: TRACK_REFERENCE, startBeat: 4, endBeat: 4 },
        expectedPath: ['endBeat'],
      },
      {
        label: 'a negative startBeat',
        args: { trackId: TRACK_REFERENCE, startBeat: -1, endBeat: 8 },
        expectedPath: ['startBeat'],
      },
      {
        label: 'a targetRmsDb above 0 dBFS',
        args: { trackId: TRACK_REFERENCE, startBeat: 0, endBeat: 8, targetRmsDb: 3 },
        expectedPath: ['targetRmsDb'],
      },
      {
        label: 'a non-finite targetRmsDb',
        args: {
          trackId: TRACK_REFERENCE,
          startBeat: 0,
          endBeat: 8,
          targetRmsDb: Number.NaN,
        },
        expectedPath: ['targetRmsDb'],
      },
      {
        label: 'a legacy positional trackId',
        args: { trackId: 'track:2', startBeat: 0, endBeat: 8 },
      },
    ],
  },
  live_render_track: {
    valid: { trackId: TRACK_REFERENCE, startBeat: 0, endBeat: 8 },
    invalid: [
      {
        label: 'an endBeat equal to startBeat (refine)',
        args: { trackId: TRACK_REFERENCE, startBeat: 4, endBeat: 4 },
        expectedPath: ['endBeat'],
      },
      {
        label: 'an endBeat below startBeat (refine)',
        args: { trackId: TRACK_REFERENCE, startBeat: 8, endBeat: 4 },
        expectedPath: ['endBeat'],
      },
      {
        label: 'a negative startBeat',
        args: { trackId: TRACK_REFERENCE, startBeat: -1, endBeat: 8 },
        expectedPath: ['startBeat'],
      },
      {
        label: 'a non-finite startBeat',
        args: { trackId: TRACK_REFERENCE, startBeat: Number.POSITIVE_INFINITY, endBeat: 8 },
        expectedPath: ['startBeat'],
      },
      {
        label: 'a negative-infinity startBeat',
        args: { trackId: TRACK_REFERENCE, startBeat: Number.NEGATIVE_INFINITY, endBeat: 8 },
        expectedPath: ['startBeat'],
      },
      {
        label: 'a non-finite endBeat',
        args: { trackId: TRACK_REFERENCE, startBeat: 0, endBeat: Number.POSITIVE_INFINITY },
        expectedPath: ['endBeat'],
      },
      {
        label: 'a legacy positional trackId',
        args: { trackId: 'track:2', startBeat: 0, endBeat: 8 },
      },
      {
        label: 'a missing endBeat',
        args: { trackId: TRACK_REFERENCE, startBeat: 0 },
        expectedPath: ['endBeat'],
      },
    ],
  },
};

/** Index the live tool modules by name. */
const toolsByName: ReadonlyMap<string, ToolModule> = new Map(
  collectTools().map((tool) => [tool.name, tool]),
);

describe('every tool covers a Zod input reject path', () => {
  it('there is one input-validation case per registered tool', () => {
    const caseNames = Object.keys(CASES).sort();
    const toolNames = [...toolsByName.keys()].sort();
    expect(caseNames).toEqual(toolNames);
  });

  for (const [name, testCase] of Object.entries(CASES)) {
    describe(name, () => {
      const tool = toolsByName.get(name);

      it('accepts a valid argument sample', () => {
        expect(tool, `tool ${name} must be registered`).toBeDefined();
        const result = tool!.inputSchema.safeParse(testCase.valid);
        expect(result.success).toBe(true);
      });

      for (const { label, args, expectedPath } of testCase.invalid) {
        it(`rejects ${label}`, () => {
          expect(tool).toBeDefined();
          const result = tool!.inputSchema.safeParse(args);
          // A clean schema rejection: success is false and Zod issues are present.
          // This is the "clean BAD_INPUT at the validation layer" the spec calls
          // for; it carries no BridgeError code (that is the bridge surface).
          expect(result.success).toBe(false);
          if (!result.success) {
            expect(result.error.issues.length).toBeGreaterThan(0);
            if (expectedPath !== undefined) {
              expect(
                result.error.issues.some((issue) => pathsEqual(issue.path, expectedPath)),
              ).toBe(true);
            }
          }
        });
      }
    });
  }
});

function pathsEqual(left: PropertyKey[], right: readonly (string | number)[]): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}
