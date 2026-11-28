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
  { scope: 'Sample', commandId: 'loophole.selection.send.sample', shape: 'sample' },
];
