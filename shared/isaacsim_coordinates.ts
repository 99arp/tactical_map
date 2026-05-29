import proj4 from 'proj4';

const WGS84_PROJECTION = 'WGS84';
const EARTH_RADIUS_M = 6378137.0;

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

export type LocalPosition = {
  x: number;
  y: number;
  z: number;
};

export function createPegasusWorldGeoReference(
  geoReference: IsaacSimGeoReference,
): IsaacSimGeoReference {
  return {
    ...geoReference,
    terrainConfig: {
      ...geoReference.terrainConfig,
      useUtm: false,
    },
    runtimeTerrainOffsetMeters: {
      x: 0,
      y: 0,
      z: geoReference.runtimeTerrainOffsetMeters.z,
    },
    runtimeNotes: [
      ...geoReference.runtimeNotes,
      'Pegasus/PX4 GPS uses the simulated world origin at (0,0,0) and a true-north local projection, so tactical-map uses zero XY offset and disables UTM when translating MAVLink GPS to stage-local coordinates.',
    ],
  };
}

function utmZoneFromLon(lon: number): number {
  return Math.floor((lon + 180.0) / 6.0) + 1;
}

function buildUtmProjection(lat: number, lon: number): string {
  const zone = utmZoneFromLon(lon);
  const south = lat < 0 ? ' +south' : '';
  return `+proj=utm +zone=${zone}${south} +datum=WGS84 +units=m +no_defs`;
}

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
    const aoiLength =
      this.geoReference.terrainConfig.aoiLengthM / this.geoReference.stageMetersPerUnit;
    const aoiWidth =
      this.geoReference.terrainConfig.aoiWidthM / this.geoReference.stageMetersPerUnit;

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

  latLonToLocal(
    lat: number,
    lon: number,
    alt = this.geoReference.terrainConfig.originAlt,
  ): LocalPosition {
    let east: number;
    let north: number;

    if (this.utmProjection && this.utmOrigin) {
      const [utmX, utmY] = proj4(WGS84_PROJECTION, this.utmProjection, [
        lon,
        lat,
      ]) as [number, number];
      east = utmX - this.utmOrigin[0];
      north = utmY - this.utmOrigin[1];
    } else {
      const lat0Rad = (this.geoReference.terrainConfig.lat * Math.PI) / 180.0;
      north = ((lat - this.geoReference.terrainConfig.lat) * Math.PI * EARTH_RADIUS_M) / 180.0;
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
