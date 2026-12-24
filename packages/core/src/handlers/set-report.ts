/**
 * Set report handler: one read-only pass over the whole Set through the {@link LiveBridge}
 * port. It counts and lists what is there; nothing is written and nothing is rendered, so the
 * levels a caller adds from `listMixer` are fader settings, not measured loudness.
 */

import { isPlayableClip } from '../dtos.js';
import type {
  ClipLocation,
  CuePointInfo,
  DeviceSummary,
  Issue,
  SetTrackDTO,
  SongOverview,
  TrackDetail,
} from '../dtos.js';
import type { ClipId, DeviceId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { detectIssues } from '../transforms/janitor.js';
import { toSetTrack } from './set-janitor.js';

/**
 * A device with this many parameters or fewer is reported as showing almost none. Every
 * device has an on/off parameter. Live shows only that one for a plug-in whose parameters are
 * hidden until the user adds them with Configure (TazorPhaze: 1 of 97, Live 12.4.25).
 */
const FEW_PARAMETERS = 1;

/**
 * Re-read the track references after this many clip slots and devices. References are kept
 * in a bounded least-recently-used store (4096 in Live), so in a very large Set the tracks
 * still to be read would otherwise drop out of it.
 */
const REFRESH_AFTER = 1000;

export interface SetReportTrack {
  readonly detail: TrackDetail;
  readonly sessionClipCount: number;
  readonly arrangementClipCount: number;
  readonly takeLaneClipCount: number;
  readonly mutedClipCount: number;
  readonly unnamedClipCount: number;
  /** Names of the devices directly on the track, in chain order. */
  readonly deviceNames: readonly string[];
  /** Devices inside the track's rack chains, down to `MAX_CHAIN_DEPTH`. */
  readonly nestedDeviceCount: number;
}

export interface SetReportDevice {
  readonly trackId: TrackId;
  readonly trackName: string;
  readonly deviceId: DeviceId;
  readonly name: string;
  readonly parameterCount: number;
  /** True when the device sits in a rack chain. */
  readonly inRack: boolean;
}

export interface SetReportClip {
  readonly trackId: TrackId;
  readonly trackName: string;
  readonly clipId: ClipId;
  readonly name: string;
  readonly location: ClipLocation;
}

export interface SetReport {
  readonly song: SongOverview;
  readonly cuePoints: readonly CuePointInfo[];
  /** End of the last Arrangement clip in beats, or 0 when there is none. */
  readonly arrangementEndBeat: number;
  readonly unnamedSceneCount: number;
  /** Every track: regular tracks in order, then returns, then the main track. */
  readonly tracks: readonly SetReportTrack[];
  /** MIDI clips (Session and Arrangement) without a single note. */
  readonly emptyMidiClips: readonly SetReportClip[];
  /** Devices, not racks, that show at most one parameter. */
  readonly fewParameterDevices: readonly SetReportDevice[];
  readonly simplersWithoutSample: readonly SetReportDevice[];
  /** Racks nested too deep to look into. */
  readonly unreadRackCount: number;
  /** What `live_clean_up_set` would list. */
  readonly issues: readonly Issue[];
}

/** Every device under `devices`, with whether it sits in a rack chain. */
function* walkDevices(
  devices: readonly DeviceSummary[],
  inRack = false,
): Generator<{ readonly device: DeviceSummary; readonly inRack: boolean }> {
  for (const device of devices) {
    yield { device, inRack };
    for (const chain of device.chains ?? []) yield* walkDevices(chain.devices, true);
  }
}

/** Read the whole Set once and return the report as plain data. */
export function readSetReport(bridge: LiveBridge): SetReport {
  const tracks: SetReportTrack[] = [];
  const setTracks: SetTrackDTO[] = [];
  const emptyMidiClips: SetReportClip[] = [];
  const fewParameterDevices: SetReportDevice[] = [];
  const simplersWithoutSample: SetReportDevice[] = [];
  let unreadRackCount = 0;
  let arrangementEndBeat = 0;

  let details = bridge.listTrackDetails();
  let readSinceRefresh = 0;
  for (let index = 0; index < details.length; index += 1) {
    if (readSinceRefresh > REFRESH_AFTER) {
      // This whole read is synchronous, so the order cannot have changed.
      details = bridge.listTrackDetails();
      readSinceRefresh = 0;
    }
    const detail = details[index]!;
    const owner = { trackId: detail.id, trackName: detail.name };

    // Only regular tracks have clips and take lanes.
    const entries = detail.role === 'track' ? bridge.listClips(detail.id) : [];
    const clips = entries.filter(isPlayableClip);
    const lanes = detail.role === 'track' ? bridge.listTakeLanes(detail.id) : [];
    if (detail.role === 'track') {
      setTracks.push(toSetTrack(bridge, detail, entries, detail.isGroup));
    }
    for (const clip of clips) {
      if (clip.location === 'arrangement') {
        arrangementEndBeat = Math.max(arrangementEndBeat, clip.endTime);
      }
      if (clip.isMidi && bridge.getNotes(clip.id).length === 0) {
        emptyMidiClips.push({
          ...owner,
          clipId: clip.id,
          name: clip.name,
          location: clip.location,
        });
      }
    }

    const devices = bridge.listDevices(detail.id, { includeChains: true });
    let nestedDeviceCount = 0;
    for (const { device, inRack } of walkDevices(devices)) {
      readSinceRefresh += 1;
      if (inRack) nestedDeviceCount += 1;
      if (device.chainsTruncated === true) unreadRackCount += 1;
      const found = {
        ...owner,
        deviceId: device.id,
        name: device.name,
        parameterCount: device.parameterCount,
        inRack,
      };
      if (device.type === 'device' && device.parameterCount <= FEW_PARAMETERS) {
        fewParameterDevices.push(found);
      }
      if (device.type === 'simpler' && device.samplePath === null) {
        simplersWithoutSample.push(found);
      }
    }
    readSinceRefresh += entries.length;

    tracks.push({
      detail,
      sessionClipCount: clips.filter((clip) => clip.location === 'session').length,
      arrangementClipCount: clips.filter((clip) => clip.location === 'arrangement').length,
      takeLaneClipCount: lanes.reduce((sum, lane) => sum + lane.clips.length, 0),
      mutedClipCount: clips.filter((clip) => clip.muted).length,
      unnamedClipCount: clips.filter((clip) => clip.name.trim() === '').length,
      deviceNames: devices.map((device) => device.name),
      nestedDeviceCount,
    });
  }

  return {
    song: bridge.getSongOverview(),
    cuePoints: bridge.listCuePoints(),
    arrangementEndBeat,
    unnamedSceneCount: bridge.listScenes().filter((scene) => scene.name.trim() === '').length,
    tracks,
    emptyMidiClips,
    fewParameterDevices,
    simplersWithoutSample,
    unreadRackCount,
    issues: detectIssues({ tracks: setTracks }),
  };
}
