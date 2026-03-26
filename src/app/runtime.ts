import AgentDetailsPanel from '../features/agents/agent_details_panel';
import MapVisualizer from '../features/map/map_visualizer';
import {
  getAgentDetailsCatalog,
  IsaacSimCoordinateConverter,
  type IsaacSimMissionConfig,
} from '../mission/isaacsim_mission';
import RosService from '../services/ros_subscriber';
import { DroneDashboardController } from './drone_dashboard';

export type AppRuntime = {
  coordinateConverter: IsaacSimCoordinateConverter;
  rosService: RosService;
  droneDashboard: DroneDashboardController;
  agentDetailsPanel: AgentDetailsPanel;
  mapVisualizer: MapVisualizer;
};

export function createAppRuntime(missionConfig: IsaacSimMissionConfig): AppRuntime {
  const coordinateConverter = new IsaacSimCoordinateConverter(missionConfig.geoReference);
  const rosService = new RosService();
  const droneDashboard = new DroneDashboardController(missionConfig);
  const agentDetailsPanel = new AgentDetailsPanel(
    'agent-details-panel',
    getAgentDetailsCatalog(missionConfig),
    coordinateConverter,
  );
  const mapVisualizer = new MapVisualizer(
    'map-container',
    rosService,
    coordinateConverter,
    missionConfig.controlCapabilities ?? [],
    (agentName) => {
      agentDetailsPanel.selectAgent(agentName);
    },
  );

  return {
    coordinateConverter,
    rosService,
    droneDashboard,
    agentDetailsPanel,
    mapVisualizer,
  };
}
