import { describe, expect, it } from 'vitest';
import {
  ReferenceService,
  walkChains,
  walkDeviceTree,
  type ReferenceServiceOptions,
} from './reference-service.js';

type FakeNode = {
  readonly handle: { readonly id: bigint };
};

type FakeClipSlot = FakeNode & { clip: FakeNode | null };
type FakeChain = FakeNode & {
  devices: FakeDevice[];
  mixer: { volume: FakeNode; panning: FakeNode; sends: FakeNode[] };
};
type FakeDevice = FakeNode & { readonly parameters: FakeNode[]; chains?: FakeChain[] };
type FakeTakeLane = FakeNode & { clips: FakeNode[] };
type FakeTrack = FakeNode & {
  readonly clipSlots: FakeClipSlot[];
  takeLanes?: FakeTakeLane[];
  readonly arrangementClips: FakeNode[];
  readonly devices: FakeDevice[];
  readonly mixer: { volume: FakeNode; panning?: FakeNode; sends?: FakeNode[] };
};

type FakeContext = {
  readonly application: {
    readonly song: {
      readonly tracks: FakeTrack[];
      returnTracks?: FakeTrack[];
      mainTrack?: FakeTrack;
      readonly scenes: FakeNode[];
      readonly cuePoints: FakeNode[];
    };
  };
};

function fakeNode(id: bigint): FakeNode {
  return { handle: { id } };
}

function fakeTrack(id: bigint): FakeTrack {
  return {
    handle: { id },
    clipSlots: [],
    arrangementClips: [],
    devices: [],
    mixer: { volume: fakeNode(id + 10_000n) },
  };
}

function fakeContext(
  tracks: FakeTrack[],
  scenes: FakeNode[] = [],
  cuePoints: FakeNode[] = [],
): FakeContext {
  return { application: { song: { tracks, scenes, cuePoints } } };
}

function tokens(...values: string[]): ReferenceServiceOptions {
  let index = 0;
  return { nextToken: () => values[index++] ?? values.at(-1)! };
}

function expectBridgeError(action: () => unknown, code: string): void {
  try {
    action();
    expect.unreachable(`expected ${code}`);
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
}

const A = 'aaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbb';
const C = 'cccccccccccccccc';
const D = 'dddddddddddddddd';

type IdentityFixture = {
  readonly original: FakeNode;
  readonly replacement: FakeNode;
  readonly issueOriginal: () => string;
  readonly issueReplacement: () => string;
  readonly resolve: (reference: string) => FakeNode;
  readonly reorder: () => void;
  readonly replace: () => void;
};

type IdentityCase = {
  readonly name: string;
  readonly create: () => IdentityFixture;
};

function topLevelFixture(kind: 'scene' | 'cue-point'): IdentityFixture {
  const original = fakeNode(101n);
  const other = fakeNode(102n);
  const replacement = fakeNode(101n);
  const values = [original, other];
  const context = kind === 'scene' ? fakeContext([], values, []) : fakeContext([], [], values);
  const references = new ReferenceService(context, tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () =>
      kind === 'scene'
        ? references.issueScene(original, values.indexOf(original))
        : references.issueCuePoint(original, values.indexOf(original)),
    issueReplacement: () =>
      kind === 'scene'
        ? references.issueScene(replacement, values.indexOf(original))
        : references.issueCuePoint(replacement, values.indexOf(original)),
    resolve: (reference) =>
      kind === 'scene'
        ? references.resolveScene(reference as never)
        : references.resolveCuePoint(reference as never),
    reorder: () => values.reverse(),
    replace: () => values.splice(values.indexOf(original), 1, replacement),
  };
}

function clipSlotFixture(): IdentityFixture {
  const original: FakeClipSlot = { ...fakeNode(201n), clip: null };
  const other: FakeClipSlot = { ...fakeNode(202n), clip: null };
  const replacement: FakeClipSlot = { ...fakeNode(201n), clip: null };
  const track = fakeTrack(1n);
  track.clipSlots.push(original, other);
  const references = new ReferenceService(fakeContext([track]), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueClipSlot(original, 0, track.clipSlots.indexOf(original)),
    issueReplacement: () =>
      references.issueClipSlot(replacement, 0, track.clipSlots.indexOf(original)),
    resolve: (reference) => references.resolveClipSlot(reference as never),
    reorder: () => track.clipSlots.reverse(),
    replace: () => track.clipSlots.splice(track.clipSlots.indexOf(original), 1, replacement),
  };
}

function sessionClipFixture(): IdentityFixture {
  const original = fakeNode(301n);
  const other = fakeNode(302n);
  const replacement = fakeNode(301n);
  const originalSlot: FakeClipSlot = { ...fakeNode(401n), clip: original };
  const otherSlot: FakeClipSlot = { ...fakeNode(402n), clip: other };
  const track = fakeTrack(1n);
  track.clipSlots.push(originalSlot, otherSlot);
  const references = new ReferenceService(fakeContext([track]), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueClip(original, 0, track.clipSlots.indexOf(originalSlot)),
    issueReplacement: () =>
      references.issueClip(replacement, 0, track.clipSlots.indexOf(originalSlot)),
    resolve: (reference) => references.resolveClip(reference as never),
    reorder: () => track.clipSlots.reverse(),
    replace: () => {
      originalSlot.clip = replacement;
    },
  };
}

function arrangementClipFixture(): IdentityFixture {
  const original = fakeNode(501n);
  const other = fakeNode(502n);
  const replacement = fakeNode(501n);
  const track = fakeTrack(1n);
  track.arrangementClips.push(original, other);
  const references = new ReferenceService(fakeContext([track]), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () =>
      references.issueClip(original, 0, track.arrangementClips.indexOf(original)),
    issueReplacement: () =>
      references.issueClip(replacement, 0, track.arrangementClips.indexOf(original)),
    resolve: (reference) => references.resolveClip(reference as never),
    reorder: () => track.arrangementClips.reverse(),
    replace: () =>
      track.arrangementClips.splice(track.arrangementClips.indexOf(original), 1, replacement),
  };
}

function deviceFixture(): IdentityFixture {
  const original: FakeDevice = { ...fakeNode(601n), parameters: [] };
  const other: FakeDevice = { ...fakeNode(602n), parameters: [] };
  const replacement: FakeDevice = { ...fakeNode(601n), parameters: [] };
  const track = fakeTrack(1n);
  track.devices.push(original, other);
  const references = new ReferenceService(fakeContext([track]), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueDevice(original, 0, track.devices.indexOf(original)),
    issueReplacement: () => references.issueDevice(replacement, 0, track.devices.indexOf(original)),
    resolve: (reference) => references.resolveDevice(reference as never),
    reorder: () => track.devices.reverse(),
    replace: () => track.devices.splice(track.devices.indexOf(original), 1, replacement),
  };
}

function ordinaryParameterFixture(): IdentityFixture {
  const original = fakeNode(701n);
  const other = fakeNode(702n);
  const replacement = fakeNode(701n);
  const device: FakeDevice = { ...fakeNode(601n), parameters: [original, other] };
  const track = fakeTrack(1n);
  track.devices.push(device);
  const references = new ReferenceService(fakeContext([track]), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () =>
      references.issueParameter(original, 0, 0, device.parameters.indexOf(original)),
    issueReplacement: () =>
      references.issueParameter(replacement, 0, 0, device.parameters.indexOf(original)),
    resolve: (reference) => references.resolveParameter(reference as never),
    reorder: () => device.parameters.reverse(),
    replace: () => device.parameters.splice(device.parameters.indexOf(original), 1, replacement),
  };
}

function mixerParameterFixture(): IdentityFixture {
  const original = fakeNode(801n);
  const replacement = fakeNode(801n);
  const firstTrack = fakeTrack(1n);
  const secondTrack = fakeTrack(2n);
  firstTrack.mixer.volume = original;
  const tracks = [firstTrack, secondTrack];
  const references = new ReferenceService(fakeContext(tracks), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueMixerVolume(original, tracks.indexOf(firstTrack)),
    issueReplacement: () => references.issueMixerVolume(replacement, tracks.indexOf(firstTrack)),
    resolve: (reference) => references.resolveParameter(reference as never),
    reorder: () => tracks.reverse(),
    replace: () => {
      firstTrack.mixer.volume = replacement;
    },
  };
}

/** A song with return tracks and a main track, for the role-aware collectors. */
function roleContext(
  tracks: FakeTrack[],
  returnTracks: FakeTrack[],
  mainTrack: FakeTrack,
): FakeContext {
  return { application: { song: { tracks, returnTracks, mainTrack, scenes: [], cuePoints: [] } } };
}

function mixerPanningFixture(): IdentityFixture {
  const original = fakeNode(811n);
  const replacement = fakeNode(811n);
  const track = fakeTrack(1n);
  track.mixer.panning = original;
  const tracks = [track, fakeTrack(2n)];
  const references = new ReferenceService(fakeContext(tracks), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueMixerPanning(original, 0),
    issueReplacement: () => references.issueMixerPanning(replacement, 0),
    resolve: (reference) => references.resolveParameter(reference as never),
    reorder: () => tracks.reverse(),
    replace: () => {
      track.mixer.panning = replacement;
    },
  };
}

function mixerSendFixture(): IdentityFixture {
  const original = fakeNode(821n);
  const other = fakeNode(822n);
  const replacement = fakeNode(821n);
  const track = fakeTrack(1n);
  track.mixer.sends = [original, other];
  const references = new ReferenceService(fakeContext([track]), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueMixerSend(original, 0, 0),
    issueReplacement: () => references.issueMixerSend(replacement, 0, 0),
    resolve: (reference) => references.resolveParameter(reference as never),
    reorder: () => track.mixer.sends!.reverse(),
    replace: () => track.mixer.sends!.splice(0, 1, replacement),
  };
}

function returnTrackFixture(): IdentityFixture {
  const original = fakeTrack(31n);
  const other = fakeTrack(32n);
  const replacement = fakeTrack(31n);
  const returns = [original, other];
  const references = new ReferenceService(roleContext([], returns, fakeTrack(40n)), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueTrack(original, returns.indexOf(original), 'return'),
    issueReplacement: () => references.issueTrack(replacement, 0, 'return'),
    resolve: (reference) => references.resolveTrack(reference as never),
    reorder: () => returns.reverse(),
    replace: () => returns.splice(returns.indexOf(original), 1, replacement),
  };
}

function mainTrackFixture(): IdentityFixture {
  const original = fakeTrack(41n);
  const replacement = fakeTrack(41n);
  const context = roleContext([], [], original);
  const references = new ReferenceService(context, tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueTrack(original, 0, 'main'),
    issueReplacement: () => references.issueTrack(replacement, 0, 'main'),
    resolve: (reference) => references.resolveTrack(reference as never),
    reorder: () => undefined,
    replace: () => {
      context.application.song.mainTrack = replacement;
    },
  };
}

function returnTrackDeviceFixture(): IdentityFixture {
  const original: FakeDevice = { ...fakeNode(631n), parameters: [] };
  const other: FakeDevice = { ...fakeNode(632n), parameters: [] };
  const replacement: FakeDevice = { ...fakeNode(631n), parameters: [] };
  const returned = fakeTrack(31n);
  returned.devices.push(original, other);
  const references = new ReferenceService(
    roleContext([], [returned], fakeTrack(40n)),
    tokens(A, B),
  );
  return {
    original,
    replacement,
    issueOriginal: () =>
      references.issueDevice(original, 10_000, returned.devices.indexOf(original)),
    issueReplacement: () => references.issueDevice(replacement, 10_000, 0),
    resolve: (reference) => references.resolveDevice(reference as never),
    reorder: () => returned.devices.reverse(),
    replace: () => returned.devices.splice(returned.devices.indexOf(original), 1, replacement),
  };
}

function mainTrackVolumeFixture(): IdentityFixture {
  const original = fakeNode(851n);
  const replacement = fakeNode(851n);
  const main = fakeTrack(41n);
  main.mixer.volume = original;
  const references = new ReferenceService(roleContext([], [], main), tokens(A, B));
  return {
    original,
    replacement,
    issueOriginal: () => references.issueMixerVolume(original, 20_000),
    issueReplacement: () => references.issueMixerVolume(replacement, 20_000),
    resolve: (reference) => references.resolveParameter(reference as never),
    reorder: () => undefined,
    replace: () => {
      main.mixer.volume = replacement;
    },
  };
}

function fakeChain(id: bigint, devices: FakeDevice[] = []): FakeChain {
  return {
    ...fakeNode(id),
    devices,
    mixer: {
      volume: fakeNode(id + 1_000n),
      panning: fakeNode(id + 2_000n),
      sends: [fakeNode(id + 3_000n), fakeNode(id + 3_001n)],
    },
  };
}

/** Track 1 holds a rack; its chain 1 holds a device and a second rack with one chain of its own. */
function rackTree(): {
  track: FakeTrack;
  rack: FakeDevice;
  chain: FakeChain;
  inner: FakeDevice;
  deepChain: FakeChain;
  deepDevice: FakeDevice;
  references: ReferenceService;
} {
  const deepDevice: FakeDevice = {
    ...fakeNode(901n),
    parameters: [fakeNode(951n), fakeNode(952n)],
  };
  const deepChain = fakeChain(802n, [deepDevice]);
  const inner: FakeDevice = { ...fakeNode(902n), parameters: [], chains: [deepChain] };
  const sibling: FakeDevice = { ...fakeNode(903n), parameters: [] };
  const chain = fakeChain(801n, [sibling, inner]);
  const rack: FakeDevice = { ...fakeNode(904n), parameters: [], chains: [fakeChain(800n), chain] };
  const track = fakeTrack(1n);
  track.devices.push(rack);
  return {
    track,
    rack,
    chain,
    inner,
    deepChain,
    deepDevice,
    references: new ReferenceService(fakeContext([track]), tokens(A, B)),
  };
}

function chainFixture(): IdentityFixture {
  const { rack, chain, references } = rackTree();
  const replacement = fakeChain(801n);
  return {
    original: chain,
    replacement,
    issueOriginal: () => references.issueChain(chain, [0, 0, rack.chains!.indexOf(chain)]),
    issueReplacement: () => references.issueChain(replacement, [0, 0, 1]),
    resolve: (reference) => references.resolveChain(reference as never),
    reorder: () => rack.chains!.reverse(),
    replace: () => rack.chains!.splice(rack.chains!.indexOf(chain), 1, replacement),
  };
}

function nestedChainFixture(): IdentityFixture {
  const { inner, deepChain, references } = rackTree();
  const replacement = fakeChain(802n);
  return {
    original: deepChain,
    replacement,
    issueOriginal: () => references.issueChain(deepChain, [0, 0, 1, 1, 0]),
    issueReplacement: () => references.issueChain(replacement, [0, 0, 1, 1, 0]),
    resolve: (reference) => references.resolveChain(reference as never),
    reorder: () => undefined,
    replace: () => inner.chains!.splice(0, 1, replacement),
  };
}

function chainDeviceFixture(): IdentityFixture {
  const { chain, references } = rackTree();
  const original = chain.devices[0]!;
  const replacement: FakeDevice = { ...fakeNode(903n), parameters: [] };
  return {
    original,
    replacement,
    issueOriginal: () =>
      references.issueDeviceAt(original, [0, 0, 1, chain.devices.indexOf(original)]),
    issueReplacement: () => references.issueDeviceAt(replacement, [0, 0, 1, 0]),
    resolve: (reference) => references.resolveDevice(reference as never),
    reorder: () => chain.devices.reverse(),
    replace: () => chain.devices.splice(chain.devices.indexOf(original), 1, replacement),
  };
}

function deepDeviceFixture(): IdentityFixture {
  const { deepChain, deepDevice, references } = rackTree();
  const replacement: FakeDevice = { ...fakeNode(901n), parameters: [] };
  return {
    original: deepDevice,
    replacement,
    issueOriginal: () => references.issueDeviceAt(deepDevice, [0, 0, 1, 1, 0, 0]),
    issueReplacement: () => references.issueDeviceAt(replacement, [0, 0, 1, 1, 0, 0]),
    resolve: (reference) => references.resolveDevice(reference as never),
    reorder: () => undefined,
    replace: () => deepChain.devices.splice(0, 1, replacement),
  };
}

function deepParameterFixture(): IdentityFixture {
  const { deepDevice, references } = rackTree();
  const original = deepDevice.parameters[0]!;
  const replacement = fakeNode(951n);
  return {
    original,
    replacement,
    issueOriginal: () => references.issueParameterAt(original, [0, 0, 1, 1, 0, 0], 0),
    issueReplacement: () => references.issueParameterAt(replacement, [0, 0, 1, 1, 0, 0], 0),
    resolve: (reference) => references.resolveParameter(reference as never),
    reorder: () => deepDevice.parameters.reverse(),
    replace: () => deepDevice.parameters.splice(0, 1, replacement),
  };
}

function chainMixerFixture(kind: 'volume' | 'panning' | 'send'): IdentityFixture {
  const { chain, references } = rackTree();
  const original = kind === 'send' ? chain.mixer.sends[0]! : chain.mixer[kind];
  const replacement = fakeNode(original.handle.id);
  const locator = [0, 0, 1];
  const issue = (node: FakeNode): string =>
    kind === 'volume'
      ? references.issueChainVolume(node, locator)
      : kind === 'panning'
        ? references.issueChainPanning(node, locator)
        : references.issueChainSend(node, locator, 0);
  return {
    original,
    replacement,
    issueOriginal: () => issue(original),
    issueReplacement: () => issue(replacement),
    resolve: (reference) => references.resolveParameter(reference as never),
    reorder: () => (kind === 'send' ? chain.mixer.sends.reverse() : undefined),
    replace: () => {
      if (kind === 'send') chain.mixer.sends.splice(0, 1, replacement);
      else chain.mixer[kind] = replacement;
    },
  };
}

const identityCases: readonly IdentityCase[] = [
  { name: 'rack chain', create: chainFixture },
  { name: 'chain nested in a rack inside a chain', create: nestedChainFixture },
  { name: 'device in a chain', create: chainDeviceFixture },
  { name: 'device two racks deep', create: deepDeviceFixture },
  { name: 'parameter of a device two racks deep', create: deepParameterFixture },
  { name: 'chain mixer volume', create: () => chainMixerFixture('volume') },
  { name: 'chain mixer panning', create: () => chainMixerFixture('panning') },
  { name: 'chain mixer send', create: () => chainMixerFixture('send') },
  { name: 'scene', create: () => topLevelFixture('scene') },
  { name: 'cue point', create: () => topLevelFixture('cue-point') },
  { name: 'clip slot', create: clipSlotFixture },
  { name: 'session clip', create: sessionClipFixture },
  { name: 'arrangement clip', create: arrangementClipFixture },
  { name: 'device', create: deviceFixture },
  { name: 'ordinary parameter', create: ordinaryParameterFixture },
  { name: 'mixer parameter', create: mixerParameterFixture },
  { name: 'mixer panning parameter', create: mixerPanningFixture },
  { name: 'mixer send parameter', create: mixerSendFixture },
  { name: 'return track', create: returnTrackFixture },
  { name: 'main track', create: mainTrackFixture },
  { name: 'device on a return track', create: returnTrackDeviceFixture },
  { name: 'main track mixer volume', create: mainTrackVolumeFixture },
];

describe('ReferenceService', () => {
  it('issues bounded opaque references and deduplicates the same host identity', () => {
    const track = fakeTrack(41n);
    const references = new ReferenceService(fakeContext([track]), tokens(A));

    const first = references.issueTrack(track, 0);
    const second = references.issueTrack(track, 0);

    expect(first).toBe(second);
    expect(first).toBe(`lhref_trk_${A}`);
  });

  it('does not deduplicate distinct SDK objects that reuse the same handle id', () => {
    const original = fakeTrack(41n);
    const replacement = fakeTrack(41n);
    const references = new ReferenceService(fakeContext([original, replacement]), tokens(A, B));

    const originalRef = references.issueTrack(original, 0);
    const replacementRef = references.issueTrack(replacement, 1);

    expect(originalRef).toBe(`lhref_trk_${A}`);
    expect(replacementRef).toBe(`lhref_trk_${B}`);
    expect(replacementRef).not.toBe(originalRef);
  });

  it('touches deduplicated issue and successful resolution for LRU eviction', () => {
    const first = fakeTrack(41n);
    const second = fakeTrack(42n);
    const third = fakeTrack(43n);
    const references = new ReferenceService(fakeContext([first, second, third]), {
      maxEntries: 2,
      ...tokens(A, B, C),
    });
    const firstRef = references.issueTrack(first, 0);
    const secondRef = references.issueTrack(second, 1);

    expect(references.issueTrack(first, 0)).toBe(firstRef);
    references.issueTrack(third, 2);

    expectBridgeError(() => references.resolveTrack(secondRef), 'STALE_REFERENCE');
    expect(references.resolveTrack(firstRef)).toBe(first);
  });

  it('never reissues an evicted token and bounds lifetime issuance', () => {
    const first = fakeTrack(41n);
    const second = fakeTrack(42n);
    const references = new ReferenceService(fakeContext([first, second]), {
      maxEntries: 1,
      maxLifetimeIssuances: 2,
      ...tokens(A, A, B),
    });
    const firstRef = references.issueTrack(first, 0);
    const secondRef = references.issueTrack(second, 1);

    expect(secondRef).toBe(`lhref_trk_${B}`);
    expectBridgeError(() => references.resolveTrack(firstRef), 'STALE_REFERENCE');
    expectBridgeError(() => references.issueTrack(first, 0), 'SDK_REJECTED');
  });

  it('rejects malformed, unknown, and wrong-kind references', () => {
    const track = fakeTrack(41n);
    const references = new ReferenceService(fakeContext([track]), tokens(A));
    const reference = references.issueTrack(track, 0);

    expectBridgeError(() => references.resolveTrack('not-a-reference' as never), 'STALE_REFERENCE');
    expectBridgeError(() => references.resolveTrack(`lhref_trk_${D}` as never), 'STALE_REFERENCE');
    expectBridgeError(() => references.resolveScene(reference as never), 'WRONG_TYPE');
  });

  it('marks deletion or same-position replacement stale, without positional fallback', () => {
    const original = fakeTrack(41n);
    const replacement = fakeTrack(42n);
    const tracks = [original];
    const references = new ReferenceService(fakeContext(tracks), tokens(A));
    const reference = references.issueTrack(original, 0);

    tracks.splice(0, 1, replacement);

    expectBridgeError(() => references.resolveTrack(reference), 'STALE_REFERENCE');
  });

  it('marks a replacement SDK object stale even when it reuses the same handle id', () => {
    const original = fakeTrack(41n);
    const replacement = fakeTrack(41n);
    const tracks = [original];
    const references = new ReferenceService(fakeContext(tracks), tokens(A));
    const reference = references.issueTrack(original, 0);

    tracks.splice(0, 1, replacement);

    expectBridgeError(() => references.resolveTrack(reference), 'STALE_REFERENCE');
  });

  it('rebases a reordered object only after matching its host identity', () => {
    const first = fakeTrack(41n);
    const second = fakeTrack(42n);
    const tracks = [first, second];
    const references = new ReferenceService(fakeContext(tracks), tokens(A));
    const reference = references.issueTrack(first, 0);

    tracks.reverse();

    expect(references.resolveTrack(reference)).toBe(first);
  });

  it('fails closed when a raw SDK getter error has a code-shaped property', () => {
    const track = fakeTrack(41n);
    const context = fakeContext([track]) as {
      application: { song: { tracks: FakeTrack[]; scenes: unknown[]; cuePoints: unknown[] } };
    };
    const references = new ReferenceService(context as never, tokens(A));
    const reference = references.issueTrack(track, 0);
    Object.defineProperty(context.application.song, 'tracks', {
      configurable: true,
      get: () => {
        throw Object.assign(new Error('raw SDK failure'), { code: 'WRONG_TYPE' });
      },
    });

    expectBridgeError(() => references.resolveTrack(reference), 'STALE_REFERENCE');
    expectBridgeError(() => references.resolveTrack(reference), 'STALE_REFERENCE');
  });

  it('fails typed and issues nothing when the SDK identity getter throws', () => {
    const unavailable = fakeTrack(41n);
    const available = fakeTrack(42n);
    Object.defineProperty(unavailable, 'handle', {
      configurable: true,
      get: () => {
        throw new Error('raw SDK identity failure');
      },
    });
    const references = new ReferenceService(fakeContext([unavailable, available]), tokens(A));

    expectBridgeError(() => references.issueTrack(unavailable, 0), 'SDK_REJECTED');
    expect(references.issueTrack(available, 1)).toBe(`lhref_trk_${A}`);
  });
});

describe('ReferenceService rack chains', () => {
  it('walks devices and chains in depth-first order with distinct locators', () => {
    const { track, rack, chain, inner, deepChain, deepDevice } = rackTree();
    expect([...walkDeviceTree(track.devices, [0])].map((entry) => entry.device.handle.id)).toEqual([
      rack.handle.id,
      903n,
      inner.handle.id,
      deepDevice.handle.id,
    ]);
    expect([...walkChains(track.devices, [0])].map((entry) => entry.chain.handle.id)).toEqual([
      800n,
      chain.handle.id,
      deepChain.handle.id,
    ]);
    const locators = [...walkDeviceTree(track.devices, [0])].map((entry) =>
      entry.locator.join('.'),
    );
    expect(new Set(locators).size).toBe(locators.length);
  });

  it('reports which chain holds a device, or null for a device on the track', () => {
    const { track, rack, inner, chain } = rackTree();
    const found = new Map(
      [...walkDeviceTree(track.devices, [0])].map((entry) => [entry.device, entry.chain]),
    );
    expect(found.get(rack)).toBeNull();
    expect(found.get(inner)).toBe(chain);
  });

  it('keeps a chain reference separate from a device reference of the same object kind', () => {
    const { chain, rack, references } = rackTree();
    const chainRef = references.issueChain(chain, [0, 0, 1]);
    const deviceRef = references.issueDeviceAt(rack, [0, 0]);
    expectBridgeError(() => references.resolveDevice(chainRef as never), 'WRONG_TYPE');
    expectBridgeError(() => references.resolveChain(deviceRef as never), 'WRONG_TYPE');
    expectBridgeError(() => references.resolveParameter(chainRef as never), 'WRONG_TYPE');
  });

  it('marks everything under a deleted rack stale', () => {
    const { track, deepDevice, deepChain, references } = rackTree();
    const deviceRef = references.issueDeviceAt(deepDevice, [0, 0, 1, 1, 0, 0]);
    const chainRef = references.issueChain(deepChain, [0, 0, 1, 1, 0]);
    const paramRef = references.issueParameterAt(deepDevice.parameters[0]!, [0, 0, 1, 1, 0, 0], 0);
    track.devices.length = 0;
    expectBridgeError(() => references.resolveDevice(deviceRef), 'STALE_REFERENCE');
    expectBridgeError(() => references.resolveChain(chainRef), 'STALE_REFERENCE');
    expectBridgeError(() => references.resolveParameter(paramRef), 'STALE_REFERENCE');
  });
});

describe('ReferenceService candidate collectors', () => {
  for (const identityCase of identityCases) {
    describe(identityCase.name, () => {
      it('deduplicates only the exact SDK object instance', () => {
        const fixture = identityCase.create();

        const first = fixture.issueOriginal();
        expect(fixture.issueOriginal()).toBe(first);
        expect(fixture.issueReplacement()).not.toBe(first);
      });

      it('resolves the same SDK object after reorder', () => {
        const fixture = identityCase.create();
        const reference = fixture.issueOriginal();

        fixture.reorder();

        expect(fixture.resolve(reference)).toBe(fixture.original);
      });

      it('fails stale for a replacement object that reuses the handle id', () => {
        const fixture = identityCase.create();
        const reference = fixture.issueOriginal();

        fixture.replace();

        expectBridgeError(() => fixture.resolve(reference), 'STALE_REFERENCE');
      });
    });
  }
});

describe('ReferenceService take lanes', () => {
  function laneFixture(): { track: FakeTrack; lane: FakeTakeLane; clip: FakeNode } {
    const clip = fakeNode(900n);
    const lane: FakeTakeLane = { handle: { id: 800n }, clips: [clip] };
    const track = fakeTrack(41n);
    track.takeLanes = [lane];
    return { track, lane, clip };
  }

  it('issues a take lane reference with its own tag and resolves it to the lane', () => {
    const { track, lane } = laneFixture();
    const references = new ReferenceService(fakeContext([track]), tokens(A));
    const reference = references.issueTakeLane(lane, 0, 0);
    expect(reference).toBe(`lhref_lane_${A}`);
    expect(references.resolveTakeLane(reference)).toBe(lane);
  });

  it('a take lane reference is the wrong kind for a track, and a track reference for a lane', () => {
    const { track, lane } = laneFixture();
    const references = new ReferenceService(fakeContext([track]), tokens(A, B));
    const laneRef = references.issueTakeLane(lane, 0, 0);
    const trackRef = references.issueTrack(track, 0);
    expectBridgeError(() => references.resolveTrack(laneRef as never), 'WRONG_TYPE');
    expectBridgeError(() => references.resolveTakeLane(trackRef as never), 'WRONG_TYPE');
  });

  it('resolves a clip that sits only on a take lane, and rebases it when the lane moves', () => {
    const { track, lane, clip } = laneFixture();
    const other: FakeTakeLane = { handle: { id: 801n }, clips: [] };
    const references = new ReferenceService(fakeContext([track]), tokens(A, B));
    const clipRef = references.issueTakeLaneClip(clip, 0, 0, 0);
    expect(references.resolveClip(clipRef)).toBe(clip);
    track.takeLanes = [other, lane];
    expect(references.resolveClip(clipRef)).toBe(clip);
    expect(references.locatorOf(clipRef)).toEqual([0, 1, 0, 2]);
  });

  it('a just-created lane clip (index -1) resolves and is rebased', () => {
    const { track, lane, clip } = laneFixture();
    const references = new ReferenceService(fakeContext([track]), tokens(A));
    const clipRef = references.issueTakeLaneClip(clip, 0, 0, -1);
    expect(references.resolveClip(clipRef)).toBe(clip);
    expect(references.locatorOf(clipRef)).toEqual([0, 0, 0, 2]);
    expect(lane.clips).toContain(clip);
  });

  it('marks a lane and its clips stale once the lane is removed', () => {
    const { track, lane, clip } = laneFixture();
    const references = new ReferenceService(fakeContext([track]), tokens(A, B));
    const laneRef = references.issueTakeLane(lane, 0, 0);
    const clipRef = references.issueTakeLaneClip(clip, 0, 0, 0);
    track.takeLanes = [];
    expectBridgeError(() => references.resolveTakeLane(laneRef), 'STALE_REFERENCE');
    expectBridgeError(() => references.resolveClip(clipRef), 'STALE_REFERENCE');
  });

  it('a clip moved off the lane is stale, not found by position', () => {
    const { track, lane, clip } = laneFixture();
    const references = new ReferenceService(fakeContext([track]), tokens(A));
    const clipRef = references.issueTakeLaneClip(clip, 0, 0, 0);
    lane.clips = [fakeNode(900n)];
    expectBridgeError(() => references.resolveClip(clipRef), 'STALE_REFERENCE');
  });

  it('a track double without take lanes still resolves its other clips', () => {
    const track = fakeTrack(41n);
    const arrangement = fakeNode(700n);
    track.arrangementClips.push(arrangement);
    const references = new ReferenceService(fakeContext([track]), tokens(A));
    const clipRef = references.issueClip(arrangement, 0, 0);
    expect(references.resolveClip(clipRef)).toBe(arrangement);
  });
});
