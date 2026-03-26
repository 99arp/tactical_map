import type { TargetFrame } from './agent_control.ts';

export type AgentKind = 'drone' | 'robot' | 'human';

export type AgentRosTopicDescriptor = {
  label: string;
  topic: string;
};

export type AgentControlDescriptor = {
  interfaceType: 'ros_action';
  interfaceName: string;
  backendType: 'mavlink' | 'ros_topic';
  backendTarget: string;
  targetFrame: TargetFrame;
};

export type AgentDetailsCatalogEntry = {
  agentName: string;
  agentType: AgentKind;
  rosTopics: AgentRosTopicDescriptor[];
  control: AgentControlDescriptor | null;
  vehicleId: number | null;
};
