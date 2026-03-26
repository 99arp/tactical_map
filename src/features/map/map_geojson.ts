import { IsaacSimCoordinateConverter } from '../../mission/isaacsim_mission';
import type { AgentState, DragState } from './map_types';

const SMOOTH_WINDOW = 5;

function isValidLatLon(lat: number, lon: number) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  );
}

export function buildMissionAreaCoordinates(
  coordinateConverter: IsaacSimCoordinateConverter,
): [number, number][] {
  const coordinates = coordinateConverter
    .getAoiCornersLatLon()
    .map((point) => [point.lon, point.lat] as [number, number]);

  if (coordinates.length > 0) {
    coordinates.push([...coordinates[0]] as [number, number]);
  }

  return coordinates;
}

export function getMissionAreaBounds(coordinates: [number, number][]) {
  const longitudes = coordinates.map((coordinate) => coordinate[0]);
  const latitudes = coordinates.map((coordinate) => coordinate[1]);

  return [
    [Math.min(...longitudes), Math.min(...latitudes)],
    [Math.max(...longitudes), Math.max(...latitudes)],
  ] as [[number, number], [number, number]];
}

export function buildDragPreviewFeatureCollection(dragState: DragState | null) {
  if (!dragState) {
    return { type: 'FeatureCollection', features: [] };
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            [dragState.origin.lon, dragState.origin.lat],
            [dragState.target.lon, dragState.target.lat],
          ],
        },
        properties: {
          name: dragState.agentName,
        },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [dragState.target.lon, dragState.target.lat],
        },
        properties: {
          name: dragState.agentName,
        },
      },
    ],
  };
}

export function buildOverviewViewportFeatureCollection(bounds: {
  getWest(): number;
  getSouth(): number;
  getEast(): number;
  getNorth(): number;
}) {
  const viewportCoordinates: [number, number][] = [
    [bounds.getWest(), bounds.getSouth()],
    [bounds.getEast(), bounds.getSouth()],
    [bounds.getEast(), bounds.getNorth()],
    [bounds.getWest(), bounds.getNorth()],
    [bounds.getWest(), bounds.getSouth()],
  ];

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [viewportCoordinates],
        },
        properties: {},
      },
    ],
  };
}

export function buildMissionAreaFeatureCollection(missionAreaCoordinates: [number, number][]) {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [missionAreaCoordinates],
        },
        properties: {},
      },
    ],
  };
}

export function buildAgentFeatureCollections(
  agents: AgentState[],
  coordinateConverter: IsaacSimCoordinateConverter,
  debugMode: boolean,
) {
  const agentFeatures: any[] = [];
  const trailFeatures: any[] = [];
  let initialCenter: { lat: number; lon: number } | null = null;

  for (const agent of agents) {
    const window = agent.history.slice(-SMOOTH_WINDOW);
    const sampleWindow = window.length > 0 ? window : [agent.position];

    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (const position of sampleWindow) {
      sumX += position.x;
      sumY += position.y;
      sumZ += position.z;
    }

    const avgX = sumX / sampleWindow.length;
    const avgY = sumY / sampleWindow.length;
    const avgZ = sumZ / sampleWindow.length;
    const latLon = coordinateConverter.localToLatLon(avgX, avgY);

    if (!isValidLatLon(latLon.lat, latLon.lon)) {
      continue;
    }

    initialCenter ??= latLon;

    agentFeatures.push({
      id: agent.name,
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [latLon.lon, latLon.lat] },
      properties: {
        name: agent.name,
        type: agent.type,
        altitude: avgZ,
      },
    });

    if (agent.history.length >= 2 && (debugMode || agent.showTrail)) {
      const coordinates: [number, number][] = [];

      for (const position of agent.history) {
        const pointLatLon = coordinateConverter.localToLatLon(position.x, position.y);
        if (!isValidLatLon(pointLatLon.lat, pointLatLon.lon)) {
          continue;
        }
        coordinates.push([pointLatLon.lon, pointLatLon.lat]);
      }

      if (coordinates.length >= 2) {
        trailFeatures.push({
          id: agent.name,
          type: 'Feature',
          geometry: { type: 'LineString', coordinates },
          properties: { name: agent.name, type: agent.type },
        });
      }
    }
  }

  return {
    agentFeatures,
    trailFeatures,
    initialCenter,
  };
}
