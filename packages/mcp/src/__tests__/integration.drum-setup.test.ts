/** live_build_drum_setup: a whole kit with devices, values and pad levels, over the MCP wire. */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  resultText,
  type Connected,
} from './harness.js';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

interface SetupData {
  trackId: string;
  trackCreated: boolean;
  rackId: string;
  pads: {
    note: number;
    chainId: string;
    devices: { deviceId: string; name: string; params: { name: string; value: number }[] }[];
    volume: { value: number; volumeDb: number | null };
    panning: number;
  }[];
  trackDevices: { name: string; params: { name: string; value: number }[] }[];
  written: number;
  notWritten: { target: string; param?: string; reason: string }[];
}

/** "Kick, snare and hat; a compressor on the kick, EQ and a high-pass filter on the snare, the hat 3 dB down and a little right, reverb on the whole kit." */
const SETUP = {
  trackName: 'Drums 2',
  importIntoProject: false,
  pads: [
    { note: 42, filePath: 'C:\\Kit\\hat.wav', volumeDb: -3, panning: 0.2 },
    {
      note: 36,
      filePath: 'C:\\Kit\\kick.wav',
      devices: [{ name: 'Compressor', params: [{ name: 'threshold', value: -20 }] }],
    },
    {
      note: 38,
      filePath: 'C:\\Kit\\snare.wav',
      devices: [
        { name: 'EQ Eight', params: [{ name: '1 Frequency A', value: 200 }] },
        {
          name: 'Auto Filter',
          params: [
            { name: 'Filter Type', label: 'highpass' },
            { name: 'Frequency', value: 500 },
          ],
        },
      ],
    },
  ],
  trackDevices: [{ name: 'Reverb', params: [{ name: 'Dry/Wet', value: 0.2 }] }],
};

describe('live_build_drum_setup', () => {
  it('builds the described setup on a new named track and writes every value in one batch', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const tracksBefore = live.listTracks().length;
    const res = await callTool(conn.client, 'live_build_drum_setup', SETUP);
    assertNoForbiddenShapes(res);
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as unknown as SetupData;
    expect(data.trackCreated).toBe(true);
    expect(data.notWritten).toEqual([]);
    expect(data.written).toBe(7);
    expect(live.listTracks()).toHaveLength(tracksBefore + 1);
    expect(live.listTracks().find((t) => t.id === data.trackId)?.name).toBe('Drums 2');

    // Pads in note order, each with its devices after the Simpler.
    expect(data.pads.map((pad) => pad.note)).toEqual([36, 38, 42]);
    const listed = live.listDevices(data.trackId as never, { includeChains: true });
    expect(listed.map((device) => device.name)).toEqual(['Drum Rack', 'Reverb']);
    expect(listed[0]!.chains!.map((chain) => chain.devices.map((device) => device.name))).toEqual([
      ['Simpler', 'Compressor'],
      ['Simpler', 'EQ Eight', 'Auto Filter'],
      ['Simpler'],
    ]);

    // Values, by name (case ignored) and label, as Live holds them after the write.
    expect(data.pads[0]!.devices[0]!.params).toEqual([
      expect.objectContaining({ name: 'Threshold', value: -20 }),
    ]);
    expect(data.pads[1]!.devices[1]!.params).toEqual([
      expect.objectContaining({ name: 'Filter Type', value: 1 }),
      expect.objectContaining({ name: 'Frequency', value: 500 }),
    ]);
    expect(data.trackDevices[0]!.params).toEqual([
      expect.objectContaining({ name: 'Dry/Wet', value: 0.2 }),
    ]);
    const hat = data.pads[2]!;
    expect(hat.volume.volumeDb).toBe(-3);
    expect(hat.volume.value).toBeCloseTo(0.775, 6);
    expect(hat.panning).toBe(0.2);
    expect(data.pads[0]!.volume).toEqual({ value: 0.85, volumeDb: 0 });
    const hatMixer = await live.getChainMixer(hat.chainId as never);
    expect(hatMixer.volume.value).toBeCloseTo(0.775, 6);
    expect(resultText(res)).not.toMatch(/NOT written/);
  });

  it('writes the values that resolve and lists the ones that do not, with the reason', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_build_drum_setup', {
      importIntoProject: false,
      pads: [
        {
          note: 36,
          filePath: 'C:\\Kit\\kick.wav',
          devices: [
            {
              name: 'Compressor',
              params: [
                { name: 'Threshold', value: -6 },
                { name: 'Ratio', value: 4 },
              ],
            },
            { name: 'Auto Filter', params: [{ name: 'Filter Type', label: 'Comb' }] },
          ],
          panning: 3,
        },
      ],
      trackDevices: [{ name: 'Utility', params: [{ name: 'Gain', value: 99 }] }],
    });
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as unknown as SetupData;
    expect(data.written).toBe(1);
    expect(data.pads[0]!.devices[0]!.params).toEqual([
      expect.objectContaining({ name: 'Threshold', value: -6 }),
    ]);
    expect(data.notWritten.map((item) => [item.target, item.param])).toEqual([
      ['pad 36 > Compressor', 'Ratio'],
      ['pad 36 > Auto Filter', 'Filter Type'],
      ['pad 36 panning', undefined],
      ['the track > Utility', 'Gain'],
    ]);
    const reasons = data.notWritten.map((item) => item.reason);
    expect(reasons[0]).toContain('No parameter is named "Ratio". This device has "Threshold"');
    expect(reasons[1]).toContain('"Comb" is not a label');
    expect(reasons[2]).toContain('outside');
    expect(reasons[3]).toContain('outside the parameter range -35..35');
    expect(resultText(res)).toContain('4 value(s) were NOT written');
    expect(data.pads[0]!.panning).toBe(0);
  });

  it('checks everything that needs no Live first and changes nothing when it fails', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const tracksBefore = live.listTracks().length;
    const drums = live.listTracks().find((t) => t.name === 'Drums')!.id;
    const vocals = live.listTracks().find((t) => t.name === 'Vocals')!.id;
    const pad = { note: 36, filePath: 'C:\\Kit\\kick.wav' };
    const cases: [Record<string, unknown>, string, string][] = [
      [{ pads: [{ ...pad, devices: [{ name: 'Operator' }] }] }, 'BAD_INPUT', 'is an instrument'],
      [{ pads: [pad], trackDevices: [{ name: 'Simpler' }] }, 'BAD_INPUT', 'is an instrument'],
      [
        { pads: [{ ...pad, devices: [{ name: 'Compressor', params: [{ name: 'Threshold' }] }] }] },
        'BAD_INPUT',
        'exactly one of value or label',
      ],
      [
        {
          pads: [
            {
              ...pad,
              devices: [
                {
                  name: 'Compressor',
                  params: [
                    { name: 'Threshold', value: -1 },
                    { name: ' THRESHOLD ', value: -2 },
                  ],
                },
              ],
            },
          ],
        },
        'BAD_INPUT',
        'twice',
      ],
      [{ pads: [pad, { ...pad, filePath: 'C:\\Kit\\b.wav' }] }, 'BAD_INPUT', 'more than one pad'],
      [{ trackId: drums, trackName: 'X', pads: [pad] }, 'BAD_INPUT', 'trackName names a new track'],
      [{ trackId: drums, pads: [pad] }, 'BAD_INPUT', 'Drum Rack'],
      [{ trackId: vocals, pads: [pad] }, 'WRONG_TYPE', 'regular MIDI track'],
    ];
    for (const [args, code, text] of cases) {
      const res = await callTool(conn.client, 'live_build_drum_setup', args);
      expect(resultCode(res), JSON.stringify(args)).toBe(code);
      expect(resultText(res), JSON.stringify(args)).toContain(text);
    }
    expect(live.transactionCount).toBe(0);
    expect(live.listTracks()).toHaveLength(tracksBefore);
  });

  it('builds on an existing MIDI track with no instrument', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const bass = live.listTracks().find((t) => t.name === 'Bass')!.id;
    const tracksBefore = live.listTracks().length;
    const res = await callTool(conn.client, 'live_build_drum_setup', {
      trackId: bass,
      importIntoProject: false,
      pads: [{ note: 36, filePath: 'C:\\Kit\\kick.wav', volumeDb: -6 }],
    });
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as unknown as SetupData;
    expect(data).toMatchObject({ trackId: bass, trackCreated: false, written: 1 });
    expect(data.pads[0]!.volume.volumeDb).toBe(-6);
    expect(live.listTracks()).toHaveLength(tracksBefore);
  });

  it('stops at a device Live refuses and says what was built and how to remove it', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_build_drum_setup', {
      importIntoProject: false,
      pads: [
        { note: 36, filePath: 'C:\\Kit\\kick.wav', devices: [{ name: 'Compressor' }] },
        { note: 38, filePath: 'C:\\Kit\\snare.wav', devices: [{ name: 'No Such Effect' }] },
      ],
    });
    expect(resultCode(res)).toBe('SDK_REJECTED');
    const text = resultText(res);
    expect(text).toContain('Inserting "No Such Effect" on pad 38 failed');
    expect(text).toContain('Compressor on pad 36');
    expect(text).toContain('no parameter was set');
    expect(text).toContain('live_delete_track');
  });

  it('runs inside one progress dialog', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_build_drum_setup', {
      importIntoProject: false,
      pads: [{ note: 36, filePath: 'C:\\Kit\\kick.wav', devices: [{ name: 'Compressor' }] }],
    });
    expect(res.isError).toBeFalsy();
    expect(live.progressDialogs.map((dialog) => dialog.title)).toEqual(['Building drum setup…']);
    const percents = live.progressDialogs[0]!.updates.map((update) => update.percent ?? 0);
    expect([...percents].sort((a, b) => a - b)).toEqual(percents);
    expect(percents.at(-1)).toBe(100);
  });

  it('stops before the values when the user cancels after the last device', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const before = new Set(live.listTracks().map((t) => t.id));
    // Updates: create the track, insert the rack, build the pad, add the Compressor.
    live.cancelProgressAfterUpdates(4);
    const res = await callTool(conn.client, 'live_build_drum_setup', {
      importIntoProject: false,
      pads: [
        {
          note: 36,
          filePath: 'C:\\Kit\\kick.wav',
          volumeDb: -6,
          devices: [{ name: 'Compressor', params: [{ name: 'Threshold', value: -20 }] }],
        },
      ],
    });
    expect(resultCode(res)).toBe('SDK_REJECTED');
    const text = resultText(res);
    expect(text).toContain('Stopped before the parameter values');
    expect(text).toContain('Compressor on pad 36');
    expect(text).toContain('live_delete_track');
    const track = live.listTracks().find((t) => !before.has(t.id))!;
    const chain = live.listDevices(track.id, { includeChains: true })[0]!.chains![0]!;
    expect((await live.getChainMixer(chain.id)).volume.value).toBe(0.85);
  });
});
