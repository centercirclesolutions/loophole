/**
 * live_get_device_params pages a device too big for one result, and live_insert_device
 * returns parameter ranges. Operator (195 parameters) was cut silently at 163 by the result
 * size cap before paging (seen in Live 12.4.25); Plugin195 is the fake's stand-in.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge, type TrackId } from '@othmanadi/loophole-core';

import { callTool, connect, type Connected } from './harness.js';

interface ParamsPage {
  parameterCount: number;
  offset: number;
  returned: number;
  nextOffset: number | null;
  params: { paramId: string; name: string; min: number; max: number }[];
  _meta?: { loopholeResult?: { truncated?: unknown } };
}

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

function drumsTrack(live: FakeLiveBridge): TrackId {
  return live.listTracks().find((track) => track.name === 'Drums')!.id;
}

async function insertBig(live: FakeLiveBridge): Promise<{ deviceId: string; params: unknown[] }> {
  const res = await callTool(conn!.client, 'live_insert_device', {
    trackId: drumsTrack(live),
    deviceName: 'Plugin195',
    index: 1,
  });
  expect(res.isError).toBeFalsy();
  const data = res.structuredContent as {
    device: { id: string };
    params: unknown[];
    _meta?: unknown;
  };
  expect(data._meta).toBeUndefined();
  return { deviceId: data.device.id, params: data.params };
}

async function page(deviceId: string, extra: Record<string, number> = {}): Promise<ParamsPage> {
  const res = await callTool(conn!.client, 'live_get_device_params', { deviceId, ...extra });
  expect(res.isError).toBeFalsy();
  expect(JSON.stringify(res).length).toBeLessThan(25_000);
  return res.structuredContent as unknown as ParamsPage;
}

describe('live_get_device_params paging', () => {
  it('returns a big device in pages that together hold every parameter once, in order', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { deviceId } = await insertBig(live);
    const first = await page(deviceId);
    expect(first._meta?.loopholeResult?.truncated).toBeFalsy();
    expect(first.parameterCount).toBe(195);
    expect(first.offset).toBe(0);
    expect(first.returned).toBeGreaterThan(0);
    expect(first.returned).toBeLessThan(195);
    expect(first.nextOffset).toBe(first.returned);
    const pages = [first];
    while (pages.at(-1)!.nextOffset !== null) {
      pages.push(await page(deviceId, { offset: pages.at(-1)!.nextOffset! }));
    }
    const names = pages.flatMap((p) => p.params.map((param) => param.name));
    expect(names).toHaveLength(195);
    expect(names[0]).toBe('Parameter 1');
    expect(names[194]).toBe('Selector 25');
    expect(new Set(pages.flatMap((p) => p.params.map((param) => param.paramId))).size).toBe(195);
  });

  it('honours limit and reports where the next page starts', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { deviceId } = await insertBig(live);
    const res = await page(deviceId, { offset: 5, limit: 10 });
    expect(res).toMatchObject({ parameterCount: 195, offset: 5, returned: 10, nextOffset: 15 });
    expect(res.params[0]!.name).toBe('Parameter 6');
  });

  it('returns an empty last page for an offset past the end', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { deviceId } = await insertBig(live);
    const res = await page(deviceId, { offset: 500 });
    expect(res).toMatchObject({ parameterCount: 195, offset: 195, returned: 0, nextOffset: null });
    expect(res.params).toEqual([]);
  });

  it('keeps a small device in one page', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const [rack] = live.listDevices(drumsTrack(live));
    const res = await page(rack!.id);
    expect(res.nextOffset).toBeNull();
    expect(res.returned).toBe(res.parameterCount);
  });
});

describe('live_insert_device parameter ranges', () => {
  it('lists every parameter of a big device with value, min and max, uncut', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { params } = await insertBig(live);
    expect(params).toHaveLength(195);
    expect(params[0]).toEqual({
      id: expect.any(String) as unknown,
      name: 'Parameter 1',
      value: 0.5,
      min: 0,
      max: 1,
    });
  });
});
