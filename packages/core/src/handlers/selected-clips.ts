/** The MIDI clips the last "Send to Loophole" selection stands for, as the Set is now. */

import type { ClipInfo } from '../dtos.js';
import { badInput, staleReference } from '../errors.js';
import type { ClipId, ClipSlotId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { resolveLastSelection } from './last-selection.js';

export interface SelectedMidiClips {
  readonly clipIds: readonly ClipId[];
  /** The empty slots of MIDI tracks in a clip slot selection, in the order Live gave them. */
  readonly emptySlotIds: readonly ClipSlotId[];
  /** Selected clips left out because they are audio. */
  readonly skippedAudioClips: number;
  readonly sequence: number;
  readonly ageSeconds: number;
}

/**
 * Turn the last selection into MIDI clips: the clip itself; the clips in selected slots; all
 * clips of a track; the clips of a scene; or, for an Arrangement selection, every clip that
 * overlaps the selected time on the selected tracks (whole clips, not cut to the selection).
 *
 * @throws BridgeError `BAD_INPUT` when nothing was sent, the selection is of a kind that has
 *   no clips, or it holds no MIDI clip; `STALE_REFERENCE` when any part of it is gone.
 */
export async function selectedMidiClips(bridge: LiveBridge): Promise<SelectedMidiClips> {
  const selection = await resolveLastSelection(bridge, bridge.peekSelection());
  if (!selection.sent) throw badInput(selection.message);
  if (selection.stale) {
    throw staleReference(
      `selection #${String(selection.sequence)}`,
      `${selection.staleReasons.join(' ')} Ask the user to select again and choose "Send to Loophole".`,
    );
  }

  let clips: readonly ClipInfo[] = [];
  let emptySlotIds: readonly ClipSlotId[] = [];
  if (selection.clip !== undefined) {
    clips = [bridge.getClip(selection.clip.clipId)];
  } else if (selection.clipSlots !== undefined) {
    const { slots } = selection.clipSlots;
    clips = slots.flatMap((slot) => (slot.clip === null ? [] : [bridge.getClip(slot.clip.clipId)]));
    emptySlotIds = slots.flatMap((slot) =>
      slot.clip === null && slot.trackKind === 'midi' ? [slot.slotId] : [],
    );
  } else if (selection.track !== undefined) {
    clips = bridge.listClips(selection.track.trackId);
  } else if (selection.scene !== undefined) {
    const { index } = selection.scene;
    clips = bridge
      .listTracks()
      .flatMap((track) => bridge.listClips(track.id))
      .filter((clip) => clip.location === 'session' && clip.sceneIndex === index);
  } else if (selection.arrangement !== undefined) {
    const { startBeat, endBeat, tracks } = selection.arrangement;
    if (tracks.some((track) => track.takeLane !== undefined)) {
      throw badInput(
        'The selection includes a take lane, which this tool cannot use as a selection.',
        'Read the lane with live_list_take_lanes and pass the clip references.',
      );
    }
    clips = tracks
      .flatMap((track) => bridge.listClips(track.trackId))
      .filter(
        (clip) =>
          clip.location === 'arrangement' && clip.startTime < endBeat && clip.endTime > startBeat,
      );
  } else {
    throw badInput(`The last selection is a ${selection.kind}, which has no clips.`);
  }

  const real = clips.filter((clip) => clip.kind !== 'empty');
  const midi = real.filter((clip) => clip.kind === 'midi');
  if (midi.length === 0) {
    throw badInput(
      'The last selection holds no MIDI clip.',
      'Ask the user to select MIDI clips and choose "Send to Loophole".',
    );
  }
  return {
    clipIds: midi.map((clip) => clip.id),
    emptySlotIds,
    skippedAudioClips: real.length - midi.length,
    sequence: selection.sequence,
    ageSeconds: selection.ageSeconds,
  };
}
