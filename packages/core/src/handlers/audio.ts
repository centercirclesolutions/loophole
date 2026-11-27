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
import { sdkRejected, withArticle, wrongType } from '../errors.js';
import type { ClipSlotId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { assertValidAudioClipArgs } from '../transforms/audio.js';

/** What the two creation handlers return: the clip, and the import when one happened. */
export interface AudioClipCreation {
  readonly clip: ClipInfo;
  /** Present when the file was copied into the project first. */
  readonly imported?: ImportResult;
}

export interface CommonAudioArgs {
  readonly filePath: string;
  /** Default true: copy the file into the project folder first. */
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

export async function resolvePath(
  bridge: LiveBridge,
  args: CommonAudioArgs,
): Promise<{ readonly filePath: string; readonly imported?: ImportResult }> {
  if (args.importIntoProject === false) return { filePath: args.filePath };
  const imported = await bridge.importIntoProject(args.filePath);
  return { filePath: imported.importedPath, imported };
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
  const { filePath, imported } = await resolvePath(bridge, args);
  const clip = await bridge.createSessionAudioClip(
    args.slotId,
    defined<CreateSessionAudioClipArgs>({
      filePath,
      isWarped: args.isWarped,
      loopSettings: args.loopSettings,
    }),
  );
  return imported === undefined ? { clip } : { clip, imported };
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
  const { filePath, imported } = await resolvePath(bridge, args);
  const clip = await bridge.createArrangementAudioClip(
    args.trackId,
    defined<CreateAudioClipArgs>({
      filePath,
      startTime: args.startBeat,
      duration: args.lengthBeats,
      isWarped: args.isWarped,
      loopSettings: args.loopSettings,
    }),
  );
  return imported === undefined ? { clip } : { clip, imported };
}
