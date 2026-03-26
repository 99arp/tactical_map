import type { AgentTargetCommand } from '../../shared/agent_control';
import type {
  BackendMessage,
  CameraImagePayload,
} from '../../shared/backend_messages';
import type {
  AgentPositionDict,
  DroneStatus,
  RosConnectionState,
  RosConnectionStatus,
} from '../../shared/telemetry';

const RECONNECT_DELAY_MS = 2_000;

function getTelemetryWebSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

async function decodeMessageData(data: string | ArrayBuffer | Blob): Promise<string> {
  if (typeof data === 'string') {
    return data;
  }
  if (data instanceof Blob) {
    return data.text();
  }
  return new TextDecoder().decode(data);
}

class RosService extends EventTarget {
  private reconnectTimer: number | null = null;

  constructor() {
    super();
    this.connect();
  }

  private connect() {
    const url = getTelemetryWebSocketUrl();
    this.dispatchConnectionStatus('connecting', `ROS: connecting to ${url}`);

    const socket = new WebSocket(url);

    socket.addEventListener('open', () => {
      this.dispatchConnectionStatus('connected', 'ROS: telemetry socket connected');
    });

    socket.addEventListener('message', (event) => {
      void this.handleSocketMessage(event.data);
    });

    socket.addEventListener('error', () => {
      console.error('Telemetry websocket error');
      this.dispatchConnectionStatus('error', 'ROS: backend websocket error');
    });

    socket.addEventListener('close', () => {
      this.dispatchConnectionStatus('closed', 'ROS: backend disconnected, retrying');
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect() {
    if (this.reconnectTimer != null) {
      return;
    }

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, RECONNECT_DELAY_MS);
  }

  private async handleSocketMessage(data: string | ArrayBuffer | Blob) {
    let rawMessage: string;
    try {
      rawMessage = await decodeMessageData(data);
    } catch (error) {
      console.error('Failed to decode backend websocket frame:', error);
      return;
    }

    let message: BackendMessage;
    try {
      message = JSON.parse(rawMessage) as BackendMessage;
    } catch (error) {
      console.error('Failed to parse backend websocket payload:', error, rawMessage);
      return;
    }

    switch (message.type) {
      case 'rosConnectionStatus':
        this.dispatchConnectionStatus(message.state, message.message);
        return;

      case 'agentPosition': {
        const { agentName, position } = message;
        if (!agentName || position == null) {
          return;
        }

        const x = Number(position.x);
        const y = Number(position.y);
        const z = Number(position.z);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          return;
        }

        this.dispatchEvent(
          new CustomEvent('agentPositions', {
            detail: {
              [agentName]: { x, y, z },
            } satisfies AgentPositionDict,
          }),
        );
        return;
      }

      case 'cameraImage':
        this.dispatchEvent(
          new CustomEvent<CameraImagePayload>(message.eventName, {
            detail: message.detail,
          }),
        );
        return;

      case 'droneStatus':
        this.dispatchEvent(
          new CustomEvent<{ agentName: string; status: DroneStatus }>('droneStatus', {
            detail: {
              agentName: message.agentName,
              status: message.status,
            },
          }),
        );
        return;

      default:
        console.warn('Ignoring unknown backend message:', message);
    }
  }

  private dispatchConnectionStatus(state: RosConnectionState, message: string) {
    this.dispatchEvent(
      new CustomEvent<RosConnectionStatus>('rosConnectionStatus', {
        detail: { state, message },
      }),
    );
  }

  async publishAgentTarget(agentName: string, target: AgentTargetCommand) {
    const response = await fetch(`/api/agents/${encodeURIComponent(agentName)}/target`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(target),
    });

    if (!response.ok) {
      throw new Error(
        `POST /api/agents/${encodeURIComponent(agentName)}/target failed with status ${response.status}`,
      );
    }
  }
}

export default RosService;
