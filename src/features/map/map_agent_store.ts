import AgentTypeGuesser from '../agents/agent_type_guesser';
import type { AgentPosition, AgentPositionDict, AgentState, AgentType } from './map_types';

const MAX_HISTORY_POINTS = 100;
const ZERO_EPS = 1e-6;
const DROP_ZERO_SAMPLES_AFTER_FIRST = true;
const MAX_JUMP_METERS = 10;
const MAX_SPEED_MPS = 25;
const MIN_MOVE_METERS = 0.01;

function shouldRejectMovementSample(
  agentType: AgentType,
  distanceMeters: number,
  speedMetersPerSecond: number,
) {
  if (agentType === 'drone') {
    return false;
  }

  return distanceMeters > MAX_JUMP_METERS || speedMetersPerSecond > MAX_SPEED_MPS;
}

export class MapAgentStore {
  private readonly guesser = new AgentTypeGuesser();
  private readonly agents: Record<string, AgentState> = {};

  getAgent(agentName: string) {
    return this.agents[agentName];
  }

  getAgents() {
    return Object.values(this.agents);
  }

  markTrailVisible(agentName: string) {
    const agent = this.agents[agentName];
    if (agent) {
      agent.showTrail = true;
    }
  }

  updatePositions(newAgents: AgentPositionDict, nowMs = performance.now()) {
    let changed = false;

    for (const [name, position] of Object.entries(newAgents)) {
      if (!this.isFinitePosition(position)) {
        continue;
      }

      let agent = this.agents[name];
      if (!agent) {
        agent = this.agents[name] = {
          name,
          type: this.guesser.guess(name),
          position: { ...position },
          history: [],
          lastGoodAtMs: nowMs,
          showTrail: false,
        };
        changed = true;
      }

      if (DROP_ZERO_SAMPLES_AFTER_FIRST && agent.history.length > 0) {
        if (Math.abs(position.x) < ZERO_EPS && Math.abs(position.y) < ZERO_EPS) {
          continue;
        }
      }

      const last =
        agent.history.length > 0 ? agent.history[agent.history.length - 1] : agent.position;
      const dx = position.x - last.x;
      const dy = position.y - last.y;
      const distanceMeters = Math.hypot(dx, dy);

      if (distanceMeters < MIN_MOVE_METERS && agent.history.length > 0) {
        agent.position = { ...last };
        continue;
      }

      const deltaSeconds = Math.max(1e-3, (nowMs - agent.lastGoodAtMs) / 1000);
      const speedMetersPerSecond = distanceMeters / deltaSeconds;
      if (shouldRejectMovementSample(agent.type, distanceMeters, speedMetersPerSecond)) {
        continue;
      }

      agent.position = { ...position };
      agent.lastGoodAtMs = nowMs;
      agent.history.push({ ...position });
      if (agent.history.length > MAX_HISTORY_POINTS) {
        agent.history.shift();
      }
      changed = true;
    }

    return changed;
  }

  private isFinitePosition(position: AgentPosition) {
    return (
      Number.isFinite(position.x) &&
      Number.isFinite(position.y) &&
      Number.isFinite(position.z)
    );
  }
}
