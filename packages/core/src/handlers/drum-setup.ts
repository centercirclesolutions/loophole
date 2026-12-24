/**
 * Handler behind `live_build_drum_setup`: a whole Drum Rack setup from one description.
 *
 * One call does what otherwise takes a dozen: a MIDI track (new, or an existing one with
 * no instrument), a Drum Rack with one pad per sample ({@link runBuildDrumKit}), built-in
 * devices after each pad's Simpler and after the rack on the track
 * ({@link runInsertChainDevice}, {@link runInsertDevice}), and then every parameter value
 * and pad level in ONE batch ({@link runBatch}).
 *
 * Order is the whole design, because the SDK has no undo and no way to know a device's
 * parameters before it exists:
 *
 *  1. Everything that needs no Live is checked first (pads, paths, device specs, values),
 *     so a malformed request changes nothing.
 *  2. The structure is built: track, kit, devices. Each step is its own write (the SDK
 *     cannot group dependent creations), so a refusal part way leaves what exists, and the
 *     error says what that is and how to remove it.
 *  3. Parameter names, labels and ranges are resolved against the devices Live actually
 *     made. A value that does not resolve is NOT written and is reported in `notWritten`
 *     with the reason; everything that resolves is written together in one transaction.
 *     The structure already exists at this point, so refusing every value for one bad
 *     name would only make the caller redo the good ones.
 *
 * The whole build runs inside one progress dialog when `withProgress` is given (the kit
 * build reports into a part of it instead of opening a second dialog, which the one-at-a-
 * time progress runner would make wait forever).
 */

import type { DeviceInfo, DeviceParamInfo } from '../dtos.js';
import { badInput, BridgeError, isBridgeError, sdkRejected, wrongType } from '../errors.js';
import type { ChainId, DeviceId, ParamId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { NO_PROGRESS, type ProgressControl } from '../progress.js';
import { isInstrumentName } from '../transforms/instruments.js';
import { dbToParamValue, isMeasuredVolumeRange, paramValueToDb } from '../transforms/loudness.js';
import { type BatchOp, runBatch } from './batch.js';
import { assertValidDrumPads, runBuildDrumKit } from './drum-kit.js';
import { assertTrackHasNoInstrument } from './instrument-guard.js';
import { valueForTarget } from './set-param.js';
import { runInsertChainDevice, runInsertDevice } from './structure.js';

/** Most devices after one pad's Simpler, or after the rack on the track. */
export const MAX_SETUP_DEVICES = 8;
/** Most parameter values on one device. */
export const MAX_SETUP_PARAMS = 64;

export interface SetupParamSpec {
  /** The parameter's name as Live reports it (case and surrounding spaces ignored). */
  readonly name: string;
  /** A number in the parameter's own (internal) range. */
  readonly value?: number | undefined;
  /** A label of a quantized parameter. */
  readonly label?: string | undefined;
}

export interface SetupDeviceSpec {
  /** A built-in Live device name, e.g. "EQ Eight". Not an instrument. */
  readonly name: string;
  readonly params?: readonly SetupParamSpec[] | undefined;
}

export interface SetupPadSpec {
  readonly note: number;
  readonly filePath: string;
  /** Devices after the pad's Simpler, in this order. */
  readonly devices?: readonly SetupDeviceSpec[] | undefined;
  /** Pad (chain) volume as a fader level in dB. */
  readonly volumeDb?: number | undefined;
  /** Pad (chain) pan in Live internal units (-1 to 1 in Live 12.4.25). */
  readonly panning?: number | undefined;
}

export interface BuildDrumSetupArgs {
  /** An existing regular MIDI track with no instrument; omitted, a new MIDI track is made. */
  readonly trackId?: TrackId | undefined;
  /** Name for the new track (only when no trackId is given). */
  readonly trackName?: string | undefined;
  readonly pads: readonly SetupPadSpec[];
  /** Devices after the Drum Rack on the track, in this order. */
  readonly trackDevices?: readonly SetupDeviceSpec[] | undefined;
  /** Default true: copy every file into the project folder and load the copies. */
  readonly importIntoProject?: boolean | undefined;
  readonly withProgress?:
    (<T>(title: string, work: (progress: ProgressControl) => Promise<T>) => Promise<T>) | undefined;
}

export interface SetupValueResult {
  readonly id: ParamId;
  readonly name: string;
  readonly value: number;
}

export interface SetupDeviceResult {
  readonly deviceId: DeviceId;
  readonly name: string;
  /** The parameters this call set, with the value Live holds after the write. */
  readonly params: readonly SetupValueResult[];
}

export interface SetupPadResult {
  readonly note: number;
  readonly chainId: ChainId;
  readonly simplerId: DeviceId;
  readonly devices: readonly SetupDeviceResult[];
  /** The pad volume after the call: internal value, and dB (null for -Infinity, or a range other than 0..1). */
  readonly volume: { readonly value: number; readonly volumeDb: number | null };
  readonly panning: number;
}

export interface SetupNotWritten {
  /** Where the value was meant to go, e.g. "pad 38 > EQ Eight" or "pad 38 volumeDb". */
  readonly target: string;
  readonly deviceId?: DeviceId;
  readonly param?: string;
  readonly reason: string;
}

export interface DrumSetupResult {
  readonly trackId: TrackId;
  readonly trackCreated: boolean;
  readonly rackId: DeviceId;
  readonly importedFiles: number;
  /** Why files were not copied, when Live refused; they are loaded from where they are. */
  readonly notImported?: string;
  readonly pads: readonly SetupPadResult[];
  readonly trackDevices: readonly SetupDeviceResult[];
  /** Values written in the one batch (parameters and pad levels). */
  readonly written: number;
  readonly notWritten: readonly SetupNotWritten[];
}

/** Case- and whitespace-insensitive parameter name key. */
function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** Check a device list without Live. `where` names it in the error, e.g. "pad 38". */
function assertValidDeviceSpecs(devices: readonly SetupDeviceSpec[], where: string): void {
  if (devices.length > MAX_SETUP_DEVICES) {
    throw badInput(
      `${where} lists ${String(devices.length)} devices; at most ${String(MAX_SETUP_DEVICES)} are allowed.`,
    );
  }
  for (const device of devices) {
    if (device.name.trim().length === 0) {
      throw badInput(`${where} has a device with an empty name.`);
    }
    if (isInstrumentName(device.name)) {
      throw badInput(
        `"${device.name}" is an instrument, and ${where} already has one: ` +
          `${where.startsWith('pad') ? "the pad's Simpler" : 'the Drum Rack'}.`,
        'List audio effects here (EQ Eight, Compressor, Saturator, Reverb and so on).',
      );
    }
    const params = device.params ?? [];
    if (params.length > MAX_SETUP_PARAMS) {
      throw badInput(
        `${where} > ${device.name} sets ${String(params.length)} parameters; at most ${String(MAX_SETUP_PARAMS)} are allowed.`,
      );
    }
    const seen = new Set<string>();
    for (const param of params) {
      const key = nameKey(param.name);
      if (key.length === 0)
        throw badInput(`${where} > ${device.name} has a parameter with no name.`);
      if (seen.has(key)) {
        throw badInput(`${where} > ${device.name} sets "${param.name}" twice.`);
      }
      seen.add(key);
      const given = [param.value !== undefined, param.label !== undefined].filter(Boolean).length;
      if (given !== 1) {
        throw badInput(
          `${where} > ${device.name} > "${param.name}" needs exactly one of value or label.`,
        );
      }
      if (param.value !== undefined && !Number.isFinite(param.value)) {
        throw badInput(
          `${where} > ${device.name} > "${param.name}" has a value that is not a finite number.`,
        );
      }
    }
  }
}

/** A progress control that reports into the part `from..to` of an outer dialog. */
function partOf(outer: ProgressControl, from: number, to: number): ProgressControl {
  return {
    isCancelled: () => outer.isCancelled(),
    update: (text, percent) =>
      outer.update(
        text,
        percent === undefined ? undefined : Math.round(from + (percent / 100) * (to - from)),
      ),
  };
}

/** Live's refusals can be plain errors; treat them as SDK_REJECTED with the original message. */
function asBridgeError(error: unknown): BridgeError {
  if (isBridgeError(error)) return error;
  return sdkRejected(error instanceof Error ? error.message : String(error));
}

/** Rethrow `error` with `context` added to its hint. */
function withContext(error: unknown, context: string): BridgeError {
  const refusal = asBridgeError(error);
  return new BridgeError(refusal.code, refusal.message, {
    ...(refusal.subjectId === undefined ? {} : { subjectId: refusal.subjectId }),
    hint: `${refusal.hint} ${context}`.trim(),
  });
}

/** The names of a device's parameters, shortened for an error reason. */
function nameList(params: readonly DeviceParamInfo[]): string {
  const shown = params.slice(0, 30).map((param) => `"${param.name}"`);
  const more = params.length > 30 ? ` and ${String(params.length - 30)} more` : '';
  return `${shown.join(', ')}${more}`;
}

/** One value to write, and where its result goes. */
interface PendingValue {
  readonly op: BatchOp;
  readonly apply: (after: {
    readonly id: ParamId;
    readonly name: string;
    readonly value: number;
  }) => void;
}

/** Build the setup. See the module comment for the order and the failure behaviour. */
export async function runBuildDrumSetup(
  bridge: LiveBridge,
  args: BuildDrumSetupArgs,
): Promise<DrumSetupResult> {
  // 1. Every check that needs no write.
  assertValidDrumPads(args.pads);
  for (const pad of args.pads) {
    assertValidDeviceSpecs(pad.devices ?? [], `pad ${String(pad.note)}`);
    if (pad.volumeDb !== undefined && !Number.isFinite(pad.volumeDb)) {
      throw badInput(`pad ${String(pad.note)} has a volumeDb that is not a finite number.`);
    }
    if (pad.panning !== undefined && !Number.isFinite(pad.panning)) {
      throw badInput(`pad ${String(pad.note)} has a panning that is not a finite number.`);
    }
  }
  assertValidDeviceSpecs(args.trackDevices ?? [], 'the track');
  if (args.trackId !== undefined && args.trackName !== undefined) {
    throw badInput(
      'trackName names a new track, so it cannot be given with trackId.',
      'Rename an existing track with live_set_track_props.',
    );
  }
  // Paths are checked here too, so a missing file never leaves a new empty track.
  for (const pad of args.pads) bridge.checkAudioFile(pad.filePath);
  if (args.trackId !== undefined) {
    // The kit build checks these as well; doing it here keeps a wrong track from opening
    // the progress dialog.
    const target = bridge.getTrackTarget(args.trackId);
    if (target.role !== 'track' || target.kind !== 'midi') {
      throw wrongType(
        args.trackId,
        'MIDI track',
        'A Drum Rack plays on a regular MIDI track. Omit trackId to build on a new one.',
      );
    }
    await assertTrackHasNoInstrument(bridge, args.trackId, 'a Drum Rack');
  }

  const build = (progress: ProgressControl): Promise<DrumSetupResult> =>
    buildChecked(bridge, args, progress);
  return args.withProgress === undefined
    ? build(NO_PROGRESS)
    : args.withProgress('Building drum setup…', build);
}

async function buildChecked(
  bridge: LiveBridge,
  args: BuildDrumSetupArgs,
  progress: ProgressControl,
): Promise<DrumSetupResult> {
  // 2a. The track.
  let trackId: TrackId;
  const trackCreated = args.trackId === undefined;
  if (args.trackId === undefined) {
    await progress.update('Creating the track…', 0);
    trackId = (await bridge.createTrack('midi')).id;
    if (args.trackName !== undefined) {
      try {
        await bridge.setTrackProps(trackId, { name: args.trackName });
      } catch (error) {
        throw withContext(
          error,
          `The new MIDI track (trackId ${trackId}) was created but not named. Delete it with live_delete_track to start over.`,
        );
      }
    }
  } else {
    trackId = args.trackId;
  }
  const startOver = trackCreated
    ? `Delete the new track (trackId ${trackId}) with live_delete_track to start over.`
    : 'Delete the Drum Rack with live_delete_device to start over.';

  // 2b. The kit, reporting into the first part of this dialog.
  const kit = await runBuildDrumKit(bridge, {
    trackId,
    pads: args.pads.map((pad) => ({ note: pad.note, filePath: pad.filePath })),
    index: 0,
    importIntoProject: args.importIntoProject,
    withProgress: (_title, work) => work(partOf(progress, 5, 60)),
  }).catch((error: unknown) => {
    throw withContext(error, trackCreated ? startOver : '');
  });

  // 2c. The devices, pad by pad in note order, then on the track after the rack.
  const specByNote = new Map(args.pads.map((pad) => [pad.note, pad]));
  const steps =
    args.pads.reduce((sum, pad) => sum + (pad.devices?.length ?? 0), 0) +
    (args.trackDevices?.length ?? 0);
  let step = 0;
  const inserted: string[] = [];
  const insert = async (
    where: string,
    name: string,
    write: () => Promise<DeviceInfo>,
  ): Promise<DeviceInfo> => {
    if (progress.isCancelled()) {
      throw new BridgeError('SDK_REJECTED', 'The progress dialog was cancelled in Live.', {
        subjectId: kit.rackId,
        hint:
          `Stopped before "${name}" on ${where}. The Drum Rack (deviceId ${kit.rackId}) and its pads are built` +
          `${inserted.length > 0 ? `, with ${inserted.join('; ')}` : ''}; no parameter was set. ${startOver}`,
      });
    }
    await progress.update(
      `Adding ${name} to ${where}…`,
      60 + Math.round((step / Math.max(steps, 1)) * 30),
    );
    step += 1;
    try {
      const device = await write();
      inserted.push(`${name} on ${where}`);
      return device;
    } catch (error) {
      throw withContext(
        error,
        `Inserting "${name}" on ${where} failed. The Drum Rack (deviceId ${kit.rackId}) and its pads are built` +
          `${inserted.length > 0 ? `, with ${inserted.join('; ')}` : ''}; no parameter was set. ${startOver}`,
      );
    }
  };

  const padDevices: {
    chainId: ChainId;
    specs: readonly SetupDeviceSpec[];
    devices: DeviceInfo[];
  }[] = [];
  for (const pad of kit.pads) {
    const specs = specByNote.get(pad.note)?.devices ?? [];
    const devices: DeviceInfo[] = [];
    for (const [position, spec] of specs.entries()) {
      devices.push(
        await insert(`pad ${String(pad.note)}`, spec.name, () =>
          runInsertChainDevice(bridge, pad.chainId, spec.name, 1 + position),
        ),
      );
    }
    padDevices.push({ chainId: pad.chainId, specs, devices });
  }
  const trackSpecs = args.trackDevices ?? [];
  const trackDeviceInfos: DeviceInfo[] = [];
  for (const [position, spec] of trackSpecs.entries()) {
    trackDeviceInfos.push(
      await insert('the track', spec.name, () =>
        runInsertDevice(bridge, trackId, spec.name, 1 + position),
      ),
    );
  }

  // 3. Resolve every value against the devices Live made; write what resolves in one batch.
  if (progress.isCancelled()) {
    throw new BridgeError('SDK_REJECTED', 'The progress dialog was cancelled in Live.', {
      subjectId: kit.rackId,
      hint:
        `Stopped before the parameter values and pad levels. The Drum Rack (deviceId ${kit.rackId}) and its pads are built` +
        `${inserted.length > 0 ? `, with ${inserted.join('; ')}` : ''}; no parameter was set. ${startOver}`,
    });
  }
  await progress.update('Setting parameters and pad levels…', 92);
  const pending: PendingValue[] = [];
  const notWritten: SetupNotWritten[] = [];

  const deviceResults = (
    where: string,
    specs: readonly SetupDeviceSpec[],
    devices: readonly DeviceInfo[],
  ): SetupDeviceResult[] =>
    devices.map((device, position) => {
      const set: SetupValueResult[] = [];
      for (const spec of specs[position]?.params ?? []) {
        const target = `${where} > ${device.name}`;
        const matches = device.parameters.filter(
          (param) => nameKey(param.name) === nameKey(spec.name),
        );
        if (matches.length !== 1) {
          notWritten.push({
            target,
            deviceId: device.id,
            param: spec.name,
            reason:
              matches.length === 0
                ? `No parameter is named "${spec.name}". This device has ${nameList(device.parameters)}.`
                : `${String(matches.length)} parameters are named "${spec.name}"; set the one you mean with live_batch using its paramId from live_get_device_params.`,
          });
          continue;
        }
        const param = matches[0]!;
        try {
          const value = valueForTarget(param, { value: spec.value, label: spec.label });
          pending.push({
            op: { op: 'set_param', paramId: param.id, value },
            apply: (after) => set.push(after),
          });
        } catch (error) {
          const refusal = asBridgeError(error);
          notWritten.push({
            target,
            deviceId: device.id,
            param: param.name,
            reason: `${refusal.message} ${refusal.hint}`.trim(),
          });
        }
      }
      return { deviceId: device.id, name: device.name, params: set };
    });

  const padResults: SetupPadResult[] = [];
  for (const [position, pad] of kit.pads.entries()) {
    const entry = padDevices[position]!;
    const where = `pad ${String(pad.note)}`;
    const devices = deviceResults(where, entry.specs, entry.devices);
    const spec = specByNote.get(pad.note);
    const mixer = await bridge.getChainMixer(pad.chainId);
    const result = {
      note: pad.note,
      chainId: pad.chainId,
      simplerId: pad.deviceId,
      devices,
      volume: { value: mixer.volume.value, volumeDb: dbOf(mixer.volume.value, mixer.volume) },
      panning: mixer.panning.value,
    };
    padResults.push(result);
    if (spec?.volumeDb !== undefined) {
      if (!isMeasuredVolumeRange(mixer.volume)) {
        notWritten.push({
          target: `${where} volumeDb`,
          reason: `volumeDb needs a volume range of 0..1; this pad's is ${String(mixer.volume.min)}..${String(mixer.volume.max)}.`,
        });
      } else {
        pending.push({
          op: {
            op: 'set_param',
            paramId: mixer.volume.id,
            value: dbToParamValue(spec.volumeDb, mixer.volume),
          },
          apply: (after) => {
            result.volume = { value: after.value, volumeDb: dbOf(after.value, mixer.volume) };
          },
        });
      }
    }
    if (spec?.panning !== undefined) {
      if (spec.panning < mixer.panning.min || spec.panning > mixer.panning.max) {
        notWritten.push({
          target: `${where} panning`,
          reason: `Pan ${String(spec.panning)} is outside this pad's range ${String(mixer.panning.min)}..${String(mixer.panning.max)}.`,
        });
      } else {
        pending.push({
          op: { op: 'set_param', paramId: mixer.panning.id, value: spec.panning },
          apply: (after) => {
            result.panning = after.value;
          },
        });
      }
    }
  }
  const trackDevices = deviceResults('the track', trackSpecs, trackDeviceInfos);

  if (pending.length > 0) {
    try {
      const batch = await runBatch(
        bridge,
        pending.map((item) => item.op),
      );
      for (const [index, item] of pending.entries()) {
        const after = batch.results[index] as
          { readonly paramId: ParamId; readonly name: string; readonly value: number } | undefined;
        if (after !== undefined)
          item.apply({ id: after.paramId, name: after.name, value: after.value });
      }
    } catch (error) {
      throw withContext(
        error,
        `The structure is built (Drum Rack deviceId ${kit.rackId}${inserted.length > 0 ? `, with ${inserted.join('; ')}` : ''}), ` +
          `but writing the ${String(pending.length)} parameter and pad values failed. Set them with live_batch, or: ${startOver}`,
      );
    }
  }
  await progress.update('Done.', 100);

  return {
    trackId,
    trackCreated,
    rackId: kit.rackId,
    importedFiles: kit.importedFiles,
    ...(kit.notImported === undefined ? {} : { notImported: kit.notImported }),
    pads: padResults,
    trackDevices,
    written: pending.length,
    notWritten,
  };
}

/** A volume value in dB on the track fader curve, rounded, or null for -Infinity. */
function dbOf(value: number, range: { readonly min: number; readonly max: number }): number | null {
  if (!isMeasuredVolumeRange(range)) return null;
  const db = paramValueToDb(value);
  return Number.isFinite(db) ? Math.round(db * 100) / 100 + 0 : null;
}
