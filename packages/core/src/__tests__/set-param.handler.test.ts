/** Label and reset resolution for live_set_param, against the FakeLiveBridge. */

import { describe, expect, it } from 'vitest';

import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import type { DeviceParamInfo } from '../dtos.js';
import { labelToValue, runSetParam } from '../handlers/set-param.js';
import type { ParamId } from '../ids.js';

async function autoFilter(): Promise<{
  bridge: FakeLiveBridge;
  filterType: ParamId;
  frequency: ParamId;
}> {
  const bridge = FakeLiveBridge.seeded();
  const track = bridge.listTracks()[1]!.id;
  const device = await bridge.insertDevice(track, 'Auto Filter', 0);
  return {
    bridge,
    filterType: device.parameters.find((p) => p.name === 'Filter Type')!.id,
    frequency: device.parameters.find((p) => p.name === 'Frequency')!.id,
  };
}

describe('runSetParam', () => {
  it('writes a plain value in one undo step', async () => {
    const { bridge, frequency } = await autoFilter();
    const before = bridge.transactionCount;
    const result = await runSetParam(bridge, frequency, { value: 440 });
    expect(result.value).toBe(440);
    expect(bridge.transactionCount).toBe(before + 1);
  });

  it('resolves a label (case-insensitive) to its index', async () => {
    const { bridge, filterType } = await autoFilter();
    expect((await runSetParam(bridge, filterType, { label: 'Bandpass' })).value).toBe(2);
    expect((await runSetParam(bridge, filterType, { label: '  highpass ' })).value).toBe(1);
  });

  it('lists the valid labels when the label is unknown, and writes nothing', async () => {
    const { bridge, filterType } = await autoFilter();
    const before = bridge.transactionCount;
    const error = await runSetParam(bridge, filterType, { label: 'Wobble' }).catch(
      (e: unknown) => e,
    );
    expect(isBridgeErrorOfCode(error, 'BAD_INPUT')).toBe(true);
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).toContain('Lowpass');
    expect(bridge.transactionCount).toBe(before);
    expect((await bridge.getParam(filterType)).value).toBe(0);
  });

  it('rejects a label on a continuous parameter', async () => {
    const { bridge, frequency } = await autoFilter();
    await expect(runSetParam(bridge, frequency, { label: 'Lowpass' })).rejects.toSatisfy(
      (e: unknown) => isBridgeErrorOfCode(e, 'BAD_INPUT'),
    );
  });

  it('reset writes defaultValue', async () => {
    const { bridge, frequency } = await autoFilter();
    await runSetParam(bridge, frequency, { value: 5000 });
    const result = await runSetParam(bridge, frequency, { reset: true });
    expect(result.value).toBe(1200);
  });

  it('requires exactly one of value, label, reset', async () => {
    const { bridge, frequency } = await autoFilter();
    for (const target of [
      {},
      { value: 1, reset: true as const },
      { value: 1, label: 'x' },
      { reset: false },
    ]) {
      await expect(runSetParam(bridge, frequency, target)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'BAD_INPUT'),
      );
    }
  });

  describe('label mapping guard', () => {
    async function fixtures() {
      const bridge = FakeLiveBridge.seeded();
      const track = bridge.listTracks()[1]!.id;
      const device = await bridge.insertDevice(track, 'Quantized Fixtures', 0);
      const id = (name: string) => device.parameters.find((p) => p.name === name)!.id;
      return {
        bridge,
        offset: id('Offset Mode'),
        mode: id('Mode'),
        sparse: id('Sparse'),
        fractional: id('Fractional'),
      };
    }

    it('maps label index i to min + i when min is not 0', async () => {
      const { bridge, offset } = await fixtures();
      expect((await runSetParam(bridge, offset, { label: 'Down 2' })).value).toBe(-2);
      expect((await runSetParam(bridge, offset, { label: 'Centre' })).value).toBe(0);
      expect((await runSetParam(bridge, offset, { label: 'Up 2' })).value).toBe(2);
    });

    it('refuses when the items do not span min..max, writing nothing', async () => {
      const { bridge, mode, sparse, fractional } = await fixtures();
      const before = bridge.transactionCount;
      for (const [id, label] of [
        [mode, 'On'],
        [sparse, 'B'],
        [fractional, 'A'],
      ] as const) {
        const error = await runSetParam(bridge, id, { label }).catch((e: unknown) => e);
        expect(isBridgeErrorOfCode(error, 'BAD_INPUT')).toBe(true);
        expect((error as Error).message).toContain('cannot be mapped to values safely');
      }
      expect(bridge.transactionCount).toBe(before);
      expect((await bridge.getParam(mode)).value).toBe(0);
    });

    it('still accepts a plain value on a parameter whose labels are refused', async () => {
      const { bridge, mode } = await fixtures();
      expect((await runSetParam(bridge, mode, { value: 1 })).value).toBe(1);
    });
  });

  it('says a quantized parameter without labels is missing labels, not "not quantized"', () => {
    const param = {
      id: 'p' as ParamId,
      name: 'Odd',
      value: 0,
      min: 0,
      max: 3,
      isQuantized: true,
      defaultValue: 0,
      valueItems: [],
    } as DeviceParamInfo;
    expect(() => labelToValue(param, 'x')).toThrow('reports no labels');
    expect(() => labelToValue({ ...param, isQuantized: false }, 'x')).toThrow(
      'not a labelled (quantized) parameter',
    );
  });
});
