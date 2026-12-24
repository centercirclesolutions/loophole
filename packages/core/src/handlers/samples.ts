/**
 * Handler behind `live_load_sample`: load an audio file into a Simpler, either an existing
 * one or one inserted first. The steps that cannot be undone (the file import) and the
 * ones that change the Set are ordered so every check that can fail without Live runs
 * before the first of them.
 */

import type { DeviceSummary, ImportResult } from '../dtos.js';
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
import { assertAudioFilePath } from '../transforms/audio.js';
import { importOrUseInPlace, importReport } from './audio.js';
import { assertTrackHasNoInstrument } from './instrument-guard.js';

export interface LoadSampleArgs {
  readonly filePath: string;
  /** Absent: load a copy in the project folder if Live allows it. True: insist. False: do not. */
  readonly importIntoProject?: boolean | undefined;
  /** Exactly one of these three names where the sample goes. */
  readonly deviceId?: DeviceId | undefined;
  readonly trackId?: TrackId | undefined;
  readonly chainId?: ChainId | undefined;
  /** Insert position for a new Simpler (trackId or chainId); default 0. */
  readonly index?: number | undefined;
}

export interface LoadSampleResult {
  readonly device: DeviceSummary;
  /** True when a new Simpler was inserted for the sample. */
  readonly inserted: boolean;
  readonly imported?: ImportResult;
  /** Present when Live refused the copy and the file is loaded from where it is: why. */
  readonly notImported?: string;
}

/** Load a sample into a Simpler. See the module comment for the order of steps. */
export async function runLoadSample(
  bridge: LiveBridge,
  args: LoadSampleArgs,
): Promise<LoadSampleResult> {
  const targets = [args.deviceId, args.trackId, args.chainId].filter((t) => t !== undefined);
  if (targets.length !== 1) {
    throw badInput(
      'Name exactly one target: deviceId (an existing Simpler), trackId or chainId (insert a new Simpler).',
      'Pass deviceId to replace the sample of a Simpler, or trackId / chainId to add one.',
    );
  }
  if (args.deviceId !== undefined && args.index !== undefined) {
    throw badInput(
      'index applies only when a new Simpler is inserted (trackId or chainId).',
      'Leave index out when you pass deviceId.',
    );
  }
  const index = args.index ?? 0;
  if (!Number.isInteger(index) || index < 0) {
    throw badInput(`Device index ${String(index)} must be a non-negative integer.`);
  }
  // Everything that can fail without Live, before the first write or file copy.
  assertAudioFilePath(args.filePath);
  bridge.checkAudioFile(args.filePath);
  if (args.deviceId !== undefined) {
    const existing = await bridge.getDeviceParams(args.deviceId);
    if (existing.type !== 'simpler') {
      throw new BridgeError(
        'WRONG_TYPE',
        `Device "${args.deviceId}" is a ${existing.type}, not a Simpler.`,
        {
          subjectId: args.deviceId,
          hint: 'Pass a Simpler (type "simpler" in live_list_devices), or a trackId or chainId to insert one.',
        },
      );
    }
  }

  if (args.trackId !== undefined) {
    const target = bridge.getTrackTarget(args.trackId);
    if (target.role !== 'track' || target.kind !== 'midi') {
      throw wrongType(
        args.trackId,
        'MIDI track',
        `A Simpler is an instrument and goes on a regular MIDI track; this is ${target.role === 'track' ? withArticle(`${target.kind} track`) : `the ${target.role} track`}.`,
      );
    }
    if (index > target.deviceCount) {
      throw badInput(
        `Device index ${String(index)} is past the end of the track, which has ${String(target.deviceCount)} device(s).`,
        `Use an index from 0 to ${String(target.deviceCount)}.`,
      );
    }
    await assertTrackHasNoInstrument(bridge, args.trackId, 'a Simpler');
  }
  if (args.chainId !== undefined) {
    const target = bridge.getChainTarget(args.chainId);
    if (target.trackRole !== 'track' || target.trackKind !== 'midi') {
      throw wrongType(
        args.chainId,
        'chain of a rack on a MIDI track',
        `A Simpler is an instrument; this chain sits on ${target.trackRole === 'track' ? withArticle(`${target.trackKind} track`) : `the ${target.trackRole} track`}.`,
      );
    }
    if (index > target.deviceCount) {
      throw badInput(
        `Device index ${String(index)} is past the end of the chain, which has ${String(target.deviceCount)} device(s).`,
        `Use an index from 0 to ${String(target.deviceCount)}.`,
      );
    }
  }

  const source = await importOrUseInPlace(bridge, args.filePath, args.importIntoProject);
  const { filePath, imported } = source;

  let deviceId = args.deviceId;
  let inserted = false;
  if (deviceId === undefined) {
    const simpler =
      args.trackId !== undefined
        ? await bridge.insertDevice(args.trackId, 'Simpler', index)
        : await bridge.insertChainDevice(args.chainId!, 'Simpler', index);
    deviceId = simpler.id;
    inserted = true;
  }
  let device: DeviceSummary;
  try {
    device = await bridge.loadSample(deviceId, filePath);
  } catch (error) {
    const refusal = isBridgeError(error)
      ? error
      : sdkRejected(error instanceof Error ? error.message : String(error));
    if (!inserted) throw refusal;
    // Best effort: take the empty Simpler this call inserted back out, and say how it went.
    let cleanup: string;
    let cleaned = true;
    try {
      await bridge.deleteDevice(deviceId);
      cleanup = `The empty Simpler this call inserted (deviceId ${deviceId}) was deleted again.`;
    } catch (cleanupError) {
      cleaned = false;
      const why = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      cleanup =
        `Removing the empty Simpler this call inserted failed (${why}); it is still on the target ` +
        `(deviceId ${deviceId}). Delete it with live_delete_device, or undo.`;
    }
    throw new BridgeError(refusal.code, refusal.message, {
      ...(cleaned ? {} : { subjectId: deviceId }),
      hint:
        `${refusal.hint} ${cleanup}` +
        `${imported === undefined ? '' : ` The file was already copied to ${imported.importedPath} and stays there.`}`,
    });
  }
  return { device, inserted, ...importReport(source) };
}
