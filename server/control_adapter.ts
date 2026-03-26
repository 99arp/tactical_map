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
  type DroneGuidedTargetCommand,
  type DroneStatusSample,
  type DroneTelemetrySample,
} from './mavlink.ts';
import type { AgentCommandCapability } from '../shared/agent_control.ts';
import {
  IsaacSimCoordinateConverter,
  createPegasusWorldGeoReference,
} from '../shared/isaacsim_coordinates.ts';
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

type CommandExecutionResult = {
  backendName: string;
  message: string;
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
  private readonly agentName: string;
  private lastLocalZ: number | null = null;

  constructor(
    node: rclnodejs.Node,
    subscription: MavlinkTargetCommandSubscription,
    capability: AgentCommandCapability,
    mapCoordinateConverter: IsaacSimCoordinateConverter,
    px4CoordinateConverter: IsaacSimCoordinateConverter,
  ) {
    this.capability = capability;
    this.mapCoordinateConverter = mapCoordinateConverter;
    this.px4CoordinateConverter = px4CoordinateConverter;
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
    const px4TargetGps = this.px4CoordinateConverter.localToGps(
      mapLocalTarget.x,
      mapLocalTarget.y,
      mapLocalTarget.z,
    );

    const target: DroneGuidedTargetCommand = {
      lat: px4TargetGps.lat,
      lon: px4TargetGps.lon,
      relativeAltMeters: command.relativeAltMeters,
    };

    await this.controller.goToTarget(target, this.lastLocalZ);

    return {
      backendName: 'mavlink',
      message: `Dispatched guided target for ${this.agentName}`,
    };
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

    this.lastLocalZ = localPosition.z;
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
