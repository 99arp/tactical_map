export const AGENT_TARGET_ACTION_NAME = '/tactical_map/command_agent_target';
export const AGENT_CAPABILITIES_SERVICE_NAME = '/tactical_map/list_agent_command_capabilities';

export function getAgentPoseTopic(agentName: string) {
  return `/${agentName}/pose`;
}

export function getDroneStatusTopic(agentName: string) {
  return `/${agentName}/status`;
}
