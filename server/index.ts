import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import rclnodejs from 'rclnodejs';
import {
  loadMissionConfigFromIsaacSim,
  type IsaacSimMissionConfig,
} from './mission-config.ts';
import { TreeFieldSource } from './tree_field.ts';
import type { AgentCommandCapability, AgentTargetCommand } from '../shared/agent_control.ts';
import {
  AGENT_CAPABILITIES_SERVICE_NAME,
  AGENT_TARGET_ACTION_NAME,
} from '../shared/control_contract.ts';
import {
  TACTICAL_MAP_HEALTH_APP,
  TACTICAL_MAP_HEALTH_MESSAGE,
} from '../shared/runtime_identity.ts';
import type {
  AgentPositionMessage,
  BackendMessage,
  CameraImageMessage,
  DroneStatusMessage,
  RosConnectionStatusMessage,
} from '../shared/backend_messages.ts';

const DroneStatusType = 'tactical_map_interfaces/msg/DroneStatus' as any;
const ListAgentCommandCapabilitiesType =
  'tactical_map_interfaces/srv/ListAgentCommandCapabilities' as any;
const CommandAgentTargetType = 'tactical_map_interfaces/action/CommandAgentTarget' as any;

const port = Number(process.env.PORT ?? 3001);
const staticDir = process.env.BACKEND_STATIC_DIR
  ? resolve(process.cwd(), process.env.BACKEND_STATIC_DIR)
  : null;
const cameraMinIntervalMs = Number(process.env.CAMERA_MIN_INTERVAL_MS ?? 100);
const missionConfig = loadMissionConfigFromIsaacSim();
const treeFieldSource = new TreeFieldSource(missionConfig.treeFieldPath);

const mimeTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
]);

type PublicMissionConfig = Omit<
  IsaacSimMissionConfig,
  'targetCommandSubscriptions' | 'droneStatusSubscriptions'
> & {
  controlCapabilities: AgentCommandCapability[];
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isLocalFrameCommand(value: unknown): value is AgentTargetCommand {
  if (typeof value !== 'object' || value == null) {
    return false;
  }

  const command = value as Partial<AgentTargetCommand>;
  return (
    command.frame === 'isaacsim_local' &&
    isFiniteNumber(command.x) &&
    isFiniteNumber(command.y) &&
    isFiniteNumber(command.z)
  );
}

function isWgs84Command(value: unknown): value is AgentTargetCommand {
  if (typeof value !== 'object' || value == null) {
    return false;
  }

  const command = value as Partial<AgentTargetCommand>;
  return (
    command.frame === 'wgs84' &&
    isFiniteNumber(command.lat) &&
    isFiniteNumber(command.lon) &&
    isFiniteNumber(command.relativeAltMeters)
  );
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function toBase64ImageData(data: unknown): string {
  if (Buffer.isBuffer(data)) {
    return data.toString('base64');
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
  }
  if (Array.isArray(data)) {
    return Buffer.from(data).toString('base64');
  }
  return '';
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];

  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return null;
  }

  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function triStateToNullableBoolean(value: unknown): boolean | null {
  const numericValue = Number(value);
  if (numericValue === 1) {
    return true;
  }
  if (numericValue === 0) {
    return false;
  }
  return null;
}

function normalizeIssueText(value: unknown): string | null {
  const text = String(value ?? '').trim();
  return text.length > 0 ? text : null;
}

class TelemetryBackend {
  statusMessage: RosConnectionStatusMessage = {
    type: 'rosConnectionStatus',
    state: 'connecting',
    message: 'Telemetry backend: starting ROS node',
  };

  private readonly config: IsaacSimMissionConfig;
  private readonly clients = new Set<WebSocket>();
  private readonly latestAgentMessages = new Map<string, AgentPositionMessage>();
  private readonly latestCameraMessages = new Map<string, CameraImageMessage>();
  private readonly latestDroneStatusMessages = new Map<string, DroneStatusMessage>();
  private readonly lastCameraSentAt = new Map<string, number>();
  private node: rclnodejs.Node | null = null;
  private capabilityClient: rclnodejs.Client<any> | null = null;
  private actionClient: rclnodejs.ActionClient<any> | null = null;
  private controlCapabilities: AgentCommandCapability[];

  constructor(config: IsaacSimMissionConfig) {
    this.config = config;
    this.controlCapabilities = [...(config.controlCapabilities ?? [])];
  }

  async start() {
    await this.initializeRosNode();
    this.subscribeToAgentPoseTopics();
    this.subscribeToCameraImageTopics();
    this.subscribeToDroneStatusTopics();
    this.createControlAdapterClients();
    this.publishRosReadyStatus();
    void this.connectToControlAdapter();
  }

  attachWebsocketClient(ws: WebSocket) {
    this.clients.add(ws);
    ws.send(JSON.stringify(this.statusMessage));

    for (const message of this.latestAgentMessages.values()) {
      ws.send(JSON.stringify(message));
    }
    for (const message of this.latestCameraMessages.values()) {
      ws.send(JSON.stringify(message));
    }
    for (const message of this.latestDroneStatusMessages.values()) {
      ws.send(JSON.stringify(message));
    }

    ws.on('close', () => {
      this.clients.delete(ws);
    });
  }

  broadcast(payload: BackendMessage) {
    if (this.clients.size === 0) {
      return;
    }

    const message = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  async stop() {
    this.statusMessage.state = 'closed';
    this.statusMessage.message = 'Telemetry backend: shutting down';
    this.broadcast(this.statusMessage);

    if (this.actionClient) {
      const actionClient = this.actionClient as unknown as { destroy?: () => void };
      actionClient.destroy?.();
      this.actionClient = null;
    }

    if (this.capabilityClient) {
      const capabilityClient = this.capabilityClient as unknown as { destroy?: () => void };
      capabilityClient.destroy?.();
      this.capabilityClient = null;
    }

    if (this.node) {
      this.node.destroy();
      this.node = null;
    }

    if (!rclnodejs.isShutdown()) {
      rclnodejs.shutdown();
    }
  }

  getPublicMissionConfig(): PublicMissionConfig {
    return {
      sourceConfigPath: this.config.sourceConfigPath,
      cameraSubscriptions: this.config.cameraSubscriptions,
      agentPoseSubscriptions: this.config.agentPoseSubscriptions,
      controlCapabilities: this.controlCapabilities,
      geoReference: this.config.geoReference,
    };
  }

  async publishAgentTarget(agentName: string, target: AgentTargetCommand): Promise<void> {
    if (!this.actionClient) {
      throw new Error('Control action client is not initialized');
    }

    const available = await this.actionClient.waitForServer(5_000);
    if (!available) {
      throw new Error('Control adapter action server is unavailable');
    }

    const goal =
      target.frame === 'isaacsim_local'
        ? {
            agent_name: agentName,
            coordinate_frame: target.frame,
            x: target.x,
            y: target.y,
            z: target.z,
            lat: 0,
            lon: 0,
            relative_alt_m: 0,
          }
        : {
            agent_name: agentName,
            coordinate_frame: target.frame,
            x: 0,
            y: 0,
            z: 0,
            lat: target.lat,
            lon: target.lon,
            relative_alt_m: target.relativeAltMeters,
          };

    const goalHandle = await this.actionClient.sendGoal(goal);
    if (!goalHandle.isAccepted()) {
      throw new Error(`Control adapter rejected goal for ${agentName}`);
    }

    const result = await goalHandle.getResult() as {
      success: boolean;
      backend_name: string;
      message: string;
    };

    if (!result.success) {
      throw new Error(result.message || `Control adapter failed goal for ${agentName}`);
    }
  }

  private async initializeRosNode() {
    await rclnodejs.init();
    const nodeOptions = new rclnodejs.NodeOptions();
    nodeOptions.enableRosout = false;
    this.node = new rclnodejs.Node(`tactical_map_backend_${process.pid}`, '', undefined, nodeOptions);
  }

  private subscribeToAgentPoseTopics() {
    const node = this.getRosNode();
    for (const { agentName, topicName } of this.config.agentPoseSubscriptions ?? []) {
      node.createSubscription('geometry_msgs/msg/PoseStamped', topicName, (msg: any) => {
        const position = msg?.pose?.position;
        if (!position) {
          return;
        }

        const payload: AgentPositionMessage = {
          type: 'agentPosition',
          agentName,
          position: {
            x: Number(position.x),
            y: Number(position.y),
            z: Number(position.z),
          },
        };

        this.latestAgentMessages.set(agentName, payload);
        this.broadcast(payload);
      });
    }
  }

  private subscribeToCameraImageTopics() {
    const node = this.getRosNode();
    for (const { eventName, topicName } of this.config.cameraSubscriptions ?? []) {
      if (!eventName) {
        continue;
      }

      node.createSubscription('sensor_msgs/msg/Image', topicName, (msg: any) => {
        const now = Date.now();
        const lastSent = this.lastCameraSentAt.get(eventName) ?? 0;
        if (cameraMinIntervalMs > 0 && now - lastSent < cameraMinIntervalMs) {
          return;
        }

        const payload: CameraImageMessage = {
          type: 'cameraImage',
          eventName,
          detail: {
            header: msg.header,
            height: Number(msg.height),
            width: Number(msg.width),
            encoding: String(msg.encoding),
            is_bigendian: Number(msg.is_bigendian),
            step: Number(msg.step),
            data: toBase64ImageData(msg.data),
          },
        };

        this.lastCameraSentAt.set(eventName, now);
        this.latestCameraMessages.set(eventName, payload);
        this.broadcast(payload);
      });
    }
  }

  private subscribeToDroneStatusTopics() {
    const node = this.getRosNode();
    for (const { agentName, topicName } of this.config.droneStatusSubscriptions ?? []) {
      node.createSubscription(DroneStatusType, topicName, (msg: any) => {
        const payload: DroneStatusMessage = {
          type: 'droneStatus',
          agentName,
          status: {
            armed: triStateToNullableBoolean(msg.armed_state),
            readyToTakeoff: triStateToNullableBoolean(msg.ready_to_takeoff_state),
            landedState: String(msg.landed_state ?? 'unknown') as DroneStatusMessage['status']['landedState'],
            autopilotState: String(msg.autopilot_state ?? 'Unknown'),
            issueSeverity: String(msg.issue_severity ?? 'none') as DroneStatusMessage['status']['issueSeverity'],
            issueText: normalizeIssueText(msg.issue_text),
          },
        };

        this.latestDroneStatusMessages.set(agentName, payload);
        this.broadcast(payload);
      });
    }
  }

  private createControlAdapterClients() {
    const node = this.getRosNode();
    this.capabilityClient = node.createClient(
      ListAgentCommandCapabilitiesType,
      AGENT_CAPABILITIES_SERVICE_NAME,
    );
    this.actionClient = new rclnodejs.ActionClient(
      node,
      CommandAgentTargetType,
      AGENT_TARGET_ACTION_NAME,
    );
  }

  private publishRosReadyStatus() {
    const node = this.getRosNode();
    this.statusMessage.state = 'connecting';
    this.statusMessage.message = 'Telemetry backend: ROS node ready, waiting for control adapter';
    node.spin();
    this.broadcast(this.statusMessage);
  }

  private async loadControlCapabilities(): Promise<AgentCommandCapability[]> {
    if (!this.capabilityClient) {
      return [...(this.config.controlCapabilities ?? [])];
    }

    const available = await this.capabilityClient.waitForService(5_000).catch(() => false);
    if (!available) {
      return [...(this.config.controlCapabilities ?? [])];
    }

    try {
      const response = await this.capabilityClient.sendRequestAsync({});
      const capabilities = Array.isArray(response.capabilities) ? response.capabilities : [];
      return capabilities.map((capability: any) => ({
        agentName: String(capability.agent_name),
        draggable: Boolean(capability.draggable),
        targetFrame:
          capability.target_frame === 'wgs84' ? 'wgs84' : 'isaacsim_local',
        requiresAltitudePrompt: Boolean(capability.requires_altitude_prompt),
      }));
    } catch (error) {
      console.warn('Failed to load control capabilities from ROS adapter, falling back to config:', error);
      return [...(this.config.controlCapabilities ?? [])];
    }
  }

  private async connectToControlAdapter() {
    this.controlCapabilities = await this.loadControlCapabilities();

    const actionServerReady = await this.actionClient?.waitForServer(5_000).catch(() => false);
    if (actionServerReady) {
      this.statusMessage.state = 'connected';
      this.statusMessage.message =
        'Telemetry backend: ROS telemetry + tactical_map ROS control adapter';
    } else {
      this.statusMessage.state = 'error';
      this.statusMessage.message =
        'Telemetry backend: ROS telemetry connected, but control adapter is not ready';
    }

    this.broadcast(this.statusMessage);
  }

  private getRosNode() {
    if (!this.node) {
      throw new Error('Telemetry backend ROS node is not initialized');
    }

    return this.node;
  }
}

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  if (!staticDir || !req.url) {
    return false;
  }

  const host = req.headers.host ?? `127.0.0.1:${port}`;
  const url = new URL(req.url, `http://${host}`);
  const relativePath = url.pathname === '/' ? '/index.html' : url.pathname;
  const normalized = normalize(relativePath).replace(/^(\.\.[/\\])+/, '');
  const filePath = join(staticDir, normalized);

  if (!filePath.startsWith(staticDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }

  try {
    const fileStat = await stat(filePath);
    if (fileStat.isDirectory()) {
      return false;
    }
    res.writeHead(200, {
      'Content-Type': mimeTypes.get(extname(filePath)) ?? 'application/octet-stream',
    });
    createReadStream(filePath).pipe(res);
    return true;
  } catch {
    const fallbackPath = join(staticDir, 'index.html');
    if (!existsSync(fallbackPath)) {
      return false;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    createReadStream(fallbackPath).pipe(res);
    return true;
  }
}

const telemetryBackend = new TelemetryBackend(missionConfig);

const server = createServer(async (req, res) => {
  if (!req.url) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const host = req.headers.host ?? `127.0.0.1:${port}`;
  const url = new URL(req.url, `http://${host}`);

  if (url.pathname === '/api/mission-config') {
    sendJson(res, 200, telemetryBackend.getPublicMissionConfig());
    return;
  }

  if (url.pathname === '/api/tree-field') {
    // Stage-local trunk centers/radii the map renders as dots; the dump path
    // itself stays server-side.
    const field = treeFieldSource.get();
    sendJson(res, 200, {
      centers: field?.centers ?? [],
      radii: field?.radii ?? [],
      clearanceM: field?.clearanceM ?? null,
      canopyTopM: field?.canopyTopM ?? null,
    });
    return;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/api/agents/') && url.pathname.endsWith('/target')) {
    const agentName = decodeURIComponent(
      url.pathname.slice('/api/agents/'.length, -'/target'.length),
    );

    let payload: unknown;
    try {
      payload = await readJsonBody(req);
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    if (!agentName) {
      sendJson(res, 400, {
        ok: false,
        error: 'Agent name is required',
      });
      return;
    }

    if (!isLocalFrameCommand(payload) && !isWgs84Command(payload)) {
      sendJson(res, 400, {
        ok: false,
        error:
          'Expected JSON body with frame=isaacsim_local and finite x/y/z, or frame=wgs84 and finite lat/lon/relativeAltMeters',
      });
      return;
    }

    try {
      await telemetryBackend.publishAgentTarget(agentName, payload);
    } catch (error) {
      sendJson(res, 503, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      app: TACTICAL_MAP_HEALTH_APP,
      message: TACTICAL_MAP_HEALTH_MESSAGE,
      ros: telemetryBackend.statusMessage,
    });
    return;
  }

  if (await serveStatic(req, res)) {
    return;
  }

  res.writeHead(404);
  res.end('Not Found');
});

const websocketServer = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const host = req.headers.host ?? `127.0.0.1:${port}`;
  const url = new URL(req.url ?? '/', `http://${host}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }

  websocketServer.handleUpgrade(req, socket, head, (ws: WebSocket) => {
    telemetryBackend.attachWebsocketClient(ws);
  });
});

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  console.log(`[backend] shutting down on ${signal}`);
  websocketServer.close();

  await new Promise<void>((resolveClose) => {
    server.close(() => resolveClose());
  });

  await telemetryBackend.stop();
  process.exit(0);
}

const shutdownSignals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
for (const signal of shutdownSignals) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}

server.listen(port, () => {
  console.log(`[backend] listening on http://localhost:${port}`);
  console.log(`[backend] mission config: ${missionConfig.sourceConfigPath}`);
});

async function main() {
  await telemetryBackend.start();
}

void main().catch((error) => {
  console.error('[backend] failed to start:', error);
  process.exit(1);
});
