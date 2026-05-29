import process from 'node:process';
import rclnodejs from 'rclnodejs';
import {
  loadMissionConfigFromIsaacSim,
  type IsaacSimMissionConfig,
  type MavlinkTargetCommandSubscription,
  type RosTargetCommandSubscription,
} from './mission-config.ts';
import {
  Px4GuidedController,
  type DroneStatusSample,
  type DroneTelemetrySample,
} from './mavlink.ts';
import type { AgentCommandCapability } from '../shared/agent_control.ts';
import {
  IsaacSimCoordinateConverter,
  createPegasusWorldGeoReference,
} from '../shared/isaacsim_coordinates.ts';
import { routeAround } from '../shared/tree_avoidance.ts';
import { TreeFieldSource } from './tree_field.ts';
import type {
  AgentTargetCommand,
  LocalFrameAgentTargetCommand,
  Wgs84AgentTargetCommand,
} from '../shared/agent_control.ts';
import {
  AGENT_CAPABILITIES_SERVICE_NAME,
  AGENT_TARGET_ACTION_NAME,
  getAgentPoseTopic,
  getDroneStatusTopic,
} from '../shared/control_contract.ts';

const DroneStatusType = 'tactical_map_interfaces/msg/DroneStatus' as any;
const ListAgentCommandCapabilitiesType =
  'tactical_map_interfaces/srv/ListAgentCommandCapabilities' as any;
const CommandAgentTargetType = 'tactical_map_interfaces/action/CommandAgentTarget' as any;

// How close (XY metres, stage-local) the drone must get to a routed waypoint
// before we dispatch the next leg of a tree-avoiding path.
const WAYPOINT_ARRIVAL_RADIUS_M = Number(process.env.DRONE_WAYPOINT_ARRIVAL_RADIUS_M ?? 2.5);

type CommandExecutionResult = {
  backendName: string;
  message: string;
};

// A routed leg: stage-local XY (for arrival checks) plus the PX4-frame GPS we
// command. Altitude is constant across a path so only lat/lon vary per leg.
type PathWaypoint = {
  localX: number;
  localY: number;
  lat: number;
  lon: number;
  relativeAltMeters: number;
};

type CommandBackend = {
  readonly capability: AgentCommandCapability;
  start(): Promise<void>;
  execute(command: AgentTargetCommand): Promise<CommandExecutionResult>;
  stop(): Promise<void>;
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isLocalFrameCommand(command: AgentTargetCommand): command is LocalFrameAgentTargetCommand {
  return command.frame === 'isaacsim_local';
}

function isWgs84Command(command: AgentTargetCommand): command is Wgs84AgentTargetCommand {
  return command.frame === 'wgs84';
}

function toTriStateBoolean(value: boolean | null): number {
  if (value == null) {
    return -1;
  }

  return value ? 1 : 0;
}

class RosTopicCommandBackend implements CommandBackend {
  readonly capability: AgentCommandCapability;

  private readonly publisher: any;
  private readonly topicName: string;

  constructor(
    node: rclnodejs.Node,
    subscription: RosTargetCommandSubscription,
    capability: AgentCommandCapability,
  ) {
    this.capability = capability;
    this.topicName = subscription.topicName;
    this.publisher = node.createPublisher('std_msgs/msg/Float32MultiArray', subscription.topicName);
  }

  async start() {}

  async execute(command: AgentTargetCommand): Promise<CommandExecutionResult> {
    if (!isLocalFrameCommand(command)) {
      throw new Error(
        `${this.capability.agentName} expects isaacsim_local commands, received ${command.frame}`,
      );
    }

    this.publisher.publish({
      data: [command.x, command.y, command.z],
    });

    return {
      backendName: 'ros_topic',
      message: `Published target to ${this.topicName}`,
    };
  }

  async stop() {}
}

class MavlinkCommandBackend implements CommandBackend {
  readonly capability: AgentCommandCapability;

  private readonly controller: Px4GuidedController;
  private readonly posePublisher: { publish(message: unknown): void };
  private readonly statusPublisher: { publish(message: unknown): void };
  private readonly mapCoordinateConverter: IsaacSimCoordinateConverter;
  private readonly px4CoordinateConverter: IsaacSimCoordinateConverter;
  private readonly treeFieldSource: TreeFieldSource;
  private readonly agentName: string;
  private lastLocalX: number | null = null;
  private lastLocalY: number | null = null;
  private lastLocalZ: number | null = null;
  // Remaining legs of the current tree-avoiding path; [0] is the active setpoint.
  private pathQueue: PathWaypoint[] = [];
  // Bumped on every execute() so a slow takeoff from a superseded command can't
  // overwrite the queue a newer command already installed.
  private pathEpoch = 0;

  constructor(
    node: rclnodejs.Node,
    subscription: MavlinkTargetCommandSubscription,
    capability: AgentCommandCapability,
    mapCoordinateConverter: IsaacSimCoordinateConverter,
    px4CoordinateConverter: IsaacSimCoordinateConverter,
    treeFieldSource: TreeFieldSource,
  ) {
    this.capability = capability;
    this.mapCoordinateConverter = mapCoordinateConverter;
    this.px4CoordinateConverter = px4CoordinateConverter;
    this.treeFieldSource = treeFieldSource;
    this.agentName = subscription.agentName;
    this.posePublisher = node.createPublisher('geometry_msgs/msg/PoseStamped', getAgentPoseTopic(subscription.agentName));
    this.statusPublisher = node.createPublisher(
      DroneStatusType,
      getDroneStatusTopic(subscription.agentName),
    );

    this.controller = new Px4GuidedController(
      subscription,
      (telemetry) => {
        this.publishTelemetry(telemetry);
      },
      (status) => {
        this.publishStatus(status);
      },
    );
  }

  async start() {
    await this.controller.start();
  }

  async execute(command: AgentTargetCommand): Promise<CommandExecutionResult> {
    if (!isWgs84Command(command)) {
      throw new Error(
        `${this.capability.agentName} expects wgs84 commands, received ${command.frame}`,
      );
    }

    const mapLocalTarget = this.mapCoordinateConverter.latLonToLocal(
      command.lat,
      command.lon,
      command.relativeAltMeters,
    );

    const queue = this.planPath(mapLocalTarget, command.relativeAltMeters);

    const epoch = ++this.pathEpoch;
    await this.controller.prepareForFlight(command.relativeAltMeters, this.lastLocalZ);
    if (epoch !== this.pathEpoch) {
      // A newer command arrived during takeoff; let it own the path.
      return {
        backendName: 'mavlink',
        message: `Superseded guided target for ${this.agentName}`,
      };
    }

    this.pathQueue = queue;
    await this.repositionToFront();

    return {
      backendName: 'mavlink',
      message:
        queue.length > 1
          ? `Following ${queue.length}-leg path around trees for ${this.agentName}`
          : `Dispatched guided target for ${this.agentName}`,
    };
  }

  // Build the leg queue from the current target, routing around trunks when the
  // tree field is known and the drone is flying below the canopy. Falls back to
  // a single straight leg (today's behaviour) otherwise.
  private planPath(
    target: { x: number; y: number; z: number },
    relativeAltMeters: number,
  ): PathWaypoint[] {
    const toWaypoint = (x: number, y: number): PathWaypoint => {
      const gps = this.px4CoordinateConverter.localToGps(x, y, target.z);
      return { localX: x, localY: y, lat: gps.lat, lon: gps.lon, relativeAltMeters };
    };

    const straight = [toWaypoint(target.x, target.y)];

    const field = this.treeFieldSource.get();
    if (
      !field ||
      relativeAltMeters >= field.canopyTopM ||
      this.lastLocalX == null ||
      this.lastLocalY == null
    ) {
      return straight;
    }

    const waypoints = routeAround(
      { x: this.lastLocalX, y: this.lastLocalY },
      { x: target.x, y: target.y },
      field.centers,
      field.radii,
      { clearance: field.clearanceM, margin: field.marginM },
    );

    return waypoints.length > 0 ? waypoints.map((p) => toWaypoint(p.x, p.y)) : straight;
  }

  private async repositionToFront(): Promise<void> {
    const wp = this.pathQueue[0];
    if (!wp) {
      return;
    }
    await this.controller.reposition({
      lat: wp.lat,
      lon: wp.lon,
      relativeAltMeters: wp.relativeAltMeters,
    });
  }

  // Telemetry-driven leg advance: once the drone reaches the active waypoint,
  // drop it and command the next one (mirrors the ground controllers' queue).
  private advancePath(localX: number, localY: number): void {
    const wp = this.pathQueue[0];
    if (!wp) {
      return;
    }
    if (Math.hypot(localX - wp.localX, localY - wp.localY) > WAYPOINT_ARRIVAL_RADIUS_M) {
      return;
    }
    this.pathQueue.shift();
    if (this.pathQueue.length === 0) {
      return;
    }
    void this.repositionToFront().catch((error) => {
      console.warn(`Failed to advance waypoint for ${this.agentName}:`, error);
    });
  }

  async stop() {
    await this.controller.stop();
  }

  private publishTelemetry(telemetry: DroneTelemetrySample) {
    const localPosition = this.px4CoordinateConverter.latLonToLocal(
      telemetry.lat,
      telemetry.lon,
      telemetry.absoluteAltMeters,
    );

    this.lastLocalX = localPosition.x;
    this.lastLocalY = localPosition.y;
    this.lastLocalZ = localPosition.z;
    this.advancePath(localPosition.x, localPosition.y);
    this.posePublisher.publish({
      header: {
        frame_id: 'map',
      },
      pose: {
        position: {
          x: localPosition.x,
          y: localPosition.y,
          z: localPosition.z,
        },
        orientation: {
          x: 0,
          y: 0,
          z: 0,
          w: 1,
        },
      },
    });
  }

  private publishStatus(status: DroneStatusSample) {
    this.statusPublisher.publish({
      agent_name: status.agentName,
      armed_state: toTriStateBoolean(status.armed),
      ready_to_takeoff_state: toTriStateBoolean(status.readyToTakeoff),
      landed_state: status.landedState,
      autopilot_state: status.autopilotState,
      issue_severity: status.issueSeverity,
      issue_text: status.issueText ?? '',
    });
  }
}

class TacticalMapControlAdapter {
  private readonly missionConfig: IsaacSimMissionConfig;
  private readonly coordinateConverter: IsaacSimCoordinateConverter;
  private readonly px4CoordinateConverter: IsaacSimCoordinateConverter;
  private readonly treeFieldSource: TreeFieldSource;
  private readonly backends = new Map<string, CommandBackend>();
  private readonly capabilities: AgentCommandCapability[];
  private node: rclnodejs.Node | null = null;
  private actionServer: rclnodejs.ActionServer<any> | null = null;

  constructor(missionConfig: IsaacSimMissionConfig) {
    this.missionConfig = missionConfig;
    this.coordinateConverter = new IsaacSimCoordinateConverter(missionConfig.geoReference);
    this.px4CoordinateConverter = new IsaacSimCoordinateConverter(
      createPegasusWorldGeoReference(missionConfig.geoReference),
    );
    this.treeFieldSource = new TreeFieldSource(missionConfig.treeFieldPath);
    this.capabilities = missionConfig.controlCapabilities ?? [];
  }

  async start() {
    await rclnodejs.init();
    const nodeOptions = new rclnodejs.NodeOptions();
    nodeOptions.enableRosout = false;
    this.node = new rclnodejs.Node(`tactical_map_control_adapter_${process.pid}`, '', undefined, nodeOptions);

    this.initializeBackends(this.node);
    for (const backend of this.backends.values()) {
      await backend.start();
    }

    this.node.createService(
      ListAgentCommandCapabilitiesType,
      AGENT_CAPABILITIES_SERVICE_NAME,
      (_request, response) => {
        response.send({
          capabilities: this.capabilities.map((capability) => ({
            agent_name: capability.agentName,
            draggable: capability.draggable,
            target_frame: capability.targetFrame,
            requires_altitude_prompt: capability.requiresAltitudePrompt,
          })),
        });
      },
    );

    this.actionServer = new rclnodejs.ActionServer(
      this.node,
      CommandAgentTargetType,
      AGENT_TARGET_ACTION_NAME,
      async (goalHandle) => this.executeGoal(goalHandle),
      (goal) => {
        const agentName = String((goal as Record<string, unknown>).agent_name ?? '');
        return this.backends.has(agentName)
          ? rclnodejs.GoalResponse.ACCEPT
          : rclnodejs.GoalResponse.REJECT;
      },
      undefined,
      () => rclnodejs.CancelResponse.REJECT,
    );

    this.node.spin();
  }

  async stop() {
    this.actionServer?.destroy();
    this.actionServer = null;

    for (const backend of this.backends.values()) {
      await backend.stop().catch((error) => {
        console.warn('Failed to stop command backend cleanly:', error);
      });
    }
    this.backends.clear();

    if (this.node) {
      this.node.destroy();
      this.node = null;
    }

    if (!rclnodejs.isShutdown()) {
      rclnodejs.shutdown();
    }
  }

  private initializeBackends(node: rclnodejs.Node) {
    const capabilitiesByAgent = new Map(
      this.capabilities.map((capability) => [capability.agentName, capability] as const),
    );

    for (const subscription of this.missionConfig.targetCommandSubscriptions ?? []) {
      const capability = capabilitiesByAgent.get(subscription.agentName);
      if (!capability?.draggable) {
        continue;
      }

      if (subscription.transport === 'ros') {
        this.backends.set(
          subscription.agentName,
          new RosTopicCommandBackend(node, subscription, capability),
        );
        continue;
      }

      this.backends.set(
        subscription.agentName,
        new MavlinkCommandBackend(
          node,
          subscription,
          capability,
          this.coordinateConverter,
          this.px4CoordinateConverter,
          this.treeFieldSource,
        ),
      );
    }
  }

  private async executeGoal(goalHandle: rclnodejs.ServerGoalHandle<any>) {
    const request = goalHandle.request;
    const agentName = String(request.agent_name ?? '');
    const backend = this.backends.get(agentName);

    if (!backend) {
      goalHandle.abort();
      return {
        success: false,
        backend_name: '',
        message: `Unknown controllable agent: ${agentName}`,
      };
    }

    const command = this.parseCommand(request);
    if (!command) {
      goalHandle.abort();
      return {
        success: false,
        backend_name: '',
        message: `Invalid goal for ${agentName}`,
      };
    }

    goalHandle.publishFeedback({
      state: 'dispatching',
      detail: `Dispatching target for ${agentName}`,
    });

    try {
      const result = await backend.execute(command);
      goalHandle.succeed();
      return {
        success: true,
        backend_name: result.backendName,
        message: result.message,
      };
    } catch (error) {
      goalHandle.abort();
      return {
        success: false,
        backend_name: '',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private parseCommand(request: Record<string, unknown>): AgentTargetCommand | null {
    const frame = String(request.coordinate_frame ?? '');

    if (frame === 'isaacsim_local') {
      const x = Number(request.x);
      const y = Number(request.y);
      const z = Number(request.z);

      if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
        return null;
      }

      return {
        frame,
        x,
        y,
        z,
      };
    }

    if (frame === 'wgs84') {
      const lat = Number(request.lat);
      const lon = Number(request.lon);
      const relativeAltMeters = Number(request.relative_alt_m);

      if (
        !isFiniteNumber(lat) ||
        !isFiniteNumber(lon) ||
        !isFiniteNumber(relativeAltMeters)
      ) {
        return null;
      }

      return {
        frame,
        lat,
        lon,
        relativeAltMeters,
      };
    }

    return null;
  }
}

const adapter = new TacticalMapControlAdapter(loadMissionConfigFromIsaacSim());
const keepAliveTimer = setInterval(() => {}, 60_000);

const shutdown = async () => {
  clearInterval(keepAliveTimer);
  await adapter.stop();
  process.exit(0);
};

process.on('SIGINT', () => {
  void shutdown();
});

process.on('SIGTERM', () => {
  void shutdown();
});

async function main() {
  await adapter.start();
}

void main().catch((error) => {
  console.error('[control-adapter] failed to start:', error);
  process.exit(1);
});
