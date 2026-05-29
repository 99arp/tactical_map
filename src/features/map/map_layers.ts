import maplibregl, { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { buildMissionAreaFeatureCollection } from './map_geojson';
import { getAgentIconIdExpression } from './map_agent_icons';

function getAgentLabelColorExpression() {
  return [
    'match',
    ['get', 'type'],
    'drone',
    '#aaffaa',
    'robot',
    '#ffb3ff',
    'human',
    '#aaddff',
    '#ffffff',
  ] as any;
}

export function disableOverviewInteractions(overviewMap: MapLibreMap | null) {
  if (!overviewMap) {
    return;
  }

  overviewMap.boxZoom.disable();
  overviewMap.doubleClickZoom.disable();
  overviewMap.dragPan.disable();
  overviewMap.dragRotate.disable();
  overviewMap.keyboard.disable();
  overviewMap.scrollZoom.disable();
  overviewMap.touchZoomRotate.disable();
}

export function initMainMapSourcesAndLayers(map: MapLibreMap) {
  // Added before the agent layers so trunk dots render beneath agents.
  if (!map.getSource('trees')) {
    map.addSource('trees', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    } as any);
  }

  if (!map.getLayer('tree-points')) {
    map.addLayer({
      id: 'tree-points',
      type: 'circle',
      source: 'trees',
      layout: {
        visibility: 'none',
      },
      paint: {
        'circle-radius': 3,
        'circle-color': '#2e9e5b',
        'circle-stroke-width': 1,
        'circle-stroke-color': '#0c3b1f',
        'circle-opacity': 0.9,
      },
    });
  }

  if (!map.getSource('agents')) {
    map.addSource('agents', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      promoteId: 'name',
    } as any);
  }

  if (!map.getSource('agent-trails')) {
    map.addSource('agent-trails', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      promoteId: 'name',
    } as any);
  }

  if (!map.getSource('drag-preview')) {
    map.addSource('drag-preview', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    } as any);
  }

  if (!map.getLayer('agent-points')) {
    map.addLayer({
      id: 'agent-points',
      type: 'symbol',
      source: 'agents',
      layout: {
        'icon-image': getAgentIconIdExpression(),
        'icon-size': 1,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });
  }

  if (!map.getLayer('agent-labels')) {
    map.addLayer({
      id: 'agent-labels',
      type: 'symbol',
      source: 'agents',
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Open Sans Semibold', 'Arial Unicode MS Bold'],
        'text-size': 12,
        'text-offset': [0, 1.35],
        'text-anchor': 'top',
      },
      paint: {
        'text-color': getAgentLabelColorExpression(),
        'text-halo-color': '#000000',
        'text-halo-width': 1,
      },
    });
  }

  if (!map.getLayer('agent-trails')) {
    map.addLayer({
      id: 'agent-trails',
      type: 'line',
      source: 'agent-trails',
      layout: {
        'line-join': 'round',
        'line-cap': 'round',
        visibility: 'visible',
      },
      paint: {
        'line-color': [
          'match',
          ['get', 'type'],
          'drone',
          '#00ff00',
          'robot',
          '#ff00ff',
          'human',
          '#00ccff',
          '#ffffff',
        ] as any,
        'line-width': 2,
        'line-opacity': 0.7,
      },
    });
  }

  if (!map.getLayer('drag-preview-line')) {
    map.addLayer({
      id: 'drag-preview-line',
      type: 'line',
      source: 'drag-preview',
      filter: ['==', ['geometry-type'], 'LineString'],
      paint: {
        'line-color': '#ffd166',
        'line-width': 2,
        'line-dasharray': [2, 2],
        'line-opacity': 0.95,
      },
    });
  }

  if (!map.getLayer('drag-preview-point')) {
    map.addLayer({
      id: 'drag-preview-point',
      type: 'circle',
      source: 'drag-preview',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 7,
        'circle-color': '#ffd166',
        'circle-stroke-width': 2,
        'circle-stroke-color': '#000000',
      },
    });
  }
}

export function initOverviewSourcesAndLayers(
  map: MapLibreMap,
  missionAreaCoordinates: [number, number][],
) {
  if (!map.getSource('overview-mission-area')) {
    map.addSource('overview-mission-area', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    } as any);
  }

  if (!map.getSource('overview-viewport')) {
    map.addSource('overview-viewport', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    } as any);
  }

  if (!map.getSource('overview-agents')) {
    map.addSource('overview-agents', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    } as any);
  }

  if (!map.getLayer('overview-mission-area-fill')) {
    map.addLayer({
      id: 'overview-mission-area-fill',
      type: 'fill',
      source: 'overview-mission-area',
      paint: {
        'fill-color': '#82faff',
        'fill-opacity': 0.08,
      },
    });
  }

  if (!map.getLayer('overview-mission-area-outline')) {
    map.addLayer({
      id: 'overview-mission-area-outline',
      type: 'line',
      source: 'overview-mission-area',
      paint: {
        'line-color': '#82faff',
        'line-width': 2,
        'line-opacity': 0.9,
      },
    });
  }

  if (!map.getLayer('overview-viewport-fill')) {
    map.addLayer({
      id: 'overview-viewport-fill',
      type: 'fill',
      source: 'overview-viewport',
      paint: {
        'fill-color': '#ffd166',
        'fill-opacity': 0.14,
      },
    });
  }

  if (!map.getLayer('overview-viewport-outline')) {
    map.addLayer({
      id: 'overview-viewport-outline',
      type: 'line',
      source: 'overview-viewport',
      paint: {
        'line-color': '#ffd166',
        'line-width': 2,
        'line-opacity': 0.95,
      },
    });
  }

  if (!map.getLayer('overview-agent-points')) {
    map.addLayer({
      id: 'overview-agent-points',
      type: 'symbol',
      source: 'overview-agents',
      layout: {
        'icon-image': getAgentIconIdExpression(),
        'icon-size': 0.68,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });
  }

  const missionAreaSource = map.getSource('overview-mission-area') as GeoJSONSource | undefined;
  missionAreaSource?.setData(buildMissionAreaFeatureCollection(missionAreaCoordinates) as any);
}

export function initTerrain(
  map: MapLibreMap,
  terrainControlAdded: boolean,
) {
  const demTiles = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

  if (!map.getSource('terrainSource')) {
    map.addSource('terrainSource', {
      type: 'raster-dem',
      tiles: [demTiles],
      tileSize: 256,
      maxzoom: 15,
      encoding: 'terrarium',
    } as any);
  }

  if (!map.getSource('hillshadeSource')) {
    map.addSource('hillshadeSource', {
      type: 'raster-dem',
      tiles: [demTiles],
      tileSize: 256,
      maxzoom: 15,
      encoding: 'terrarium',
    } as any);
  }

  map.setTerrain({ source: 'terrainSource', exaggeration: 1.0 } as any);

  if (!map.getLayer('hills')) {
    const beforeId = map.getLayer('agent-points') ? 'agent-points' : undefined;
    map.addLayer(
      {
        id: 'hills',
        type: 'hillshade',
        source: 'hillshadeSource',
        paint: { 'hillshade-shadow-color': '#473B24' },
      } as any,
      beforeId,
    );
  }

  if (!map.getLayer('sky')) {
    map.addLayer({
      id: 'sky',
      type: 'sky',
      paint: {
        'sky-type': 'atmosphere',
        'sky-atmosphere-sun-intensity': 12,
      },
    } as any);
  }

  if (!terrainControlAdded) {
    map.addControl(
      new maplibregl.TerrainControl({
        source: 'terrainSource',
        exaggeration: 1.0,
      }),
      'top-right',
    );
    return true;
  }

  return false;
}
