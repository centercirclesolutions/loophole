/**
 * "Send to Loophole": the context-menu action that hands the user's selection to the MCP
 * tool `live_get_last_selection`.
 *
 * The SDK has no getter for the current selection, but a context-menu command receives the
 * selection it was invoked on. Each registered scope maps its argument to opaque session
 * references and stores them in the bridge's in-memory {@link SelectionStore}. Nothing is
 * written to Live (only reference lookups), so a click is not an undo step. There is no
 * non-modal notification in the SDK (only modal and progress dialogs), so the click shows
 * nothing and logs one line to stderr (`ExtensionHost.txt`).
 */

import type {
  ArrangementSelection,
  ClipSlotSelection,
  ExtensionContext,
  Handle,
} from '@ableton-extensions/sdk';
import type { LiveBridge, SelectionRecordInput } from '@othmanadi/loophole-core';

import {
  arrangementSelectionToLanes,
  clipIdFromHandle,
  clipSlotIdsFromHandles,
  deviceIdFromHandle,
  sceneIdFromHandle,
  simplerIdFromSampleHandle,
  trackIdFromHandle,
} from '../adapter/selection.js';
import { ReferenceService } from '../adapter/reference-service.js';
import type { V } from '../adapter/resolver.js';
import {
  describeContextArgument,
  SEND_SELECTION_LABEL,
  SEND_SELECTION_SCOPES,
  type SendSelectionScope,
} from './send-selection-scopes.js';
import { runCommand } from './support.js';

/** Register one command and one context-menu action per scope in {@link SEND_SELECTION_SCOPES}. */
export function register(
  api: ExtensionContext<V>,
  bridge: LiveBridge,
  references: ReferenceService,
): void {
  for (const entry of SEND_SELECTION_SCOPES) {
    api.commands.registerCommand(entry.commandId, (...args: unknown[]) => {
      void runCommand(SEND_SELECTION_LABEL, () => {
        send(api, bridge, references, entry, args[0]);
        return Promise.resolve();
      });
    });
    void api.ui.registerContextMenuAction(entry.scope, SEND_SELECTION_LABEL, entry.commandId);
  }
}

function send(
  api: ExtensionContext<V>,
  bridge: LiveBridge,
  references: ReferenceService,
  entry: SendSelectionScope,
  arg: unknown,
): void {
  const input = toRecord(api, references, entry, arg);
  if (input === null) {
    console.error(`[loophole] Send to Loophole: could not locate the ${entry.scope} in the Set.`);
    return;
  }
  const stored = bridge.recordSelection(input);
  console.error(
    `[loophole] Send to Loophole: stored ${entry.scope} selection #${String(stored.sequence)}.`,
  );
}

function toRecord(
  api: ExtensionContext<V>,
  references: ReferenceService,
  entry: SendSelectionScope,
  arg: unknown,
): SelectionRecordInput | null {
  const menuScope = entry.scope;
  switch (entry.shape) {
    case 'arrangement-selection': {
      const selection = arg as ArrangementSelection;
      const { lanes, unmapped } = arrangementSelectionToLanes(api, references, selection);
      return {
        kind: 'arrangement',
        menuScope,
        startBeat: selection.time_selection_start,
        endBeat: selection.time_selection_end,
        lanes,
        unmappedLanes: unmapped,
      };
    }
    case 'clip-slot-selection': {
      const { slotIds, unmapped } = clipSlotIdsFromHandles(
        api,
        references,
        (arg as ClipSlotSelection).selected_clip_slots,
      );
      return { kind: 'clip-slots', menuScope, slotIds, unmappedSlots: unmapped };
    }
    case 'clip-slot': {
      const { slotIds, unmapped } = clipSlotIdsFromHandles(api, references, [arg as Handle]);
      return slotIds.length === 0
        ? null
        : { kind: 'clip-slots', menuScope, slotIds, unmappedSlots: unmapped };
    }
    case 'track': {
      const trackId = trackIdFromHandle(api, references, arg as Handle);
      return trackId === null ? null : { kind: 'track', menuScope, trackId };
    }
    case 'clip': {
      const clipId = clipIdFromHandle(api, references, arg as Handle);
      return clipId === null ? null : { kind: 'clip', menuScope, clipId };
    }
    case 'scene': {
      const sceneId = sceneIdFromHandle(api, references, arg as Handle);
      return sceneId === null ? null : { kind: 'scene', menuScope, sceneId };
    }
    case 'device': {
      const deviceId = deviceIdFromHandle(api, references, arg as Handle);
      return deviceId === null ? null : { kind: 'device', menuScope, deviceId };
    }
    case 'sample': {
      const found = simplerIdFromSampleHandle(api, references, arg as Handle);
      if (found.resolveError !== null || found.deviceId === null) {
        // Live 12.4.25b2 passed handles the SDK could not resolve for this scope; record
        // what arrived and how (or whether) it was matched, for the E2E check and a report.
        console.error(
          `[loophole] Send to Loophole (Sample): argument ${describeContextArgument(arg)}; ` +
            `SDK resolve: ${found.resolveError ?? 'ok'}; matched by: ${found.via ?? 'nothing'}.`,
        );
      }
      return found.deviceId === null
        ? null
        : { kind: 'sample', menuScope, deviceId: found.deviceId };
    }
  }
}
