/**
 * Handler behind `live_load_sample`: load an audio file into a Simpler, either an existing
 * one or one inserted first. The steps that cannot be undone (the file import) and the
 * ones that change the Set are ordered so every check that can fail without Live runs
 * before the first of them.
 */

import type { DeviceSummary, ImportResult } from '../dtos.js';
import { badInput, BridgeError, isBridgeError, sdkRejected } from '../errors.js';
import type { ChainId, DeviceId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { assertAudioFilePath } from '../transforms/audio.js';

export interface LoadSampleArgs {
  readonly filePath: string;
  /** Default true: copy the file into the project folder and load the copy. */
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

  let imported: ImportResult | undefined;
  let filePath = args.filePath;
  if (args.importIntoProject !== false) {
    imported = await bridge.importIntoProject(args.filePath);
    filePath = imported.importedPath;
  }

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
    throw new BridgeError(refusal.code, refusal.message, {
      subjectId: deviceId,
      hint:
        `${refusal.hint} An empty Simpler was inserted (deviceId ${deviceId}) and left in place` +
        `${imported === undefined ? '' : `; the file was already copied to ${imported.importedPath}`}. ` +
        'Delete the Simpler with live_delete_device, or undo.',
    });
  }
  return { device, inserted, ...(imported === undefined ? {} : { imported }) };
}
