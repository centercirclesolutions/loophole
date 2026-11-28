/**
 * The context-menu scopes "Send to Loophole" is registered on, and the command id for
 * each. SDK-free so a test can pin the table; the command module that uses it imports the
 * SDK. One command id per scope means the handler knows what it was given without
 * guessing from the argument's shape.
 */

import type { SelectionMenuScope } from '@othmanadi/loophole-core';

/** The menu label. A test pins it, and the packaging script greps the built .ablx for it. */
export const SEND_SELECTION_LABEL = 'Send to Loophole';

/** What the scope's command receives, which decides how it is recorded. */
export type SendSelectionShape =
  | 'arrangement-selection'
  | 'clip-slot-selection'
  | 'clip-slot'
  | 'track'
  | 'clip'
  | 'scene'
  | 'device'
  | 'sample';

export interface SendSelectionScope {
  readonly scope: SelectionMenuScope;
  readonly commandId: string;
  readonly shape: SendSelectionShape;
}

export const SEND_SELECTION_SCOPES: readonly SendSelectionScope[] = [
  {
    scope: 'AudioTrack.ArrangementSelection',
    commandId: 'loophole.selection.send.arrangement.audio',
    shape: 'arrangement-selection',
  },
  {
    scope: 'MidiTrack.ArrangementSelection',
    commandId: 'loophole.selection.send.arrangement.midi',
    shape: 'arrangement-selection',
  },
  {
    scope: 'ClipSlotSelection',
    commandId: 'loophole.selection.send.clip-slots',
    shape: 'clip-slot-selection',
  },
  { scope: 'ClipSlot', commandId: 'loophole.selection.send.clip-slot', shape: 'clip-slot' },
  { scope: 'AudioTrack', commandId: 'loophole.selection.send.track.audio', shape: 'track' },
  { scope: 'MidiTrack', commandId: 'loophole.selection.send.track.midi', shape: 'track' },
  { scope: 'AudioClip', commandId: 'loophole.selection.send.clip.audio', shape: 'clip' },
  { scope: 'MidiClip', commandId: 'loophole.selection.send.clip.midi', shape: 'clip' },
  { scope: 'Scene', commandId: 'loophole.selection.send.scene', shape: 'scene' },
  { scope: 'DrumRack', commandId: 'loophole.selection.send.device.drum-rack', shape: 'device' },
  { scope: 'Simpler', commandId: 'loophole.selection.send.device.simpler', shape: 'device' },
  // Not registered: the "Sample" scope (a sample's waveform in Simpler). Live 12.4.25b2
  // passes a handle with id 0 for it, so the click cannot say which sample it was. Proven
  // 2026-11-27 on every variation tried; the Simpler scope on the same device works. To
  // turn it back on once Live passes a real handle:
  // { scope: 'Sample', commandId: 'loophole.selection.send.sample', shape: 'sample' },
];

/**
 * A short, log-safe description of a context-menu command's argument: what it is, its own
 * keys and its `id` when it has one. A `bigint` id is written as text because
 * `JSON.stringify` throws on `bigint`, and a string is described by length, never echoed.
 * Used to record what Live passed when the SDK could not resolve a scope's argument.
 */
export function describeContextArgument(arg: unknown): string {
  if (arg === null) return 'null';
  if (arg === undefined) return 'undefined';
  if (Array.isArray(arg)) return `array of ${String(arg.length)}`;
  if (typeof arg === 'string') return `string of length ${String(arg.length)}`;
  const scalar = describeScalar(arg);
  if (scalar !== null) return scalar;
  if (typeof arg !== 'object') return typeof arg;
  const keys = Object.keys(arg);
  const id = (arg as { id?: unknown }).id;
  const idText = id === undefined ? 'no id' : `id ${describeScalar(id) ?? typeof id}`;
  const kind = (arg as { constructor?: { name?: unknown } }).constructor?.name;
  const name = typeof kind === 'string' && kind !== '' ? kind : 'object';
  return `${name} with keys [${keys.join(', ')}], ${idText}`;
}

/** `"<type> <value>"` for a bigint, number or boolean, else `null`. */
function describeScalar(value: unknown): string | null {
  if (typeof value === 'bigint' || typeof value === 'number' || typeof value === 'boolean') {
    return `${typeof value} ${value.toString()}`;
  }
  return null;
}
