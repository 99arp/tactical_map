import proj4 from 'proj4';
import type { AgentCommandCapability } from '../../shared/agent_control';
import type { AgentDetailsCatalogEntry } from '../../shared/agent_details';
import { AGENT_TARGET_ACTION_NAME } from '../../shared/control_contract';

const MISSION_CONFIG_URL = '/api/mission-config';
const TREE_FIELD_URL = '/api/tree-field';
const WGS84_PROJECTION = 'WGS84';
const EARTH_RADIUS_M = 6378137.0;

export type CameraTopicConfig = {
  droneName?: string;
  label?: string;
  eventName?: string;
  topicName: string;
};

export type AgentPoseTopicConfig = {
  agentName: string;
  topicName: string;
};

export type IsaacSimGeoReference = {
  terrainConfig: {
    lat: number;
    lon: number;
    originAlt: number;
    originIsCenter: boolean;
    yawDeg: number;
    useUtm: boolean;
    aoiLengthM: number;
    aoiWidthM: number;
    primPath: string;
  };
  runtimeTerrainOffsetMeters: {
    x: number;
    y: number;
    z: number;
  };
  stageMetersPerUnit: number;
  runtimeNotes: string[];
};

export type IsaacSimMissionConfig = {
  sourceConfigPath?: string;
  cameraSubscriptions?: CameraTopicConfig[];
  agentPoseSubscriptions?: AgentPoseTopicConfig[];
  controlCapabilities?: AgentCommandCapability[];
  agentDetailsCatalog?: AgentDetailsCatalogEntry[];
  geoReference: IsaacSimGeoReference;
};

function guessAgentKind(agentName: string, capability?: AgentCommandCapability) {
  const normalized = agentName.toLowerCase();
  if (capability?.targetFrame === 'wgs84' || normalized.startsWith('drone')) {
    return 'drone' as const;
  }
  if (normalized.startsWith('carter')) {
    return 'robot' as const;
  }
  return 'human' as const;
}

export function getAgentDetailsCatalog(
  missionConfig: IsaacSimMissionConfig,
): AgentDetailsCatalogEntry[] {
  if ((missionConfig.agentDetailsCatalog?.length ?? 0) > 0) {
    return missionConfig.agentDetailsCatalog ?? [];
  }

  const poseTopicByAgent = new Map(
    (missionConfig.agentPoseSubscriptions ?? []).map((subscription) => [
      subscription.agentName,
      subscription.topicName,
    ] as const),
  );
  const cameraTopicByDrone = new Map(
    (missionConfig.cameraSubscriptions ?? [])
      .filter((subscription) => subscription.droneName != null)
      .map((subscription) => [subscription.droneName as string, subscription.topicName] as const),
  );

  return (missionConfig.controlCapabilities ?? []).map((capability) => {
    const agentType = guessAgentKind(capability.agentName, capability);
    const rosTopics = [];

    const poseTopic = poseTopicByAgent.get(capability.agentName);
    if (poseTopic) {
      rosTopics.push({ label: 'Pose', topic: poseTopic });
    }

    if (agentType === 'drone') {
      rosTopics.push({ label: 'Status', topic: `/${capability.agentName}/status` });
      const cameraTopic = cameraTopicByDrone.get(capability.agentName);
      if (cameraTopic) {
        rosTopics.push({ label: 'Camera', topic: cameraTopic });
      }
    } else {
      rosTopics.push({ label: 'Target', topic: `/${capability.agentName}/set_target` });
    }

    return {
      agentName: capability.agentName,
      agentType,
      rosTopics,
      control: {
        interfaceType: 'ros_action',
        interfaceName: AGENT_TARGET_ACTION_NAME,
        backendType: capability.targetFrame === 'wgs84' ? 'mavlink' : 'ros_topic',
        backendTarget:
          capability.targetFrame === 'wgs84'
            ? 'PX4 guided backend'
            : `/${capability.agentName}/set_target`,
        targetFrame: capability.targetFrame,
      },
      vehicleId: null,
    };
  });
}

type LocalPosition = {
  x: number;
  y: number;
  z: number;
};

let missionConfigPromise: Promise<IsaacSimMissionConfig> | null = null;

export function loadIsaacSimMissionConfig(): Promise<IsaacSimMissionConfig> {
  if (missionConfigPromise == null) {
    missionConfigPromise = fetch(MISSION_CONFIG_URL, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`GET ${MISSION_CONFIG_URL} failed with status ${response.status}`);
        }
        return (await response.json()) as IsaacSimMissionConfig;
      })
      .catch((error) => {
        missionConfigPromise = null;
        throw error;
      });
  }

  return missionConfigPromise;
}

// Stage-local trunk centers dumped by Isaac Sim; the map converts them to
// lat/lon for display. Resolves to an empty field if the dump is unavailable.
export type TreeFieldResponse = {
  centers: Array<{ x: number; y: number }>;
  radii: number[];
  // Routing clearance and canopy top from the spawn dump; null when unavailable.
  clearanceM: number | null;
  canopyTopM: number | null;
};

export function loadTreeField(): Promise<TreeFieldResponse> {
  return fetch(TREE_FIELD_URL, { cache: 'no-store' })
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`GET ${TREE_FIELD_URL} failed with status ${response.status}`);
      }
      const data = (await response.json()) as Partial<TreeFieldResponse>;
      return {
        centers: data.centers ?? [],
        radii: data.radii ?? [],
        clearanceM: data.clearanceM ?? null,
        canopyTopM: data.canopyTopM ?? null,
      };
    })
    .catch((error) => {
      console.warn('Failed to load tree field:', error);
      return { centers: [], radii: [], clearanceM: null, canopyTopM: null };
    });
}

function utmZoneFromLon(lon: number): number {
  return Math.floor((lon + 180.0) / 6.0) + 1;
}

function buildUtmProjection(lat: number, lon: number): string {
  const zone = utmZoneFromLon(lon);
  const south = lat < 0 ? ' +south' : '';
  return `+proj=utm +zone=${zone}${south} +datum=WGS84 +units=m +no_defs`;
}

/**
 * Mirrors the runtime GPS conversion path used by Isaac Sim for spawned objects:
 *
 * 1. `spawner.py` constructs `TerrainGeoConverter` from `terrain_config`.
 * 2. `SpawnContext.resolve_position()` converts every GPS spawn into terrain-local XYZ.
 * 3. The ROS pose publishers then emit those terrain-local coordinates directly.
 *
 * The current canonical convention in Isaac Sim is:
 * - `terrain_config.lat/lon` are the AOI center in GPS
 * - terrain-local `(0,0)` is the south-west corner of the terrain mesh
 * - `spawner.py` passes a half-AOI XY offset into `TerrainGeoConverter`
 *
 * The published ROS poses therefore behave like terrain coordinates whose
 * origin is the south-west terrain corner, while the GPS anchor lives at the
 * AOI center.
 *
 * This frontend intentionally mirrors the runtime path, not the Jsonnet helper,
 * because the browser consumes runtime `PoseStamped` messages.
 */
export class IsaacSimCoordinateConverter {
  private readonly geoReference: IsaacSimGeoReference;
  private readonly yawRad: number;
  private readonly yawCos: number;
  private readonly yawSin: number;
  private readonly utmProjection?: string;
  private readonly utmOrigin?: [number, number];

  constructor(geoReference: IsaacSimGeoReference) {
    this.geoReference = geoReference;
    this.yawRad = (geoReference.terrainConfig.yawDeg * Math.PI) / 180.0;
    this.yawCos = Math.cos(this.yawRad);
    this.yawSin = Math.sin(this.yawRad);

    if (geoReference.terrainConfig.useUtm) {
      this.utmProjection = buildUtmProjection(
        geoReference.terrainConfig.lat,
        geoReference.terrainConfig.lon,
      );
      this.utmOrigin = proj4(WGS84_PROJECTION, this.utmProjection, [
        geoReference.terrainConfig.lon,
        geoReference.terrainConfig.lat,
      ]) as [number, number];
    }
  }

  getMapCenterGps(): { lat: number; lon: number } {
    const center = this.getLocalCenter();
    return this.localToLatLon(center.x, center.y);
  }

  getLocalCenter(): LocalPosition {
    const { x, y, z } = this.geoReference.runtimeTerrainOffsetMeters;
    return {
      x: x / this.geoReference.stageMetersPerUnit,
      y: y / this.geoReference.stageMetersPerUnit,
      z: z / this.geoReference.stageMetersPerUnit,
    };
  }

  getCanvasHalfExtentLocalUnits(): number {
    return (
      Math.max(
        this.geoReference.terrainConfig.aoiLengthM,
        this.geoReference.terrainConfig.aoiWidthM,
      ) /
      2.0 /
      this.geoReference.stageMetersPerUnit
    );
  }

  getAoiCornersLatLon(): Array<{ lat: number; lon: number }> {
    const aoiLength = this.geoReference.terrainConfig.aoiLengthM / this.geoReference.stageMetersPerUnit;
    const aoiWidth = this.geoReference.terrainConfig.aoiWidthM / this.geoReference.stageMetersPerUnit;

    return [
      this.localToLatLon(0, 0),
      this.localToLatLon(aoiLength, 0),
      this.localToLatLon(aoiLength, aoiWidth),
      this.localToLatLon(0, aoiWidth),
    ];
  }

  localToLatLon(x: number, y: number): { lat: number; lon: number } {
    const { lat, lon } = this.localToGps(x, y, 0.0);
    return { lat, lon };
  }

  latLonToLocal(lat: number, lon: number, alt = this.geoReference.terrainConfig.originAlt): LocalPosition {
    let east: number;
    let north: number;

    if (this.utmProjection && this.utmOrigin) {
      const [utmX, utmY] = proj4(WGS84_PROJECTION, this.utmProjection, [lon, lat]) as [number, number];
      east = utmX - this.utmOrigin[0];
      north = utmY - this.utmOrigin[1];
    } else {
      const lat0Rad = (this.geoReference.terrainConfig.lat * Math.PI) / 180.0;
      north =
        ((lat - this.geoReference.terrainConfig.lat) * Math.PI * EARTH_RADIUS_M) / 180.0;
      east =
        ((lon - this.geoReference.terrainConfig.lon) *
          Math.PI *
          EARTH_RADIUS_M *
          Math.cos(lat0Rad)) /
        180.0;
    }

    const centeredTerrainX = (this.yawCos * east) + (this.yawSin * north);
    const centeredTerrainY = (-this.yawSin * east) + (this.yawCos * north);
    const centeredTerrainZ = alt - this.geoReference.terrainConfig.originAlt;

    return {
      x:
        (centeredTerrainX + this.geoReference.runtimeTerrainOffsetMeters.x) /
        this.geoReference.stageMetersPerUnit,
      y:
        (centeredTerrainY + this.geoReference.runtimeTerrainOffsetMeters.y) /
        this.geoReference.stageMetersPerUnit,
      z:
        (centeredTerrainZ + this.geoReference.runtimeTerrainOffsetMeters.z) /
        this.geoReference.stageMetersPerUnit,
    };
  }

  localToGps(x: number, y: number, z: number): { lat: number; lon: number; alt: number } {
    const terrainXMeters = x * this.geoReference.stageMetersPerUnit;
    const terrainYMeters = y * this.geoReference.stageMetersPerUnit;
    const terrainZMeters = z * this.geoReference.stageMetersPerUnit;

    const centeredTerrainX = terrainXMeters - this.geoReference.runtimeTerrainOffsetMeters.x;
    const centeredTerrainY = terrainYMeters - this.geoReference.runtimeTerrainOffsetMeters.y;
    const centeredTerrainZ = terrainZMeters - this.geoReference.runtimeTerrainOffsetMeters.z;

    const east = (this.yawCos * centeredTerrainX) - (this.yawSin * centeredTerrainY);
    const north = (this.yawSin * centeredTerrainX) + (this.yawCos * centeredTerrainY);
    const up = centeredTerrainZ;

    if (this.utmProjection && this.utmOrigin) {
      const [lon, lat] = proj4(this.utmProjection, WGS84_PROJECTION, [
        this.utmOrigin[0] + east,
        this.utmOrigin[1] + north,
      ]) as [number, number];

      return {
        lat,
        lon,
        alt: this.geoReference.terrainConfig.originAlt + up,
      };
    }

    const lat0Rad = (this.geoReference.terrainConfig.lat * Math.PI) / 180.0;
    return {
      lat: this.geoReference.terrainConfig.lat + ((north / EARTH_RADIUS_M) * 180.0) / Math.PI,
      lon:
        this.geoReference.terrainConfig.lon +
        ((east / (EARTH_RADIUS_M * Math.cos(lat0Rad))) * 180.0) / Math.PI,
      alt: this.geoReference.terrainConfig.originAlt + up,
    };
  }
}
