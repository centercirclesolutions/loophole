/**
 * Validation and the write path for clip properties (`live_set_clip_props`, and the
 * `set_clip_props` batch op). The bridge methods repeat the range check as a backstop;
 * this is the one definition of what a clip property patch may contain.
 */

import type { ClipInfo, ClipPropsPatch } from '../dtos.js';
import { badInput } from '../errors.js';
import type { ClipId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';

/** Largest Live clip color the port accepts (0xRRGGBB). */
export const MAX_CLIP_COLOR = 0xffffff;

/**
 * Check a clip property patch: at least one key, a non-empty name, an integer color in
 * 0..0xFFFFFF, and booleans for the flags. Pure; throws `BAD_INPUT`.
 */
export function assertValidClipProps(props: ClipPropsPatch): void {
  const keys = Object.keys(props);
  if (keys.length === 0) throw badInput('Provide at least one clip property.');
  if (props.name !== undefined && (typeof props.name !== 'string' || props.name.length === 0)) {
    throw badInput('Clip name must be a non-empty string.');
  }
  if (
    props.color !== undefined &&
    (!Number.isInteger(props.color) || props.color < 0 || props.color > MAX_CLIP_COLOR)
  ) {
    throw badInput(`Clip color ${String(props.color)} must be an integer in 0..16777215.`);
  }
  for (const flag of ['muted', 'looping'] as const) {
    if (props[flag] !== undefined && typeof props[flag] !== 'boolean') {
      throw badInput(`Clip ${flag} must be true or false.`);
    }
  }
}

/** Validate, then write. A rejected patch commits no undo step. */
export async function runSetClipProps(
  bridge: LiveBridge,
  clipId: ClipId,
  props: ClipPropsPatch,
): Promise<ClipInfo> {
  assertValidClipProps(props);
  return await bridge.setClipProps(clipId, props);
}
