/** The progress dialog around the slow tools, over the MCP wire, against the fake bridge. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { callTool, connect, resultCode, type Connected } from './harness.js';

describe('progress dialog around slow tools', () => {
  let live: FakeLiveBridge;
  let conn: Connected;

  const track = (name: string): string =>
    live.getSongOverview().tracks.find((t) => t.name === name)!.id;
  const pads = [
    { note: 36, filePath: 'C:\\Kit\\kick.wav' },
    { note: 38, filePath: 'C:\\Kit\\snare.wav' },
    { note: 42, filePath: 'C:\\Kit\\hat.wav' },
  ];

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
  });
  afterEach(async () => {
    await conn.close();
  });

  describe('live_render_track', () => {
    it('renders inside one dialog, which closes, and changes nothing in the Set', async () => {
      const res = await callTool(conn.client, 'live_render_track', {
        trackId: track('Vocals'),
        startBeat: 0,
        endBeat: 8,
      });
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent).toMatchObject({ track: 'Vocals' });
      expect(live.progressDialogs).toHaveLength(1);
      expect(live.progressDialogs[0]).toMatchObject({ title: 'Rendering track…', closed: true });
      expect(live.progressDialogs[0]!.updates[0]!.text).toContain('Vocals');
      expect(live.transactionCount).toBe(0);
    });

    it('opens no dialog for a MIDI track, a return track or a stale track', async () => {
      const midi = await callTool(conn.client, 'live_render_track', {
        trackId: track('Bass'),
        startBeat: 0,
        endBeat: 8,
      });
      expect(resultCode(midi)).toBe('WRONG_TYPE');
      const ret = await callTool(conn.client, 'live_render_track', {
        trackId: live.getSongOverview().returnTracks[0]!.id,
        startBeat: 0,
        endBeat: 8,
      });
      expect(resultCode(ret)).toBe('WRONG_TYPE');
      const id = track('Vocals');
      await live.deleteTrack(id as never);
      const stale = await callTool(conn.client, 'live_render_track', {
        trackId: id,
        startBeat: 0,
        endBeat: 8,
      });
      expect(resultCode(stale)).toBe('STALE_REFERENCE');
      expect(live.progressDialogs).toHaveLength(0);
    });

    it('still renders when the host cannot show the dialog', async () => {
      live.setProgressDialogMode('unavailable');
      const res = await callTool(conn.client, 'live_render_track', {
        trackId: track('Vocals'),
        startBeat: 0,
        endBeat: 8,
      });
      expect(res.isError).not.toBe(true);
      expect(live.progressDialogs).toHaveLength(0);
    });

    it('is not undone by a dialog that fails while closing', async () => {
      live.setProgressDialogMode('fail-on-close');
      const res = await callTool(conn.client, 'live_render_track', {
        trackId: track('Vocals'),
        startBeat: 0,
        endBeat: 8,
      });
      expect(res.isError).not.toBe(true);
    });

    it('says nothing was done when the user closes the dialog before it starts', async () => {
      live.setProgressDialogMode('cancelled-before-start');
      const res = await callTool(conn.client, 'live_render_track', {
        trackId: track('Vocals'),
        startBeat: 0,
        endBeat: 8,
      });
      expect(resultCode(res)).toBe('SDK_REJECTED');
      expect(JSON.stringify(res.content)).toContain('nothing was done');
    });

    it('two renders at once open one dialog at a time', async () => {
      const call = () =>
        callTool(conn.client, 'live_render_track', {
          trackId: track('Vocals'),
          startBeat: 0,
          endBeat: 8,
        });
      const [a, b] = await Promise.all([call(), call()]);
      expect(a.isError).not.toBe(true);
      expect(b.isError).not.toBe(true);
      expect(live.progressDialogs).toHaveLength(2);
      expect(live.mostConcurrentProgressDialogs).toBe(1);
    });
  });

  describe('live_analyze_track_loudness', () => {
    it('measures inside a dialog', async () => {
      const res = await callTool(conn.client, 'live_analyze_track_loudness', {
        trackId: track('Vocals'),
        startBeat: 0,
        endBeat: 4,
      });
      expect(res.isError).not.toBe(true);
      expect(live.progressDialogs).toHaveLength(1);
      expect(live.progressDialogs[0]).toMatchObject({
        title: 'Measuring loudness…',
        closed: true,
      });
      expect(live.deletedRenderPaths).toHaveLength(1);
    });

    it('opens no dialog for a track it refuses', async () => {
      const res = await callTool(conn.client, 'live_analyze_track_loudness', {
        trackId: track('Bass'),
        startBeat: 0,
        endBeat: 4,
      });
      expect(resultCode(res)).toBe('WRONG_TYPE');
      expect(live.progressDialogs).toHaveLength(0);
    });
  });

  describe('live_build_drum_kit', () => {
    it('shows the pad being built and closes the dialog when the kit is done', async () => {
      const res = await callTool(conn.client, 'live_build_drum_kit', {
        trackId: track('Bass'),
        pads,
      });
      expect(res.isError).not.toBe(true);
      expect(live.progressDialogs).toHaveLength(1);
      const dialog = live.progressDialogs[0]!;
      expect(dialog).toMatchObject({ title: 'Building drum kit…', closed: true, cancelled: false });
      const texts = dialog.updates.map((update) => update.text);
      expect(texts.some((text) => text.startsWith('Copying sample 1 of 3'))).toBe(true);
      expect(texts).toContain('Inserting the Drum Rack…');
      expect(texts.at(-1)).toBe('Building pad 3 of 3 (note 42)…');
      const percents = dialog.updates.map((update) => update.percent ?? 0);
      expect([...percents].sort((a, b) => a - b)).toEqual(percents);
      expect(Math.max(...percents)).toBeLessThanOrEqual(100);
    });

    it('opens no dialog for a request it would refuse, and copies nothing', async () => {
      const cases: Record<string, unknown>[] = [
        { trackId: track('Vocals'), pads },
        { trackId: track('Bass'), pads: [{ note: 36, filePath: 'kick.wav' }] },
        { trackId: track('Bass'), pads: [pads[0], pads[0]] },
        { trackId: track('Drums'), pads },
      ];
      for (const args of cases) {
        const res = await callTool(conn.client, 'live_build_drum_kit', args);
        expect(res.isError, JSON.stringify(args)).toBe(true);
      }
      expect(live.progressDialogs).toHaveLength(0);
      expect(live.transactionCount).toBe(0);
    });

    it('stops between pads when the user cancels, leaving the rack and the pads built so far', async () => {
      // Updates: copy x3, insert rack, then one per pad. Cancel after the second pad update.
      live.cancelProgressAfterUpdates(6);
      const bass = track('Bass');
      const res = await callTool(conn.client, 'live_build_drum_kit', { trackId: bass, pads });
      expect(resultCode(res)).toBe('SDK_REJECTED');
      const text = JSON.stringify(res.content) + JSON.stringify(res.structuredContent);
      expect(text).toContain('cancelled');
      expect(text).toContain('2 pad(s) were completed');
      expect(text).toContain('live_delete_device');
      const rack = live.listDevices(bass as never, { includeChains: true })[0]!;
      expect(rack.chains).toHaveLength(2);
      expect(live.progressDialogs[0]).toMatchObject({ cancelled: true, closed: true });
    });

    it('stops before the rack when the user cancels during the copies', async () => {
      live.cancelProgressAfterUpdates(1);
      const bass = track('Bass');
      const res = await callTool(conn.client, 'live_build_drum_kit', { trackId: bass, pads });
      expect(resultCode(res)).toBe('SDK_REJECTED');
      expect(JSON.stringify(res.content)).toContain('No Drum Rack was inserted');
      expect(live.listDevices(bass as never)).toHaveLength(0);
    });

    it('builds the kit without a dialog when the host cannot show one', async () => {
      live.setProgressDialogMode('unavailable');
      const bass = track('Bass');
      const res = await callTool(conn.client, 'live_build_drum_kit', { trackId: bass, pads });
      expect(res.isError).not.toBe(true);
      expect(live.listDevices(bass as never, { includeChains: true })[0]!.chains).toHaveLength(3);
    });

    it('a Live failure part way still reports the pad it stopped at, and closes the dialog', async () => {
      live.markFileUnloadable('C:\\Kit\\snare.wav');
      const res = await callTool(conn.client, 'live_build_drum_kit', {
        trackId: track('Bass'),
        pads,
        importIntoProject: false,
      });
      expect(resultCode(res)).toBe('SDK_REJECTED');
      expect(JSON.stringify(res.content)).toContain('note 38');
      expect(live.progressDialogs[0]!.closed).toBe(true);
    });
  });

  it('a progress dialog cannot open inside a transaction', async () => {
    await expect(
      live.transaction(() => live.withProgress('x', () => Promise.resolve(1))),
    ).rejects.toThrow(/cannot be opened inside a transaction/);
    expect(live.progressDialogs).toHaveLength(0);
  });
});
