/** Clip properties: the core validator, the write path, and the fake's contract. */

import { describe, expect, it } from 'vitest';

import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import { assertValidClipProps, MAX_CLIP_COLOR, runSetClipProps } from '../handlers/clip-props.js';
import type { ClipId } from '../ids.js';

function clipOn(
  bridge: FakeLiveBridge,
  track: string,
  location: 'session' | 'arrangement',
): ClipId {
  const t = bridge.listTracks().find((x) => x.name === track)!;
  const entry = bridge.listClips(t.id).find((c) => c.location === location && c.kind !== 'empty')!;
  return entry.id as ClipId;
}

describe('assertValidClipProps', () => {
  it('accepts the full range of colors and each flag', () => {
    expect(() => assertValidClipProps({ color: 0 })).not.toThrow();
    expect(() => assertValidClipProps({ color: MAX_CLIP_COLOR })).not.toThrow();
    expect(() => assertValidClipProps({ muted: false, looping: true, name: 'x' })).not.toThrow();
  });

  it('rejects colors just outside 0..0xFFFFFF and non-integers', () => {
    // Mutation guard: a range check off by one (<= MAX+1, or no upper bound) fails here.
    for (const color of [-1, MAX_CLIP_COLOR + 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => assertValidClipProps({ color })).toThrowError(/color/);
    }
  });

  it('rejects an empty patch and an empty name, with BAD_INPUT', () => {
    for (const props of [{}, { name: '' }]) {
      expect(() => assertValidClipProps(props)).toThrow();
      try {
        assertValidClipProps(props);
      } catch (error) {
        expect(isBridgeErrorOfCode(error, 'BAD_INPUT')).toBe(true);
      }
    }
  });

  it('rejects a non-boolean flag that slipped past the type system', () => {
    expect(() => assertValidClipProps({ muted: 'yes' as unknown as boolean })).toThrow(/muted/);
    expect(() => assertValidClipProps({ looping: 1 as unknown as boolean })).toThrow(/looping/);
  });
});

describe('runSetClipProps against the fake', () => {
  it('writes muted and looping on a MIDI clip and reads them back through getClip', async () => {
    const bridge = FakeLiveBridge.seeded();
    const clip = clipOn(bridge, 'Bass', 'arrangement'); // looping false, muted false
    const after = await runSetClipProps(bridge, clip, { muted: true, looping: true });
    expect(after.muted).toBe(true);
    expect(after.looping).toBe(true);
    const read = bridge.getClip(clip);
    expect(read.muted).toBe(true);
    expect(read.looping).toBe(true);
    // Mutation guard: a key swap (muted written into looping) would flip one of these.
    await runSetClipProps(bridge, clip, { muted: false });
    expect(bridge.getClip(clip)).toMatchObject({ muted: false, looping: true });
  });

  it('writes nothing, and charges no undo step, for an invalid patch', async () => {
    const bridge = FakeLiveBridge.seeded();
    const clip = clipOn(bridge, 'Bass', 'session');
    const before = bridge.getClip(clip);
    await expect(runSetClipProps(bridge, clip, { name: 'x', color: 0x1000000 })).rejects.toThrow();
    await expect(runSetClipProps(bridge, clip, {})).rejects.toThrow();
    expect(bridge.getClip(clip)).toEqual(before);
    expect(bridge.transactionCount).toBe(0);
  });

  it('writes every given key in one call (the fake counts one undo step per key; Live is unverified)', async () => {
    const bridge = FakeLiveBridge.seeded();
    const clip = clipOn(bridge, 'Bass', 'session');
    const after = await runSetClipProps(bridge, clip, {
      name: 'A',
      color: 5,
      muted: true,
      looping: false,
    });
    expect(after).toMatchObject({ name: 'A', color: 5, muted: true, looping: false });
    // Not an assertion about Live: see the smoke checklist for the real count.
    expect(bridge.transactionCount).toBe(4);
  });
});

describe('fake contract: looping on an unwarped audio clip turns warping on (SDK rule)', () => {
  it('sets warping true, and leaves a warped clip and MIDI clips alone', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vox = clipOn(bridge, 'Vocals', 'arrangement'); // audio, unwarped, not looping
    expect(bridge.getClip(vox)).toMatchObject({ kind: 'audio', warping: false, looping: false });
    const after = await runSetClipProps(bridge, vox, { looping: true });
    // Mutation guard: if the fake (or an adapter port) forgets the rule this stays false.
    expect(after.warping).toBe(true);
    // Turning looping off does not unwarp.
    const off = await runSetClipProps(bridge, vox, { looping: false });
    expect(off).toMatchObject({ looping: false, warping: true });
    // MIDI clips carry no warp fields.
    const midi = bridge.getClip(clipOn(bridge, 'Bass', 'arrangement'));
    expect('warping' in midi).toBe(false);
  });

  it('does not enable warping when looping is merely written false or untouched', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vox = clipOn(bridge, 'Vocals', 'arrangement');
    const after = await runSetClipProps(bridge, vox, { looping: false, name: 'Vox' });
    expect(after.warping).toBe(false);
  });
});
