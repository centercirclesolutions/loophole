import { describe, expect, it } from 'vitest';

import {
  describeContextArgument,
  SEND_SELECTION_LABEL,
  SEND_SELECTION_SCOPES,
} from './send-selection-scopes.js';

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

  it('covers the Drum Rack and Simpler scopes with the shape the command expects', () => {
    const byScope = new Map(SEND_SELECTION_SCOPES.map((entry) => [entry.scope, entry]));
    expect(byScope.get('DrumRack')?.shape).toBe('device');
    expect(byScope.get('Simpler')?.shape).toBe('device');
    expect(SEND_SELECTION_SCOPES).toHaveLength(11);
  });

  it('does not register the Sample scope, because Live 12.4.25b2 passes an empty handle for it', () => {
    expect(SEND_SELECTION_SCOPES.map((entry) => entry.scope)).not.toContain('Sample');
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

describe('describeContextArgument', () => {
  it('writes a handle with a bigint id as text', () => {
    expect(describeContextArgument({ id: 1234567890123n })).toBe(
      'Object with keys [id], id bigint 1234567890123',
    );
  });

  it('names the class and lists every own key', () => {
    class Weird {
      id = 7;
      extra = true;
    }
    expect(describeContextArgument(new Weird())).toBe('Weird with keys [id, extra], id number 7');
  });

  it('says when an object has no id', () => {
    expect(describeContextArgument({ selected: [] })).toBe('Object with keys [selected], no id');
  });

  it('describes values that are not objects without echoing strings', () => {
    expect(describeContextArgument(null)).toBe('null');
    expect(describeContextArgument(undefined)).toBe('undefined');
    expect(describeContextArgument([1, 2])).toBe('array of 2');
    expect(describeContextArgument('C:\\secret\\path.wav')).toBe('string of length 18');
    expect(describeContextArgument(42n)).toBe('bigint 42');
    expect(describeContextArgument(3)).toBe('number 3');
  });

  it('copes with an object that has no prototype', () => {
    const bare = Object.assign(Object.create(null) as object, { id: 5n });
    expect(describeContextArgument(bare)).toBe('object with keys [id], id bigint 5');
  });
});
