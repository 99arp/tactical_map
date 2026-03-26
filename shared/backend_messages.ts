import type {
  AgentPosition,
  DroneStatus,
  RosConnectionState,
} from './telemetry';

export type CameraImagePayload = {
  header: unknown;
  height: number;
  width: number;
  encoding: string;
  is_bigendian: number;
  step: number;
  data: string | Uint8Array;
};

export type RosConnectionStatusMessage = {
  type: 'rosConnectionStatus';
  state: RosConnectionState;
  message: string;
};

export type AgentPositionMessage = {
  type: 'agentPosition';
  agentName: string;
  position: AgentPosition;
};

export type CameraImageMessage = {
  type: 'cameraImage';
  eventName: string;
  detail: CameraImagePayload;
};

export type DroneStatusMessage = {
  type: 'droneStatus';
  agentName: string;
  status: DroneStatus;
};

export type BackendMessage =
  | RosConnectionStatusMessage
  | AgentPositionMessage
  | CameraImageMessage
  | DroneStatusMessage;
