import ImageVisualizer from '../features/camera/image_visualizer';
import type { BaseMapId } from '../features/map/map_config';
import type { IsaacSimCoordinateConverter } from '../mission/isaacsim_mission';
import type RosService from '../services/ros_subscriber';
import { CanvasXyView } from './canvas_xy_view';
import type MapVisualizer from '../features/map/map_visualizer';

export function initializeCameraFeeds(rosService: RosService) {
  new ImageVisualizer('imageCanvasOne', rosService, 'cameraImageOne');
  new ImageVisualizer('imageCanvasTwo', rosService, 'cameraImageTwo');
}

export function bindImageAnalysisPanels(rosService: RosService) {
  const analysisDisplayOne = document.getElementById('analysisDisplayOne');
  if (analysisDisplayOne instanceof HTMLDivElement) {
    rosService.addEventListener('imageAnalysis', (event: Event) => {
      analysisDisplayOne.textContent = JSON.stringify(
        (event as CustomEvent<unknown>).detail,
        null,
        2,
      );
    });
  }

  const analysisDisplayTwo = document.getElementById('analysisDisplayTwo');
  if (analysisDisplayTwo instanceof HTMLDivElement) {
    rosService.addEventListener('imageAnalysisTwo', (event: Event) => {
      analysisDisplayTwo.textContent = JSON.stringify(
        (event as CustomEvent<unknown>).detail,
        null,
        2,
      );
    });
  }
}

export function bindMissionCompleteIndicator(rosService: RosService) {
  const missionStatusCircle = document.getElementById('missionStatusCircle');
  if (!(missionStatusCircle instanceof HTMLSpanElement)) {
    return;
  }

  rosService.addEventListener('missionComplete', (event: Event) => {
    const message = (event as CustomEvent<{ data: boolean }>).detail;
    missionStatusCircle.classList.toggle('complete', Boolean(message?.data));
  });
}

export function bindMapControls(mapVisualizer: MapVisualizer) {
  const debugToggle = document.getElementById('debugToggle');
  if (debugToggle instanceof HTMLInputElement) {
    debugToggle.addEventListener('change', () => {
      mapVisualizer.setDebugMode(debugToggle.checked);
    });
  }

  const baseMapSelect = document.getElementById('baseMapSelect');
  if (baseMapSelect instanceof HTMLSelectElement) {
    baseMapSelect.addEventListener('change', () => {
      mapVisualizer.setBaseMap(baseMapSelect.value as BaseMapId);
    });
  }

  const treesToggle = document.getElementById('treesToggle');
  if (treesToggle instanceof HTMLInputElement) {
    treesToggle.addEventListener('change', () => {
      mapVisualizer.setTreesVisible(treesToggle.checked);
    });
  }
}

export function initializeCanvasView(
  rosService: RosService,
  coordinateConverter: IsaacSimCoordinateConverter,
) {
  const viewModeSelect = document.getElementById('viewModeSelect');
  const mapContainer = document.getElementById('map-container');
  const canvas = document.getElementById('mapCanvas');
  if (
    !(viewModeSelect instanceof HTMLSelectElement) ||
    !(mapContainer instanceof HTMLDivElement) ||
    !(canvas instanceof HTMLCanvasElement)
  ) {
    return;
  }

  const canvasView = new CanvasXyView({
    rosService,
    coordinateConverter,
    viewModeSelect,
    mapContainer,
    canvas,
  });
  canvasView.initialize();
}
