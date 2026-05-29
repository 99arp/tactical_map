import { setTimeout as delay } from 'node:timers/promises';
import {
  MavEsp8266,
  common,
  minimal,
  type MavLinkPacket,
} from 'node-mavlink';
import type { MavlinkTargetCommandSubscription } from './mission-config.ts';

const LOOPBACK_IP = '127.0.0.1';
const HEARTBEAT_INTERVAL_MS = 1000;
const TAKEOFF_ARM_DELAY_MS = 250;
const TAKEOFF_SETTLE_MS = 5000;
const AIRBORNE_Z_THRESHOLD_M = 0.75;
const GCS_SYSTEM_ID = 255;
const GCS_COMPONENT_ID = 190;
const ALERT_TTL_MS = 15_000;
const CONNECT_TAKEOFF_ALT_METERS = Number(process.env.DRONE_AUTO_TAKEOFF_ALT_METERS ?? 5);
const AUTO_TAKEOFF_ON_CONNECT = (process.env.DRONE_AUTO_TAKEOFF_ON_CONNECT ?? '1') !== '0';

export type DroneGuidedTargetCommand = {
  lat: number;
  lon: number;
  relativeAltMeters: number;
};

export type DroneTelemetrySample = {
  agentName: string;
  systemId: number;
  componentId: number;
  lat: number;
  lon: number;
  absoluteAltMeters: number;
  relativeAltMeters: number;
};

export type DroneStatusSeverity = 'none' | 'warning' | 'error';
export type DroneLandedState = 'unknown' | 'on_ground' | 'in_air' | 'takeoff' | 'landing';

export type DroneStatusSample = {
  agentName: string;
  systemId: number;
  componentId: number;
  armed: boolean | null;
  readyToTakeoff: boolean | null;
  landedState: DroneLandedState;
  autopilotState: string;
  issueSeverity: DroneStatusSeverity;
  issueText: string | null;
};

type DroneStatusAccumulator = {
  armed: boolean | null;
  readyToTakeoff: boolean | null;
  landedState: DroneLandedState;
  autopilotState: string;
  issueSeverity: DroneStatusSeverity;
  issueText: string | null;
  issueUpdatedAtMs: number | null;
};

function createGcsHeartbeat() {
  const heartbeat = new minimal.Heartbeat();
  heartbeat.type = minimal.MavType.GCS;
  heartbeat.autopilot = minimal.MavAutopilot.INVALID;
  heartbeat.baseMode = 0 as minimal.MavModeFlag;
  heartbeat.customMode = 0;
  heartbeat.systemStatus = minimal.MavState.ACTIVE;
  return heartbeat;
}

function createInitialDroneStatus(): DroneStatusAccumulator {
  return {
    armed: null,
    readyToTakeoff: null,
    landedState: 'unknown',
    autopilotState: 'Unknown',
    issueSeverity: 'none',
    issueText: null,
    issueUpdatedAtMs: null,
  };
}

function mapAutopilotState(systemStatus: minimal.MavState): string {
  switch (systemStatus) {
    case minimal.MavState.UNINIT:
      return 'Uninitialized';
    case minimal.MavState.BOOT:
      return 'Booting';
    case minimal.MavState.CALIBRATING:
      return 'Calibrating';
    case minimal.MavState.STANDBY:
      return 'Standby';
    case minimal.MavState.ACTIVE:
      return 'Active';
    case minimal.MavState.CRITICAL:
      return 'Critical';
    case minimal.MavState.EMERGENCY:
      return 'Emergency';
    case minimal.MavState.POWEROFF:
      return 'Power off';
    case minimal.MavState.FLIGHT_TERMINATION:
      return 'Flight terminated';
    default:
      return 'Unknown';
  }
}

function mapLandedState(landedState: common.MavLandedState): DroneLandedState {
  switch (landedState) {
    case common.MavLandedState.ON_GROUND:
      return 'on_ground';
    case common.MavLandedState.IN_AIR:
      return 'in_air';
    case common.MavLandedState.TAKEOFF:
      return 'takeoff';
    case common.MavLandedState.LANDING:
      return 'landing';
    default:
      return 'unknown';
  }
}

function mapIssueSeverity(severity: common.MavSeverity): DroneStatusSeverity {
  if (severity <= common.MavSeverity.ERROR) {
    return 'error';
  }
  if (severity === common.MavSeverity.WARNING) {
    return 'warning';
  }
  return 'none';
}

function sanitizeStatusText(text: string): string {
  return text.replace(/\0/g, '').trim();
}

export class Px4GuidedController {
  private readonly config: MavlinkTargetCommandSubscription;
  private readonly client = new MavEsp8266();
  private readonly heartbeat = createGcsHeartbeat();
  private readonly onTelemetry: (sample: DroneTelemetrySample) => void;
  private readonly onStatus: (sample: DroneStatusSample) => void;
  private readonly handlePacketBound: (packet: MavLinkPacket) => void;
  private readonly status: DroneStatusAccumulator = createInitialDroneStatus();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private takeoffPromise: Promise<void> | null = null;
  private started = false;
  private connectTakeoffAttempted = false;
  private lastSystemId = 0;
  private lastComponentId = 0;

  constructor(
    config: MavlinkTargetCommandSubscription,
    onTelemetry: (sample: DroneTelemetrySample) => void,
    onStatus: (sample: DroneStatusSample) => void,
  ) {
    this.config = config;
    this.onTelemetry = onTelemetry;
    this.onStatus = onStatus;
    this.handlePacketBound = (packet) => {
      this.handlePacket(packet);
    };
  }

  async start() {
    if (this.started) {
      return;
    }

    this.client.on('data', this.handlePacketBound);
    try {
      await this.client.start(this.config.receivePort, this.config.sendPort, LOOPBACK_IP);
    } catch (error) {
      this.client.off('data', this.handlePacketBound);
      throw error;
    }

    this.started = true;
    await this.sendHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      void this.sendHeartbeat().catch((error) => {
        console.warn(
          `Failed to send MAVLink heartbeat for ${this.config.agentName} on ${this.config.receivePort}->${this.config.sendPort}:`,
          error,
        );
      });
    }, HEARTBEAT_INTERVAL_MS);
  }

  async stop() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    this.client.off('data', this.handlePacketBound);

    if (!this.started) {
      return;
    }

    this.started = false;
    await this.client.close();
  }

  async goToTarget(target: DroneGuidedTargetCommand, currentLocalZ: number | null) {
    await this.prepareForFlight(target.relativeAltMeters, currentLocalZ);
    await this.reposition(target);
  }

  // Arm + take off if needed, so a subsequent reposition is acted on in the air.
  async prepareForFlight(relativeAltMeters: number, currentLocalZ: number | null) {
    if (!this.started) {
      await this.start();
    }

    await this.ensureAirborne(relativeAltMeters, currentLocalZ);
  }

  // Send a single guided setpoint; PX4 flies a straight line to it. A multi-leg
  // tree-avoiding path is just a sequence of these (see MavlinkCommandBackend).
  async reposition(target: DroneGuidedTargetCommand) {
    if (!this.started) {
      await this.start();
    }

    const repositionCommand = new common.DoRepositionCommand(
      this.config.targetSystem,
      this.config.targetComponent,
    );
    repositionCommand.speed = -1;
    repositionCommand.bitmask = common.MavDoRepositionFlags.CHANGE_MODE;
    repositionCommand.radius = 0;
    repositionCommand.yaw = Number.NaN;
    repositionCommand.latitude = target.lat;
    repositionCommand.longitude = target.lon;
    repositionCommand.altitude = this.config.homeAlt + target.relativeAltMeters;
    await this.client.send(repositionCommand, GCS_SYSTEM_ID, GCS_COMPONENT_ID);
  }

  private handlePacket(packet: MavLinkPacket) {
    this.lastSystemId = packet.header.sysid;
    this.lastComponentId = packet.header.compid;

    switch (packet.header.msgid) {
      case minimal.Heartbeat.MSG_ID: {
        const heartbeat = packet.protocol.data(packet.payload, minimal.Heartbeat);
        this.status.armed =
          (Number(heartbeat.baseMode) & Number(minimal.MavModeFlag.SAFETY_ARMED)) !== 0;
        this.status.autopilotState = mapAutopilotState(heartbeat.systemStatus);
        this.emitStatus();
        this.maybeAutoTakeoff();
        return;
      }

      case common.SysStatus.MSG_ID: {
        const sysStatus = packet.protocol.data(packet.payload, common.SysStatus);
        const prearmPresent =
          (Number(sysStatus.onboardControlSensorsPresent) &
            Number(common.MavSysStatusSensor.PREARM_CHECK)) !==
          0;

        if (prearmPresent) {
          this.status.readyToTakeoff =
            (Number(sysStatus.onboardControlSensorsHealth) &
              Number(common.MavSysStatusSensor.PREARM_CHECK)) !==
            0;
        } else {
          this.status.readyToTakeoff = null;
        }

        this.emitStatus();
        this.maybeAutoTakeoff();
        return;
      }

      case common.ExtendedSysState.MSG_ID: {
        const extendedState = packet.protocol.data(packet.payload, common.ExtendedSysState);
        this.status.landedState = mapLandedState(extendedState.landedState);
        this.emitStatus();
        this.maybeAutoTakeoff();
        return;
      }

      case common.StatusText.MSG_ID: {
        const statusText = packet.protocol.data(packet.payload, common.StatusText);
        const issueSeverity = mapIssueSeverity(statusText.severity);
        if (issueSeverity === 'none') {
          return;
        }

        const issueText = sanitizeStatusText(statusText.text);
        if (!issueText) {
          return;
        }

        this.status.issueSeverity = issueSeverity;
        this.status.issueText = issueText;
        this.status.issueUpdatedAtMs = Date.now();
        this.emitStatus();
        return;
      }

      case common.GlobalPositionInt.MSG_ID: {
        const telemetry = packet.protocol.data(packet.payload, common.GlobalPositionInt);
        this.onTelemetry({
          agentName: this.config.agentName,
          systemId: packet.header.sysid,
          componentId: packet.header.compid,
          lat: telemetry.lat / 1e7,
          lon: telemetry.lon / 1e7,
          absoluteAltMeters: telemetry.alt / 1000,
          relativeAltMeters: telemetry.relativeAlt / 1000,
        });
        return;
      }

      default:
        return;
    }
  }

  private maybeAutoTakeoff() {
    if (!this.started || !AUTO_TAKEOFF_ON_CONNECT || this.connectTakeoffAttempted) {
      return;
    }

    if (this.status.landedState !== 'on_ground') {
      return;
    }

    this.connectTakeoffAttempted = true;
    void this.ensureAirborne(CONNECT_TAKEOFF_ALT_METERS, null).catch((error) => {
      console.warn(`Automatic takeoff failed for ${this.config.agentName}:`, error);
    });
  }

  private async ensureAirborne(relativeAltMeters: number, currentLocalZ: number | null) {
    if (this.isAirborne(currentLocalZ)) {
      return;
    }

    if (this.takeoffPromise) {
      await this.takeoffPromise;
      return;
    }

    this.takeoffPromise = this.armAndTakeoff(relativeAltMeters);

    try {
      await this.takeoffPromise;
    } finally {
      this.takeoffPromise = null;
    }
  }

  private isAirborne(currentLocalZ: number | null): boolean {
    if (this.status.landedState === 'in_air' || this.status.landedState === 'takeoff') {
      return true;
    }

    return (
      typeof currentLocalZ === 'number' &&
      Number.isFinite(currentLocalZ) &&
      currentLocalZ > AIRBORNE_Z_THRESHOLD_M
    );
  }

  private async armAndTakeoff(relativeAltMeters: number) {
    const armCommand = new common.ComponentArmDisarmCommand(
      this.config.targetSystem,
      this.config.targetComponent,
    );
    armCommand.arm = 1;
    armCommand.force = 0;
    await this.client.send(armCommand, GCS_SYSTEM_ID, GCS_COMPONENT_ID);

    await delay(TAKEOFF_ARM_DELAY_MS);

    const takeoffCommand = new common.NavTakeoffCommand(
      this.config.targetSystem,
      this.config.targetComponent,
    );
    takeoffCommand.pitch = -1;
    takeoffCommand.yaw = Number.NaN;
    takeoffCommand.latitude = Number.NaN;
    takeoffCommand.longitude = Number.NaN;
    takeoffCommand.altitude = this.config.homeAlt + relativeAltMeters;
    await this.client.send(takeoffCommand, GCS_SYSTEM_ID, GCS_COMPONENT_ID);

    await delay(TAKEOFF_SETTLE_MS);
  }

  private emitStatus() {
    const issueIsFresh =
      this.status.issueUpdatedAtMs != null &&
      Date.now() - this.status.issueUpdatedAtMs <= ALERT_TTL_MS;

    this.onStatus({
      agentName: this.config.agentName,
      systemId: this.lastSystemId || this.config.targetSystem,
      componentId: this.lastComponentId || this.config.targetComponent,
      armed: this.status.armed,
      readyToTakeoff: this.status.readyToTakeoff,
      landedState: this.status.landedState,
      autopilotState: this.status.autopilotState,
      issueSeverity: issueIsFresh ? this.status.issueSeverity : 'none',
      issueText: issueIsFresh ? this.status.issueText : null,
    });
  }

  private async sendHeartbeat() {
    await this.client.send(this.heartbeat, GCS_SYSTEM_ID, GCS_COMPONENT_ID);
  }
}
