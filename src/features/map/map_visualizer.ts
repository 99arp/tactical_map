import maplibregl, { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import {
  IsaacSimCoordinateConverter,
  loadTreeField,
  type TreeFieldResponse,
} from '../../mission/isaacsim_mission';
import { defaultBaseMapId, getBaseMapStyle } from './map_config';
import type { BaseMapId } from './map_config';
import { MapAgentStore } from './map_agent_store';
import {
  buildAgentFeatureCollections,
  buildMissionAreaCoordinates,
  buildOverviewViewportFeatureCollection,
  getMissionAreaBounds,
} from './map_geojson';
import { MapInteractionController } from './map_interactions';
import {
  disableOverviewInteractions,
  initMainMapSourcesAndLayers,
  initOverviewSourcesAndLayers,
  initTerrain,
} from './map_layers';
import { ensureAgentIcons } from './map_agent_icons';
import RosService from '../../services/ros_subscriber';
import type { AgentCommandCapability } from '../../../shared/agent_control';
import type { AgentPositionDict } from './map_types';

const OVERVIEW_CONTAINER_ID = 'overview-map';
const OVERVIEW_SHELL_ID = 'overview-map-shell';

class MapVisualizer {
  private readonly coordinateConverter: IsaacSimCoordinateConverter;
  private readonly missionAreaCoordinates: [number, number][];
  private readonly agentStore = new MapAgentStore();
  private readonly controlCapabilitiesByAgent: Map<string, AgentCommandCapability>;

  private readonly map: MapLibreMap;
  private readonly overviewMap: MapLibreMap;
  private readonly interactions: MapInteractionController;

  private currentBaseMapId: BaseMapId = defaultBaseMapId;
  private terrainControlAdded = false;
  private rafPending = false;
  private didInitialCenter = false;
  private debugMode = false;
  private treesVisible = false;
  private treeField: TreeFieldResponse | null = null;
  private treeFeatures: { type: 'FeatureCollection'; features: any[] } = {
    type: 'FeatureCollection',
    features: [],
  };

  constructor(
    containerId: string,
    rosService: RosService,
    coordinateConverter: IsaacSimCoordinateConverter,
    controlCapabilities: AgentCommandCapability[] = [],
    onAgentInspect?: (agentName: string) => void,
  ) {
    this.coordinateConverter = coordinateConverter;
    this.controlCapabilitiesByAgent = new Map(
      controlCapabilities.map((capability) => [capability.agentName, capability] as const),
    );
    this.missionAreaCoordinates = buildMissionAreaCoordinates(this.coordinateConverter);

    const container = document.getElementById(containerId);
    if (!container) {
      throw new Error(`Map container with id "${containerId}" not found`);
    }

    const mapWrapper = container.parentElement;
    if (!mapWrapper) {
      throw new Error(`Map container "${containerId}" does not have a parent wrapper`);
    }

    const overviewContainer = this.ensureOverviewContainer(mapWrapper);
    const mapCenter = this.coordinateConverter.getMapCenterGps();

    this.map = new maplibregl.Map({
      container,
      style: getBaseMapStyle(this.currentBaseMapId),
      center: [mapCenter.lon, mapCenter.lat],
      zoom: 16,
      attributionControl: false,
      maxPitch: 85,
      dragRotate: false,
    }) as MapLibreMap;
    this.map.addControl(new maplibregl.NavigationControl(), 'top-right');

    this.overviewMap = new maplibregl.Map({
      container: overviewContainer,
      style: getBaseMapStyle(this.currentBaseMapId),
      center: [mapCenter.lon, mapCenter.lat],
      zoom: 12,
      attributionControl: false,
      dragRotate: false,
    }) as MapLibreMap;
    disableOverviewInteractions(this.overviewMap);

    this.interactions = new MapInteractionController({
      map: this.map,
      mapWrapper,
      rosService,
      coordinateConverter: this.coordinateConverter,
      controlCapabilitiesByAgent: this.controlCapabilitiesByAgent,
      getAgent: (agentName) => this.agentStore.getAgent(agentName),
      markTrailVisible: (agentName) => this.agentStore.markTrailVisible(agentName),
      getTreeField: () => this.treeField,
      onAgentInspect,
      onRequestUpdate: () => this.requestUpdate(),
    });

    this.map.on('style.load', () => {
      void this.handleMainStyleLoad();
    });

    this.map.on('move', () => {
      this.updateOverviewViewportSource();
    });

    this.overviewMap.on('style.load', () => {
      void this.handleOverviewStyleLoad();
    });

    rosService.addEventListener('agentPositions', (event: Event) => {
      const positions = (event as CustomEvent<AgentPositionDict>).detail;
      if (this.agentStore.updatePositions(positions)) {
        this.requestUpdate();
      }
    });

    void this.loadTrees();
  }

  setBaseMap(id: BaseMapId) {
    if (id === this.currentBaseMapId) {
      return;
    }

    this.currentBaseMapId = id;
    this.map.setStyle(getBaseMapStyle(id));
    this.overviewMap.setStyle(getBaseMapStyle(id));
  }

  setDebugMode(on: boolean) {
    this.debugMode = on;
    this.requestUpdate();
  }

  setTreesVisible(on: boolean) {
    this.treesVisible = on;
    if (this.map.getLayer('tree-points')) {
      this.map.setLayoutProperty('tree-points', 'visibility', on ? 'visible' : 'none');
    }
  }

  private async loadTrees() {
    const field = await loadTreeField();
    this.treeField = field;
    this.treeFeatures = {
      type: 'FeatureCollection',
      features: field.centers.map((center) => {
        const { lat, lon } = this.coordinateConverter.localToLatLon(center.x, center.y);
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lon, lat] },
          properties: {},
        };
      }),
    };
    this.applyTreeData();
  }

  private applyTreeData() {
    const source = this.map.getSource('trees') as GeoJSONSource | undefined;
    source?.setData(this.treeFeatures as any);
    if (this.map.getLayer('tree-points')) {
      this.map.setLayoutProperty(
        'tree-points',
        'visibility',
        this.treesVisible ? 'visible' : 'none',
      );
    }
  }

  private async handleMainStyleLoad() {
    await ensureAgentIcons(this.map);
    initMainMapSourcesAndLayers(this.map);
    this.terrainControlAdded =
      initTerrain(this.map, this.terrainControlAdded) || this.terrainControlAdded;
    this.interactions.bindInteractionHandlers();
    this.updateSourcesFromState();
    this.applyTreeData();
    this.interactions.refreshDragPreview();
    this.updateOverviewViewportSource();
  }

  private async handleOverviewStyleLoad() {
    await ensureAgentIcons(this.overviewMap);
    initOverviewSourcesAndLayers(this.overviewMap, this.missionAreaCoordinates);
    this.fitOverviewToMission();
    this.updateOverviewViewportSource();
    this.updateOverviewAgentSource();
  }

  private ensureOverviewContainer(mapWrapper: HTMLElement): HTMLElement {
    let shell = mapWrapper.querySelector(`#${OVERVIEW_SHELL_ID}`) as HTMLDivElement | null;
    if (!shell) {
      shell = document.createElement('div');
      shell.id = OVERVIEW_SHELL_ID;

      const title = document.createElement('div');
      title.className = 'overview-map-title';
      title.textContent = 'Mission Area';

      const container = document.createElement('div');
      container.id = OVERVIEW_CONTAINER_ID;

      shell.append(title, container);
      mapWrapper.append(shell);
    }

    const container = shell.querySelector(`#${OVERVIEW_CONTAINER_ID}`) as HTMLDivElement | null;
    if (!container) {
      throw new Error('Failed to create overview map container');
    }

    return container;
  }

  private fitOverviewToMission() {
    if (this.missionAreaCoordinates.length < 4) {
      return;
    }

    this.overviewMap.fitBounds(getMissionAreaBounds(this.missionAreaCoordinates), {
      padding: 18,
      duration: 0,
      maxZoom: 15,
    });
  }

  private updateOverviewViewportSource() {
    const source = this.overviewMap.getSource('overview-viewport') as GeoJSONSource | undefined;
    if (!source) {
      return;
    }

    source.setData(buildOverviewViewportFeatureCollection(this.map.getBounds()) as any);
  }

  private updateOverviewAgentSource(features: any[] = []) {
    const source = this.overviewMap.getSource('overview-agents') as GeoJSONSource | undefined;
    source?.setData({
      type: 'FeatureCollection',
      features,
    } as any);
  }

  private requestUpdate() {
    if (this.rafPending) {
      return;
    }

    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.updateSourcesFromState();
      this.updateOverviewViewportSource();
    });
  }

  private updateSourcesFromState() {
    const agentsSource = this.map.getSource('agents') as GeoJSONSource | undefined;
    const trailsSource = this.map.getSource('agent-trails') as GeoJSONSource | undefined;
    if (!agentsSource || !trailsSource) {
      return;
    }

    const { agentFeatures, trailFeatures, initialCenter } = buildAgentFeatureCollections(
      this.agentStore.getAgents(),
      this.coordinateConverter,
      this.debugMode,
    );

    if (initialCenter && !this.didInitialCenter) {
      this.didInitialCenter = true;
      this.map.jumpTo({
        center: [initialCenter.lon, initialCenter.lat],
        zoom: this.map.getZoom(),
      });
    }

    agentsSource.setData({
      type: 'FeatureCollection',
      features: agentFeatures,
    } as any);
    trailsSource.setData({
      type: 'FeatureCollection',
      features: trailFeatures,
    } as any);
    this.updateOverviewAgentSource(agentFeatures);
  }
}

export default MapVisualizer;
