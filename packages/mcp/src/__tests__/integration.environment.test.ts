/** live_get_environment over the MCP wire, against the fake bridge. */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { callTool, connect, type Connected } from './harness.js';

describe('live_get_environment over MCP', () => {
  let conn: Connected | undefined;
  afterEach(async () => {
    await conn?.close();
    conn = undefined;
  });

  it('returns the temp and storage directories and the language, and nothing else', async () => {
    conn = await connect(FakeLiveBridge.seeded());
    const res = await callTool(conn.client, 'live_get_environment', {});
    expect(res.isError).not.toBe(true);
    expect(res.structuredContent).toEqual({
      tempDirectory: '/fake-extension/temp',
      storageDirectory: '/fake-extension/storage',
      language: 'EN',
    });
  });

  it('never reports a user id, even if the host were to offer one', async () => {
    conn = await connect(FakeLiveBridge.seeded());
    const res = await callTool(conn.client, 'live_get_environment', {});
    expect(JSON.stringify(res)).not.toMatch(/user/i);
  });

  it('reports null for a value the host leaves out', async () => {
    const live = new FakeLiveBridge(undefined, {
      environment: { tempDirectory: null, language: 'DE' },
    });
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_get_environment', {});
    expect(res.structuredContent).toEqual({
      tempDirectory: null,
      storageDirectory: '/fake-extension/storage',
      language: 'DE',
    });
    expect(res.content[0]?.text).toContain('no temp directory');
  });

  it('does not write to the Set', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    await callTool(conn.client, 'live_get_environment', {});
    expect(live.transactionCount).toBe(0);
  });

  it('rejects an argument, so a client cannot ask for a user id', async () => {
    conn = await connect(FakeLiveBridge.seeded());
    const res = await callTool(conn.client, 'live_get_environment', { userId: true });
    expect(res.isError).toBe(true);
  });
});
