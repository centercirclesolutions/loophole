/**
 * Copies made from a part: variations of a clip in empty Session slots, and a doubled part
 * on a new track. Both plan and check everything before the first write, never change the
 * source clips, and remove what they created when a later write fails.
 */

import type { NoteDTO, PopulatedClipInfo, SessionClipInfo, TrackInfo } from '../dtos.js';
import { badInput } from '../errors.js';
import type { ClipId, ClipSlotId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { cropMidiNotesForPlacement } from '../transforms/arrangement.js';
import { gridInfoFrom } from '../transforms/groove.js';
import {
  shiftOctaves,
  type VariationKind,
  VARIATION_KINDS,
  varyNotes,
} from '../transforms/variation.js';
import {
  confirmNoteWrites,
  type NoteRewrite,
  noteRewriteFields,
  sameNotes,
} from './note-writes.js';

/** Most variations one call makes. */
export const MAX_VARIATIONS = 8;
/** Draws per variation before giving up on finding one that differs. */
const MAX_DRAWS = 50;

interface RewriteFields {
  readonly noteRewrites?: readonly NoteRewrite[];
  readonly extraUndoSteps?: number;
}

interface LocatedClip {
  readonly track: TrackInfo;
  readonly clip: PopulatedClipInfo;
}

/** Find a clip on the main lanes of the regular tracks, which is where its track is known. */
function locateClip(bridge: LiveBridge, clipId: ClipId): LocatedClip {
  // Reports a stale reference, or an audio clip, before the search.
  bridge.getNotes(clipId);
  for (const track of bridge.listTracks()) {
    for (const clip of bridge.listClips(track.id)) {
      if (clip.kind !== 'empty' && clip.id === clipId) return { track, clip };
    }
  }
  throw badInput(
    'The clip is not in a Session slot or on the main lane of a track.',
    'Take lane clips are not supported here.',
  );
}

function hasDrumRack(bridge: LiveBridge, trackId: TrackId): boolean {
  return bridge.listDevices(trackId).some((device) => device.type === 'drum-rack');
}

/** Run a clean-up without letting its own failure hide the first one. */
async function rollBack(undo: () => Promise<unknown>): Promise<void> {
  try {
    await undo();
  } catch {
    // The original error is the one worth reporting.
  }
}

export interface MakeVariationsArgs {
  readonly clipId: ClipId;
  /** Slots to fill, in order. Left out: the next empty slots below the clip on its track. */
  readonly slotIds?: readonly ClipSlotId[];
  /** How many. Left out: every slot in `slotIds`, or 1. */
  readonly count?: number;
  readonly amount: number;
  /** Left out: every kind, without `melody` on a track with a Drum Rack. */
  readonly kinds?: readonly VariationKind[];
}

export interface VariationResult extends RewriteFields {
  readonly sourceNoteCount: number;
  readonly lengthBeats: number;
  readonly kinds: readonly VariationKind[];
  readonly variations: readonly {
    readonly clipId: ClipId;
    readonly slotId: ClipSlotId;
    readonly sceneIndex: number;
    readonly name: string;
    readonly noteCount: number;
  }[];
}

/** The slots the variations go in, each checked to be an empty slot on a MIDI track. */
function variationSlots(
  bridge: LiveBridge,
  source: SessionClipInfo | null,
  track: TrackInfo,
  args: MakeVariationsArgs,
): readonly { readonly slotId: ClipSlotId; readonly sceneIndex: number }[] {
  if (args.slotIds !== undefined) {
    const count = args.count ?? args.slotIds.length;
    if (args.slotIds.length < count) {
      throw badInput(
        `${String(count)} variations need ${String(count)} empty slots; ${String(args.slotIds.length)} given.`,
      );
    }
    return args.slotIds.slice(0, count).map((slotId) => {
      const target = bridge.getSlotTarget(slotId);
      const entry = bridge.listClips(target.trackId).find((clip) => clip.slotId === slotId);
      if (target.trackKind !== 'midi' || entry?.kind !== 'empty') {
        throw badInput(
          `Slot ${slotId} is not an empty slot on a MIDI track.`,
          'Nothing was written.',
        );
      }
      return { slotId, sceneIndex: entry.sceneIndex };
    });
  }
  const count = args.count ?? 1;
  const from = source?.sceneIndex ?? -1;
  const free = bridge
    .listClips(track.id)
    .flatMap((clip) =>
      clip.kind === 'empty' && clip.sceneIndex > from
        ? [{ slotId: clip.slotId, sceneIndex: clip.sceneIndex }]
        : [],
    );
  if (free.length < count) {
    throw badInput(
      `Track "${track.name}" has ${String(free.length)} empty slot(s) below the clip; ${String(count)} needed.`,
      'Ask for fewer, add scenes with live_create_scene, or pass slotIds.',
    );
  }
  return free.slice(0, count);
}

/** The part of the clip that plays: its loop, or start marker to end marker when not looping. */
function playedWindow(clip: PopulatedClipInfo): {
  readonly start: number;
  readonly length: number;
} {
  const start = clip.looping ? clip.loopStart : clip.startMarker;
  const end = clip.looping ? clip.loopEnd : clip.endMarker;
  const length = end - start;
  if (!Number.isFinite(start) || !(length > 0)) {
    throw badInput(`Clip "${clip.name}" has no usable length.`);
  }
  return { start, length };
}

/**
 * Write `count` variations of a MIDI clip into empty Session slots. Each differs from the
 * source and from the others. Clips are created in one transaction and filled in a second.
 */
export async function runMakeVariations(
  bridge: LiveBridge,
  args: MakeVariationsArgs,
  rng: () => number,
): Promise<VariationResult> {
  if (
    args.count !== undefined &&
    (!Number.isInteger(args.count) || args.count < 1 || args.count > MAX_VARIATIONS)
  ) {
    throw badInput(`count must be a whole number from 1 to ${String(MAX_VARIATIONS)}.`);
  }
  if (args.slotIds !== undefined && new Set(args.slotIds).size !== args.slotIds.length) {
    throw badInput('Give each slot once.');
  }
  const { track, clip } = locateClip(bridge, args.clipId);
  const slots = variationSlots(bridge, clip.location === 'session' ? clip : null, track, args);
  if (slots.length < 1 || slots.length > MAX_VARIATIONS) {
    throw badInput(`One call makes 1 to ${String(MAX_VARIATIONS)} variations.`);
  }
  const kinds =
    args.kinds ??
    VARIATION_KINDS.filter((kind) => kind !== 'melody' || !hasDrumRack(bridge, track.id));

  const overview = bridge.getSongOverview();
  const window = playedWindow(clip);
  const source = cropMidiNotesForPlacement(
    bridge.getNotes(args.clipId),
    window.start,
    window.length,
  );
  if (source.length === 0) throw badInput(`Clip "${clip.name}" plays no notes to vary.`);
  const opts = {
    amount: args.amount,
    kinds,
    lengthBeats: window.length,
    cellBeats: Math.min(
      1,
      gridInfoFrom(overview.gridQuantization, overview.gridIsTriplet).beatsPerCell,
    ),
    scale: { root: overview.rootNote, intervals: overview.scaleIntervals },
  };

  const planned: (readonly NoteDTO[])[] = [];
  for (const [index] of slots.entries()) {
    let notes: readonly NoteDTO[] | null = null;
    for (let draw = 0; draw < MAX_DRAWS && notes === null; draw += 1) {
      const candidate = varyNotes(source, opts, rng);
      if (candidate.length > 0 && ![source, ...planned].some((o) => sameNotes(candidate, o))) {
        notes = candidate;
      }
    }
    if (notes === null) {
      throw badInput(
        `Could not find ${String(slots.length)} different variations of "${clip.name}" (found ${String(index)}). Nothing was written.`,
        'Ask for fewer, raise amount, or allow more kinds.',
      );
    }
    planned.push(notes);
  }

  let creations: readonly Promise<{ readonly id: ClipId | ClipSlotId }>[] = [];
  await bridge.transaction(() => {
    creations = slots.map((slot) => bridge.createMidiClip(slot.slotId, window.length));
    return Promise.all(creations);
  });
  const created = (await Promise.all(creations)).map((entry) => entry.id as ClipId);
  const base = clip.name === '' ? 'Var' : `${clip.name} var`;
  const variations = slots.map((slot, i) => ({
    clipId: created[i]!,
    slotId: slot.slotId,
    sceneIndex: slot.sceneIndex,
    name: `${base} ${String(i + 1)}`,
    noteCount: planned[i]!.length,
  }));
  try {
    await bridge.transaction(() =>
      Promise.all(
        variations.flatMap((variation, i) => [
          bridge.setNotes(variation.clipId, planned[i]!),
          bridge.setClipProps(variation.clipId, {
            name: variation.name,
            color: clip.color,
            looping: clip.looping,
          }),
        ]),
      ),
    );
    const check = await confirmNoteWrites(
      bridge,
      variations.map((variation, i) => ({ clipId: variation.clipId, notes: planned[i]! })),
    );
    return {
      sourceNoteCount: source.length,
      lengthBeats: window.length,
      kinds,
      variations,
      ...noteRewriteFields(check),
    };
  } catch (error) {
    for (const id of created) await rollBack(() => bridge.deleteClip(id));
    throw error;
  }
}

export interface DoublePartArgs {
  /** MIDI clips of one track. */
  readonly clipIds: readonly ClipId[];
  /** Whole octaves to move the copy, not 0. */
  readonly octaves: number;
  /** Name of the new track. Left out: the source track's name with the shift added. */
  readonly trackName?: string;
}

export interface DoublePartResult extends RewriteFields {
  readonly sourceTrackId: TrackId;
  readonly trackId: TrackId;
  readonly trackName: string;
  readonly clips: readonly {
    readonly sourceClipId: ClipId;
    readonly clipId: ClipId;
    readonly name: string;
    readonly location: 'session' | 'arrangement';
    readonly noteCount: number;
  }[];
  readonly noteCount: number;
  /** Notes left out because the shift would take them outside MIDI's 0 to 127. */
  readonly outOfRangeNotes: number;
}

function samePlace(a: PopulatedClipInfo, b: PopulatedClipInfo): boolean {
  if (a.location === 'session') {
    return b.location === 'session' && a.sceneIndex === b.sceneIndex;
  }
  return b.location === 'arrangement' && Math.abs(a.startTime - b.startTime) < 1e-6;
}

const isClip = (clip: { readonly kind: string }): clip is PopulatedClipInfo =>
  clip.kind !== 'empty';

/**
 * Double clips of one MIDI track on a new track, `octaves` octaves away: duplicate the track,
 * so the copy has the instrument, effects and clip loops; delete the copy's other clips; and
 * move the notes of the ones that remain. The source track is not changed.
 */
export async function runDoublePart(
  bridge: LiveBridge,
  args: DoublePartArgs,
): Promise<DoublePartResult> {
  if (!Number.isInteger(args.octaves) || args.octaves === 0 || Math.abs(args.octaves) > 4) {
    throw badInput('octaves must be a whole number from -4 to 4, not 0.');
  }
  const located = args.clipIds.map((id) => locateClip(bridge, id));
  const track = located[0]?.track;
  if (track === undefined) throw badInput('Give at least one MIDI clip.');
  if (located.some((entry) => entry.track.id !== track.id)) {
    throw badInput('The clips are on more than one track.', 'Double one track per call.');
  }
  if (hasDrumRack(bridge, track.id)) {
    throw badInput(
      `Track "${track.name}" has a Drum Rack, where an octave shift plays other pads.`,
      'Use live_duplicate_track for a plain copy.',
    );
  }
  const plans = located.map(({ clip }) => ({
    clip,
    ...shiftOctaves(bridge.getNotes(clip.id), args.octaves),
  }));
  const noteCount = plans.reduce((sum, plan) => sum + plan.notes.length, 0);
  if (noteCount === 0) {
    throw badInput('There are no notes to double inside MIDI range. Nothing was written.');
  }

  const copy = await bridge.duplicateTrack(track.id);
  try {
    const copies = bridge.listClips(copy.id).filter(isClip);
    const pairs = plans.map((plan) => {
      const match = copies.find((candidate) => samePlace(plan.clip, candidate));
      if (match === undefined || match.kind !== 'midi') {
        throw badInput(`The duplicated track has no copy of clip "${plan.clip.name}".`);
      }
      return { ...plan, copyId: match.id, name: match.name, location: match.location };
    });
    const keep = new Set(pairs.map((pair) => pair.copyId));
    const extra = copies.filter((clip) => !keep.has(clip.id));
    // One at a time, as Set Janitor deletes clips.
    for (const clip of extra) await bridge.deleteClip(clip.id);

    const shift = `${args.octaves > 0 ? '+' : ''}${String(args.octaves)} oct`;
    const trackName = args.trackName ?? `${track.name} ${shift}`;
    await bridge.transaction(() =>
      Promise.all([
        bridge.setTrackProps(copy.id, { name: trackName }),
        ...pairs.map((pair) => bridge.setNotes(pair.copyId, pair.notes)),
      ]),
    );
    const check = await confirmNoteWrites(
      bridge,
      pairs.map((pair) => ({ clipId: pair.copyId, notes: pair.notes })),
    );
    return {
      sourceTrackId: track.id,
      trackId: copy.id,
      trackName,
      clips: pairs.map((pair) => ({
        sourceClipId: pair.clip.id,
        clipId: pair.copyId,
        name: pair.name,
        location: pair.location,
        noteCount: pair.notes.length,
      })),
      noteCount,
      outOfRangeNotes: plans.reduce((sum, plan) => sum + plan.outOfRange, 0),
      ...noteRewriteFields(check),
    };
  } catch (error) {
    await rollBack(() => bridge.deleteTrack(copy.id));
    throw error;
  }
}
