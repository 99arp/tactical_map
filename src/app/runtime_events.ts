import type { AgentPositionDict, DroneStatus, RosConnectionStatus } from '../../shared/telemetry';
import type AgentDetailsPanel from '../features/agents/agent_details_panel';
import type RosService from '../services/ros_subscriber';
import type { ConnectionStatusIndicator } from './connection_status';
import type { DroneDashboardController } from './drone_dashboard';

export function bindRosConnectionStatusIndicator(
  rosService: RosService,
  connectionStatus: ConnectionStatusIndicator,
) {
  rosService.addEventListener('rosConnectionStatus', (event: Event) => {
    const detail = (event as CustomEvent<RosConnectionStatus>).detail;
    connectionStatus.update(detail);
  });
}

export function bindDroneStatusUpdates(
  rosService: RosService,
  droneDashboard: DroneDashboardController,
  agentDetailsPanel: AgentDetailsPanel,
) {
  rosService.addEventListener('droneStatus', (event: Event) => {
    const detail = (event as CustomEvent<{ agentName: string; status: DroneStatus }>).detail;
    droneDashboard.updateStatus(detail.agentName, detail.status);
    agentDetailsPanel.updateDroneStatus(detail.agentName, detail.status);
  });
}

export function bindAgentPositionUpdates(
  rosService: RosService,
  agentDetailsPanel: AgentDetailsPanel,
) {
  rosService.addEventListener('agentPositions', (event: Event) => {
    const positions = (event as CustomEvent<AgentPositionDict>).detail;
    for (const [agentName, position] of Object.entries(positions)) {
      agentDetailsPanel.updateAgentPosition(agentName, position);
    }
  });
}
