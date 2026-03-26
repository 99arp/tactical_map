import type { AgentPosition, AgentPositionDict } from '../../../shared/telemetry';

export type { AgentPosition, AgentPositionDict };

export type AgentType = 'drone' | 'robot' | 'human';

export type GeoPoint = {
  lat: number;
  lon: number;
};

export type AgentState = {
  name: string;
  type: AgentType;
  position: AgentPosition;
  history: AgentPosition[];
  lastGoodAtMs: number;
  showTrail: boolean;
};

export type DragState = {
  agentName: string;
  origin: GeoPoint;
  target: GeoPoint;
  hasMoved: boolean;
  pointerId: number | null;
};
