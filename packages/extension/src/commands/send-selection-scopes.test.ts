import { describe, expect, it } from 'vitest';

import { SEND_SELECTION_LABEL, SEND_SELECTION_SCOPES } from './send-selection-scopes.js';

describe('Send to Loophole scopes', () => {
  it('uses the one menu label the packaging check greps for', () => {
    expect(SEND_SELECTION_LABEL).toBe('Send to Loophole');
  });

  it('covers both Arrangement selections and the Session clip-slot selection', () => {
    const scopes = SEND_SELECTION_SCOPES.map((entry) => entry.scope);
    expect(scopes).toContain('AudioTrack.ArrangementSelection');
    expect(scopes).toContain('MidiTrack.ArrangementSelection');
    expect(scopes).toContain('ClipSlotSelection');
  });

  it('covers the Drum Rack, Simpler and Sample scopes with the shapes the command expects', () => {
    const byScope = new Map(SEND_SELECTION_SCOPES.map((entry) => [entry.scope, entry]));
    expect(byScope.get('DrumRack')?.shape).toBe('device');
    expect(byScope.get('Simpler')?.shape).toBe('device');
    expect(byScope.get('Sample')?.shape).toBe('sample');
    expect(SEND_SELECTION_SCOPES).toHaveLength(12);
  });

  it('registers each scope once, with a unique loophole.* command id', () => {
    const scopes = SEND_SELECTION_SCOPES.map((entry) => entry.scope);
    const ids = SEND_SELECTION_SCOPES.map((entry) => entry.commandId);
    expect(new Set(scopes).size).toBe(scopes.length);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^loophole\.selection\.send\./);
  });

  it('does not reuse an existing Loophole command id', () => {
    const existing = ['loophole.gsd.run'];
    for (const entry of SEND_SELECTION_SCOPES) expect(existing).not.toContain(entry.commandId);
  });
});
