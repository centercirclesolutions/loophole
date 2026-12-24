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
 *
 * A kit is the slowest tool, so it can run inside Live's progress dialog (`withProgress`):
 * the dialog opens only after every check above has passed, shows the pad being built, and
 * a cancel stops the build between steps with the same "here is what exists" error.
 */

import type { ImportResult } from '../dtos.js';
import {
  badInput,
  BridgeError,
  isBridgeError,
  sdkRejected,
  withArticle,
  wrongType,
} from '../errors.js';
import type { ChainId, DeviceId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { NO_PROGRESS, type ProgressControl } from '../progress.js';
import { assertAudioFilePath } from '../transforms/audio.js';
import { assertValidReceivingNote } from '../transforms/chains.js';
import { importOrUseInPlace } from './audio.js';
import { assertTrackHasNoInstrument } from './instrument-guard.js';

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
  /** Absent: load copies in the project folder where Live allows it. True: insist. False: do not. */
  readonly importIntoProject?: boolean | undefined;
  /**
   * Run the build inside a progress dialog, opened only after every check that needs no
   * write has passed (so a bad request never flashes a dialog). Pass
   * `bridge.withProgress.bind(bridge)`; absent means no dialog. The build checks the
   * dialog's cancel between steps and stops with `SDK_REJECTED`, naming what it left.
   */
  readonly withProgress?:
    (<T>(title: string, work: (progress: ProgressControl) => Promise<T>) => Promise<T>) | undefined;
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
  /** Why files were not copied, when Live refused; they are loaded from where they are. */
  readonly notImported?: string;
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

/**
 * Live's own refusals can reach a handler as plain errors (a fake or a host that does not
 * wrap them); treat them as SDK_REJECTED with the original message so partial-failure
 * context is attached whatever was thrown.
 */
function asBridgeError(error: unknown): BridgeError {
  if (isBridgeError(error)) return error;
  return sdkRejected(error instanceof Error ? error.message : String(error));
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
  // Resolve the track by its reference, whatever its role: a stale reference is
  // STALE_REFERENCE, and a return, main or audio track is WRONG_TYPE. All before any copy.
  const target = bridge.getTrackTarget(args.trackId);
  if (target.role !== 'track' || target.kind !== 'midi') {
    throw wrongType(
      args.trackId,
      'MIDI track',
      `A Drum Rack plays on a regular MIDI track; this is ${target.role === 'track' ? withArticle(`${target.kind} track`) : `the ${target.role} track`}.`,
    );
  }
  if (index > target.deviceCount) {
    throw badInput(
      `Device index ${String(index)} is past the end of the track, which has ${String(target.deviceCount)} device(s).`,
      `Use an index from 0 to ${String(target.deviceCount)}.`,
    );
  }
  await assertTrackHasNoInstrument(bridge, args.trackId, 'a Drum Rack');
  // Pads are built in note order, so the chains come out in the order a drummer reads them.
  // Every path is checked before any copy or write, and replaced by its normalised form so
  // two spellings of one file ("C:\\K\\a.wav" and "C:/K/a.wav") are one file below.
  const pads = [...args.pads]
    .sort((a, b) => a.note - b.note)
    .map((pad) => ({ note: pad.note, filePath: bridge.checkAudioFile(pad.filePath) }));

  const build = (progress: ProgressControl): Promise<DrumKitResult> =>
    buildChecked(bridge, args, pads, index, progress);
  return args.withProgress === undefined
    ? build(NO_PROGRESS)
    : args.withProgress('Building drum kit…', build);
}

/** The build proper, after every check that needs no write has passed. */
async function buildChecked(
  bridge: LiveBridge,
  args: BuildDrumKitArgs,
  pads: readonly DrumPadSpec[],
  index: number,
  progress: ProgressControl,
): Promise<DrumKitResult> {
  const loadPath = new Map<string, string>();
  let notImported: string | undefined;
  if (args.importIntoProject !== false) {
    const imports: ImportResult[] = [];
    const files = [...new Set(pads.map((pad) => pad.filePath))];
    for (const [fileIndex, path] of files.entries()) {
      if (progress.isCancelled()) {
        throw new BridgeError('SDK_REJECTED', 'The progress dialog was cancelled in Live.', {
          hint:
            `Stopped before copying "${path}"; ${String(imports.length)} file(s) were already copied into ` +
            'the project folder and stay there. No Drum Rack was inserted.',
        });
      }
      await progress.update(
        `Copying sample ${String(fileIndex + 1)} of ${String(files.length)}…`,
        Math.round((fileIndex / files.length) * 20),
      );
      try {
        const source = await importOrUseInPlace(bridge, path, args.importIntoProject);
        if (source.imported !== undefined) imports.push(source.imported);
        notImported ??= source.notImported;
      } catch (error) {
        const refusal = asBridgeError(error);
        throw new BridgeError(refusal.code, refusal.message, {
          ...(refusal.subjectId === undefined ? {} : { subjectId: refusal.subjectId }),
          hint:
            `${refusal.hint} Importing "${path}" failed; ${String(imports.length)} file(s) were already copied into ` +
            'the project folder and stay there. No Drum Rack was inserted.',
        });
      }
    }
    for (const entry of imports) loadPath.set(entry.sourcePath, entry.importedPath);
  }

  if (progress.isCancelled()) {
    throw new BridgeError('SDK_REJECTED', 'The progress dialog was cancelled in Live.', {
      hint:
        `Stopped before the Drum Rack was inserted; ${String(loadPath.size)} file(s) were copied into ` +
        'the project folder and stay there. No Drum Rack was inserted.',
    });
  }
  await progress.update('Inserting the Drum Rack…', 20);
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
    if (progress.isCancelled()) {
      throw new BridgeError('SDK_REJECTED', 'The progress dialog was cancelled in Live.', {
        subjectId: rack.id,
        hint:
          `Stopped before note ${String(pad.note)} (pad ${String(position + 1)} of ${String(pads.length)}); ` +
          `${String(built.length)} pad(s) were completed. The Drum Rack (deviceId ${rack.id}) was left in place ` +
          'with what was built: delete it with live_delete_device to start over.',
      });
    }
    await progress.update(
      `Building pad ${String(position + 1)} of ${String(pads.length)} (note ${String(pad.note)})…`,
      20 + Math.round((position / pads.length) * 80),
    );
    // What this pad has made so far, so a failure can say what is half built.
    let chainId: ChainId | undefined;
    let noteSet = false;
    let simplerId: DeviceId | undefined;
    try {
      const chain = await bridge.insertChain(rack.id, existingChainCount + position);
      chainId = chain.id;
      await bridge.setChainReceivingNote(chain.id, pad.note);
      noteSet = true;
      const simpler = await bridge.insertChainDevice(chain.id, 'Simpler', 0);
      simplerId = simpler.id;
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
      const refusal = asBridgeError(error);
      const half =
        chainId === undefined
          ? 'No chain was created for this pad.'
          : `The chain for this pad (chainId ${chainId}) exists, ` +
            `${noteSet ? `with receiving note ${String(pad.note)} set` : 'without its receiving note'}, ` +
            `${simplerId === undefined ? 'with no Simpler' : `with an empty or partly loaded Simpler (deviceId ${simplerId})`}.`;
      throw new BridgeError(refusal.code, refusal.message, {
        subjectId: rack.id,
        hint:
          `${refusal.hint} The build stopped at note ${String(pad.note)} (pad ${String(position + 1)} of ${String(pads.length)}); ` +
          `${String(built.length)} pad(s) were completed. ${half} The Drum Rack (deviceId ${rack.id}) was left in place with ` +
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
    ...(notImported === undefined ? {} : { notImported }),
  };
}
