/**
 * Handlers behind the audio tools. They add what a single bridge call does not: the
 * optional import into the project folder before a clip is created, and the validation
 * that must happen BEFORE the import (an import cannot be undone, so a request that would
 * fail on its loop settings must not copy a file first).
 */

import type {
  ClipInfo,
  ClipLoopSettingsDTO,
  CreateAudioClipArgs,
  CreateSessionAudioClipArgs,
  ImportResult,
} from '../dtos.js';
import { isBridgeErrorOfCode, sdkRejected, withArticle, wrongType } from '../errors.js';
import type { ClipSlotId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { assertValidAudioClipArgs } from '../transforms/audio.js';

/** What the two creation handlers return: the clip, and the import when one happened. */
export interface AudioClipCreation {
  readonly clip: ClipInfo;
  /** Present when the file was copied into the project first. */
  readonly imported?: ImportResult;
  /** Present when Live refused the copy and the file is used where it is: why. */
  readonly notImported?: string;
}

/** The file to use after the import step, and what the import step did. */
export interface ImportOutcome {
  readonly filePath: string;
  readonly imported?: ImportResult;
  /** Why the file was not copied, when an import was tried and Live refused it. */
  readonly notImported?: string;
}

export interface CommonAudioArgs {
  readonly filePath: string;
  /** Absent: copy into the project folder first if Live allows it. True: insist. False: do not. */
  readonly importIntoProject?: boolean | undefined;
  readonly isWarped?: boolean | undefined;
  readonly loopSettings?: ClipLoopSettingsDTO | undefined;
}

/** Strip the keys that are undefined (exactOptionalPropertyTypes). */
export function defined<T extends object>(value: {
  readonly [K in keyof T]?: T[K] | undefined;
}): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * The import step every audio tool shares. Live 12.4.25 refuses to import a file outside
 * the few folders its Extension Host may read, while it opens the same file without
 * complaint for a clip or a Simpler. So when the caller did not ask for an import by name,
 * a refused one falls back to the file where it is and says so; `importIntoProject: true`
 * keeps the refusal an error. Only Live's refusal falls back: a bad path still throws.
 */
export async function importOrUseInPlace(
  bridge: LiveBridge,
  filePath: string,
  importIntoProject: boolean | undefined,
): Promise<ImportOutcome> {
  if (importIntoProject === false) return { filePath };
  try {
    const imported = await bridge.importIntoProject(filePath);
    return { filePath: imported.importedPath, imported };
  } catch (error) {
    if (importIntoProject === true || !isBridgeErrorOfCode(error, 'SDK_REJECTED')) throw error;
    return { filePath, notImported: error.message };
  }
}

/** The import part of a handler's result, without the keys that do not apply. */
export function importReport(outcome: ImportOutcome): Omit<ImportOutcome, 'filePath'> {
  return {
    ...(outcome.imported === undefined ? {} : { imported: outcome.imported }),
    ...(outcome.notImported === undefined ? {} : { notImported: outcome.notImported }),
  };
}

/** Create an audio clip in a Session slot, importing the file first unless told not to. */
export async function runCreateSessionAudioClip(
  bridge: LiveBridge,
  args: CommonAudioArgs & { readonly slotId: ClipSlotId },
): Promise<AudioClipCreation> {
  assertValidAudioClipArgs(args);
  // Everything that can fail without a write, before the file is copied (the copy is the
  // one step undo cannot remove).
  bridge.checkAudioFile(args.filePath);
  const target = bridge.getSlotTarget(args.slotId);
  if (target.trackKind !== 'audio') {
    throw wrongType(args.slotId, 'audio track clip slot');
  }
  if (target.occupied) {
    throw sdkRejected(
      `Clip slot "${args.slotId}" is already occupied.`,
      'Pick an empty slot (kind "empty" in live_list_clips) or clear it first.',
    );
  }
  const source = await importOrUseInPlace(bridge, args.filePath, args.importIntoProject);
  const clip = await bridge.createSessionAudioClip(
    args.slotId,
    defined<CreateSessionAudioClipArgs>({
      filePath: source.filePath,
      isWarped: args.isWarped,
      loopSettings: args.loopSettings,
    }),
  );
  return { clip, ...importReport(source) };
}

/** Create an audio clip on the Arrangement timeline, importing the file first unless told not to. */
export async function runCreateArrangementAudioClip(
  bridge: LiveBridge,
  args: CommonAudioArgs & {
    readonly trackId: TrackId;
    readonly startBeat: number;
    readonly lengthBeats?: number | undefined;
  },
): Promise<AudioClipCreation> {
  assertValidAudioClipArgs({
    filePath: args.filePath,
    startTime: args.startBeat,
    duration: args.lengthBeats,
    isWarped: args.isWarped,
    loopSettings: args.loopSettings,
  });
  bridge.checkAudioFile(args.filePath);
  const target = bridge.getTrackTarget(args.trackId);
  if (target.role !== 'track' || target.kind !== 'audio') {
    throw wrongType(
      args.trackId,
      'audio track',
      `An audio clip goes on a regular audio track; this is ${target.role === 'track' ? withArticle(`${target.kind} track`) : `the ${target.role} track`}.`,
    );
  }
  const source = await importOrUseInPlace(bridge, args.filePath, args.importIntoProject);
  const clip = await bridge.createArrangementAudioClip(
    args.trackId,
    defined<CreateAudioClipArgs>({
      filePath: source.filePath,
      startTime: args.startBeat,
      duration: args.lengthBeats,
      isWarped: args.isWarped,
      loopSettings: args.loopSettings,
    }),
  );
  return { clip, ...importReport(source) };
}
