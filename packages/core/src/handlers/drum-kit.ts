/**
 * Handler behind `live_build_drum_kit`: a Drum Rack on a MIDI track with one pad per
 * {note, filePath} pair, each pad a chain holding a Simpler that has the file loaded.
 *
 * The SDK offers no single call for this and each step needs the object the previous one
 * created, so the build is a run of separate writes. That makes ordering the whole job:
 * everything that can be checked without Live (note range, duplicate notes, every path,
 * the track kind) is checked first, and every file is imported before the rack is
 * inserted, so a bad input never leaves a half-built rack. A failure inside the build
 * (Live refusing a step) leaves what exists and says exactly where it stopped. No undo
 * count is claimed: the number of steps is many and has not been measured in Live.
 */

import type { ImportResult } from '../dtos.js';
import { badInput, BridgeError, isBridgeError, wrongType } from '../errors.js';
import type { ChainId, DeviceId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { assertAudioFilePath } from '../transforms/audio.js';
import { assertValidReceivingNote } from '../transforms/chains.js';

/** A Drum Rack has 128 pads (MIDI notes 0 to 127). */
export const MAX_DRUM_PADS = 128;

export interface DrumPadSpec {
  /** The MIDI note that triggers the pad, 0..127. */
  readonly note: number;
  readonly filePath: string;
}

export interface BuildDrumKitArgs {
  readonly trackId: TrackId;
  readonly pads: readonly DrumPadSpec[];
  /** Position of the new Drum Rack in the track's device chain; default 0. */
  readonly index?: number | undefined;
  /** Default true: copy every file into the project folder and load the copies. */
  readonly importIntoProject?: boolean | undefined;
}

export interface BuiltPad {
  readonly note: number;
  readonly chainId: ChainId;
  readonly deviceId: DeviceId;
  readonly samplePath: string | null;
}

export interface DrumKitResult {
  readonly trackId: TrackId;
  readonly rackId: DeviceId;
  /** Chains the new rack already had before the pads were added (0 for an empty rack). */
  readonly existingChainCount: number;
  readonly pads: readonly BuiltPad[];
  /** How many distinct files were copied into the project folder. */
  readonly importedFiles: number;
}

/** Validate a pad list without touching Live. Throws `BAD_INPUT`. */
export function assertValidDrumPads(pads: readonly DrumPadSpec[]): void {
  if (pads.length === 0) {
    throw badInput('A drum kit needs at least one pad.', 'Pass pads as [{ note, filePath }].');
  }
  if (pads.length > MAX_DRUM_PADS) {
    throw badInput(
      `A Drum Rack has ${String(MAX_DRUM_PADS)} pads; ${String(pads.length)} were given.`,
    );
  }
  const seen = new Set<number>();
  for (const pad of pads) {
    assertValidReceivingNote(pad.note);
    if (seen.has(pad.note)) {
      throw badInput(
        `Note ${String(pad.note)} is used by more than one pad.`,
        'Give each pad its own note.',
      );
    }
    seen.add(pad.note);
    assertAudioFilePath(pad.filePath);
  }
}

/** Build the kit. See the module comment for the order of steps and the failure behaviour. */
export async function runBuildDrumKit(
  bridge: LiveBridge,
  args: BuildDrumKitArgs,
): Promise<DrumKitResult> {
  const index = args.index ?? 0;
  if (!Number.isInteger(index) || index < 0) {
    throw badInput(`Device index ${String(index)} must be a non-negative integer.`);
  }
  assertValidDrumPads(args.pads);
  const track = bridge.listTracks().find((entry) => entry.id === args.trackId);
  if (track !== undefined && (track.kind !== 'midi' || track.role !== 'track')) {
    throw wrongType(args.trackId, 'MIDI track', 'A Drum Rack plays on a regular MIDI track.');
  }
  // Pads are built in note order, so the chains come out in the order a drummer reads them.
  const pads = [...args.pads].sort((a, b) => a.note - b.note);
  // Every path, before any copy or write.
  for (const pad of pads) bridge.checkAudioFile(pad.filePath);

  const loadPath = new Map<string, string>();
  if (args.importIntoProject !== false) {
    const imports: ImportResult[] = [];
    for (const path of new Set(pads.map((pad) => pad.filePath))) {
      imports.push(await bridge.importIntoProject(path));
    }
    for (const entry of imports) loadPath.set(entry.sourcePath, entry.importedPath);
  }

  const rack = await bridge.insertDevice(args.trackId, 'Drum Rack', index);
  const listed = bridge.listDevices(args.trackId).find((device) => device.id === rack.id);
  if (listed === undefined || listed.type !== 'drum-rack') {
    throw new BridgeError('SDK_REJECTED', 'Live did not insert a Drum Rack.', {
      subjectId: rack.id,
      hint: `The device inserted at index ${String(index)} is not a Drum Rack (deviceId ${rack.id}). Delete it with live_delete_device or undo.`,
    });
  }
  const existingChainCount = listed.chainCount ?? 0;

  const built: BuiltPad[] = [];
  for (const [position, pad] of pads.entries()) {
    try {
      const chain = await bridge.insertChain(rack.id, existingChainCount + position);
      await bridge.setChainReceivingNote(chain.id, pad.note);
      const simpler = await bridge.insertChainDevice(chain.id, 'Simpler', 0);
      const summary = await bridge.loadSample(
        simpler.id,
        loadPath.get(pad.filePath) ?? pad.filePath,
      );
      built.push({
        note: pad.note,
        chainId: chain.id,
        deviceId: simpler.id,
        samplePath: summary.samplePath ?? null,
      });
    } catch (error) {
      if (!isBridgeError(error)) throw error;
      throw new BridgeError(error.code, error.message, {
        subjectId: rack.id,
        hint:
          `${error.hint} The build stopped at note ${String(pad.note)} (pad ${String(position + 1)} of ${String(pads.length)}); ` +
          `${String(built.length)} pad(s) were completed. The Drum Rack (deviceId ${rack.id}) was left in place with ` +
          'what was built: delete it with live_delete_device to start over.',
      });
    }
  }
  return {
    trackId: args.trackId,
    rackId: rack.id,
    existingChainCount,
    pads: built,
    importedFiles: loadPath.size,
  };
}
