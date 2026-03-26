import { ConnectionStatusIndicator } from './connection_status';
import { createAppRuntime } from './runtime';
import {
  bindAgentPositionUpdates,
  bindDroneStatusUpdates,
  bindRosConnectionStatusIndicator,
} from './runtime_events';
import {
  bindImageAnalysisPanels,
  bindMapControls,
  bindMissionCompleteIndicator,
  initializeCameraFeeds,
  initializeCanvasView,
} from './startup_views';
import { loadIsaacSimMissionConfig } from '../mission/isaacsim_mission';

export async function bootstrapApp() {
  const connectionStatus = new ConnectionStatusIndicator();
  connectionStatus.updateState('connecting', 'ROS: loading mission config');

  try {
    const missionConfig = await loadIsaacSimMissionConfig();
    const runtime = createAppRuntime(missionConfig);

    bindRosConnectionStatusIndicator(runtime.rosService, connectionStatus);
    bindDroneStatusUpdates(
      runtime.rosService,
      runtime.droneDashboard,
      runtime.agentDetailsPanel,
    );
    bindAgentPositionUpdates(runtime.rosService, runtime.agentDetailsPanel);

    initializeCameraFeeds(runtime.rosService);
    bindImageAnalysisPanels(runtime.rosService);
    bindMissionCompleteIndicator(runtime.rosService);
    bindMapControls(runtime.mapVisualizer);
    initializeCanvasView(runtime.rosService, runtime.coordinateConverter);
  } catch (error) {
    console.error('Failed to bootstrap tactical map:', error);
    const message = error instanceof Error ? error.message : String(error);
    connectionStatus.updateState('error', `Startup failed: ${message}`);
  }
}
