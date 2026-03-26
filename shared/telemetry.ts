export type AgentPosition = {
  x: number;
  y: number;
  z: number;
};

export type AgentPositionDict = Record<string, AgentPosition>;

export type RosConnectionState = 'connecting' | 'connected' | 'error' | 'closed';

export type RosConnectionStatus = {
  state: RosConnectionState;
  message: string;
};

export type DroneStatus = {
  armed: boolean | null;
  readyToTakeoff: boolean | null;
  landedState: 'unknown' | 'on_ground' | 'in_air' | 'takeoff' | 'landing';
  autopilotState: string;
  issueSeverity: 'none' | 'warning' | 'error';
  issueText: string | null;
};
