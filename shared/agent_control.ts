export type TargetFrame = 'isaacsim_local' | 'wgs84';

export type AgentCommandCapability = {
  agentName: string;
  draggable: boolean;
  targetFrame: TargetFrame;
  requiresAltitudePrompt: boolean;
};

export type LocalFrameAgentTargetCommand = {
  frame: 'isaacsim_local';
  x: number;
  y: number;
  z: number;
};

export type Wgs84AgentTargetCommand = {
  frame: 'wgs84';
  lat: number;
  lon: number;
  relativeAltMeters: number;
};

export type AgentTargetCommand =
  | LocalFrameAgentTargetCommand
  | Wgs84AgentTargetCommand;
