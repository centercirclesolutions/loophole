/** The WRONG_TYPE message picks "a" or "an" by the following word. */

import { describe, expect, it } from 'vitest';

import { withArticle, wrongType } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';

describe('withArticle', () => {
  it.each([
    ['audio track', 'an audio track'],
    ['Audio clip', 'an Audio clip'],
    ['MIDI track', 'a MIDI track'],
    ['regular track', 'a regular track'],
    ['Simpler', 'a Simpler'],
    ['Drum Rack chain', 'a Drum Rack chain'],
    ['clip', 'a clip'],
    ['empty clip slot', 'an empty clip slot'],
  ])('%s -> %s', (noun, expected) => {
    expect(withArticle(noun)).toBe(expected);
  });
});

describe('wrongType', () => {
  it('says "an audio track" in the message and the hint', () => {
    const error = wrongType('lhref_trk_x', 'audio track');
    expect(error.message).toBe('Object "lhref_trk_x" is not an audio track.');
    expect(error.hint).toContain('Expected an audio track.');
  });

  it('says "a MIDI clip" for a consonant', () => {
    const error = wrongType('lhref_clip_x', 'MIDI clip');
    expect(error.message).toBe('Object "lhref_clip_x" is not a MIDI clip.');
    expect(error.hint).toContain('Expected a MIDI clip.');
  });

  it('the fake bridge raises the corrected message for an audio-only operation on a MIDI track', async () => {
    const bridge = FakeLiveBridge.seeded();
    const midi = bridge.listTracks().find((track) => track.kind === 'midi')!;
    const error = await bridge
      .analyzeTrackLoudness(midi.id, 0, 4)
      .catch((caught: unknown) => caught);
    expect(String((error as Error).message)).not.toMatch(/\ba [aeiou]/i);
    expect(String((error as Error).message)).toContain('an audio track');
  });
});
