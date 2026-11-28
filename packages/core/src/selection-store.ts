/**
 * The "last selection" the user sent with the Send to Loophole context-menu action.
 *
 * The SDK has no getter for the current selection; a context-menu command receives the
 * selection only at the moment of the click. The extension therefore records it here, in
 * memory, and `live_get_last_selection` reads it back later. The record holds opaque
 * session references (the same kind every other tool takes), never an SDK handle, so a
 * later read can resolve them against the Set as it is NOW and report anything that no
 * longer resolves.
 *
 * Recording only touches this object. It never calls into Live, so one click is not an
 * undo step. The store lives for the extension session; a restart clears it and the
 * sequence number starts again at 1.
 */

import type { ClipId, ClipSlotId, DeviceId, SceneId, TrackId } from './ids.js';

/** The context-menu scopes Send to Loophole is registered on. */
export type SelectionMenuScope =
  | 'AudioTrack.ArrangementSelection'
  | 'MidiTrack.ArrangementSelection'
  | 'ClipSlotSelection'
  | 'ClipSlot'
  | 'AudioTrack'
  | 'MidiTrack'
  | 'AudioClip'
  | 'MidiClip'
  | 'Scene'
  | 'DrumRack'
  | 'Simpler'
  | 'Sample';

/** One lane of an Arrangement time selection: a track, or one take lane of a track. */
export interface SelectionLane {
  readonly trackId: TrackId;
  /** Present when the lane was a take lane; the name and index at the moment of the click. */
  readonly takeLane?: { readonly index: number; readonly name: string };
}

/** What the extension hands over at the click. The store adds the sequence and the time. */
export type SelectionRecordInput =
  | {
      readonly kind: 'arrangement';
      readonly menuScope: SelectionMenuScope;
      readonly startBeat: number;
      readonly endBeat: number;
      readonly lanes: readonly SelectionLane[];
      /** Lanes the extension could not map to a track (not in the Set's track list). */
      readonly unmappedLanes: number;
    }
  | {
      readonly kind: 'clip-slots';
      readonly menuScope: SelectionMenuScope;
      readonly slotIds: readonly ClipSlotId[];
      readonly unmappedSlots: number;
    }
  | { readonly kind: 'track'; readonly menuScope: SelectionMenuScope; readonly trackId: TrackId }
  | { readonly kind: 'clip'; readonly menuScope: SelectionMenuScope; readonly clipId: ClipId }
  | { readonly kind: 'scene'; readonly menuScope: SelectionMenuScope; readonly sceneId: SceneId }
  /** A Drum Rack or a Simpler right-clicked in a device chain. */
  | { readonly kind: 'device'; readonly menuScope: SelectionMenuScope; readonly deviceId: DeviceId }
  /**
   * A sample right-clicked in a Simpler. The record holds the Simpler that owns it; the
   * sample itself has no reference of its own, so a later read reports the Simpler's
   * current sample.
   */
  | {
      readonly kind: 'sample';
      readonly menuScope: SelectionMenuScope;
      readonly deviceId: DeviceId;
    };

/** A recorded selection: the input plus a monotonically increasing sequence and the click time. */
export type StoredSelection = SelectionRecordInput & {
  /** 1 for the first selection sent this session, then +1 for every click. */
  readonly sequence: number;
  /** Epoch milliseconds at the click. */
  readonly sentAtMs: number;
};

/** In-memory holder of the single most recent selection. */
export class SelectionStore {
  #last: StoredSelection | null = null;
  #sequence = 0;
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Replace the stored selection and return it. */
  record(input: SelectionRecordInput): StoredSelection {
    this.#sequence += 1;
    const stored: StoredSelection = { ...input, sequence: this.#sequence, sentAtMs: this.#now() };
    this.#last = stored;
    return stored;
  }

  /** The most recent selection, or null if nothing was sent this session. */
  peek(): StoredSelection | null {
    return this.#last;
  }
}
