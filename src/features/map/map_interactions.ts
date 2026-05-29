import type { Map as MapLibreMap, GeoJSONSource } from 'maplibre-gl';
import DroneAltitudePrompt from './drone_altitude_prompt';
import { buildDragPreviewFeatureCollection } from './map_geojson';
import {
  IsaacSimCoordinateConverter,
  type TreeFieldResponse,
} from '../../mission/isaacsim_mission';
import RosService from '../../services/ros_subscriber';
import { routeAround } from '../../../shared/tree_avoidance';
import type { AgentCommandCapability } from '../../../shared/agent_control';
import type { AgentState, DragState } from './map_types';

type CommandStatusTone = 'info' | 'success' | 'error';

type MapInteractionControllerOptions = {
  map: MapLibreMap;
  mapWrapper: HTMLElement;
  rosService: RosService;
  coordinateConverter: IsaacSimCoordinateConverter;
  controlCapabilitiesByAgent: Map<string, AgentCommandCapability>;
  getAgent: (agentName: string) => AgentState | undefined;
  markTrailVisible: (agentName: string) => void;
  getTreeField: () => TreeFieldResponse | null;
  onAgentInspect?: (agentName: string) => void;
  onRequestUpdate: () => void;
};

const HIT_RADIUS_PX = 14;

export class MapInteractionController {
  private readonly map: MapLibreMap;
  private readonly rosService: RosService;
  private readonly coordinateConverter: IsaacSimCoordinateConverter;
  private readonly controlCapabilitiesByAgent: Map<string, AgentCommandCapability>;
  private readonly getAgent: (agentName: string) => AgentState | undefined;
  private readonly markTrailVisible: (agentName: string) => void;
  private readonly getTreeField: () => TreeFieldResponse | null;
  private readonly onAgentInspect?: (agentName: string) => void;
  private readonly onRequestUpdate: () => void;
  private readonly commandStatusEl: HTMLDivElement;
  private readonly droneAltitudePrompt = new DroneAltitudePrompt();

  private dragState: DragState | null = null;
  private commandStatusTimer: number | null = null;
  private initialized = false;

  constructor(options: MapInteractionControllerOptions) {
    this.map = options.map;
    this.rosService = options.rosService;
    this.coordinateConverter = options.coordinateConverter;
    this.controlCapabilitiesByAgent = options.controlCapabilitiesByAgent;
    this.getAgent = options.getAgent;
    this.markTrailVisible = options.markTrailVisible;
    this.getTreeField = options.getTreeField;
    this.onAgentInspect = options.onAgentInspect;
    this.onRequestUpdate = options.onRequestUpdate;
    this.commandStatusEl = this.ensureCommandStatusElement(options.mapWrapper);
  }

  bindInteractionHandlers() {
    if (this.initialized) {
      return;
    }

    this.initialized = true;
    this.map.doubleClickZoom.disable();

    const canvas = this.map.getCanvas();
    this.bindContextMenuSuppression(canvas);
    this.bindAgentTaskingHandlers(canvas);
    this.bindAgentInspectionHandlers(canvas);
    this.bindEscapeToCancelTasking();
  }

  refreshDragPreview() {
    const source = this.map.getSource('drag-preview') as GeoJSONSource | undefined;
    source?.setData(buildDragPreviewFeatureCollection(this.dragState) as any);
  }

  cancelDrag(preserveStatus = false) {
    this.dragState = null;
    this.map.dragPan.enable();
    this.map.getCanvas().style.cursor = '';
    if (!preserveStatus) {
      this.clearCommandStatus();
    }
    this.refreshDragPreview();
  }

  private bindContextMenuSuppression(canvas: HTMLCanvasElement) {
    canvas.addEventListener('contextmenu', (event) => {
      event.preventDefault();
    });

    window.addEventListener('contextmenu', (event) => {
      if (this.dragState) {
        event.preventDefault();
      }
    });
  }

  private bindAgentTaskingHandlers(canvas: HTMLCanvasElement) {
    const map = this.map;
    canvas.addEventListener('pointerdown', (event: PointerEvent) => {
      if (event.button !== 2) {
        return;
      }

      event.preventDefault();

      if (this.dragState) {
        this.cancelDrag();
      }

      const point = this.getCanvasPointFromMouseEvent(event);
      if (!point) {
        return;
      }

      const agentName = this.findAgentNameAtPoint(point);
      if (!agentName || !this.canDragAgent(agentName)) {
        return;
      }

      this.beginDrag(agentName, event.pointerId);
      canvas.setPointerCapture(event.pointerId);
    });

    canvas.addEventListener('pointermove', (event: PointerEvent) => {
      if (!this.dragState || event.pointerId !== this.dragState.pointerId) {
        return;
      }

      const pointer = this.getMapPointerFromPointerEvent(event);
      if (!pointer) {
        return;
      }

      this.dragState.target = {
        lat: pointer.lat,
        lon: pointer.lon,
      };
      this.dragState.hasMoved = true;
      this.refreshDragPreview();
    });

    map.on('mousemove', (event: any) => {
      if (!this.dragState) {
        return;
      }

      this.dragState.target = {
        lat: Number(event.lngLat.lat),
        lon: Number(event.lngLat.lng),
      };
      this.refreshDragPreview();
    });

    canvas.addEventListener('pointerup', (event: PointerEvent) => {
      if (!this.dragState || event.pointerId !== this.dragState.pointerId) {
        return;
      }

      event.preventDefault();

      const pointer = this.getMapPointerFromPointerEvent(event);
      if (!pointer) {
        this.cancelDrag();
        this.onRequestUpdate();
        return;
      }

      if (!this.dragState.hasMoved) {
        this.dragState.pointerId = null;
        this.setCommandStatus(
          `${this.dragState.agentName}: move the cursor, then left-click a destination. Esc cancels.`,
          'info',
        );
        this.onRequestUpdate();
        return;
      }

      void this.commitDrag(pointer.lat, pointer.lon);
    });

    canvas.addEventListener('pointercancel', (event: PointerEvent) => {
      if (!this.dragState || event.pointerId !== this.dragState.pointerId) {
        return;
      }

      this.cancelDrag();
      this.onRequestUpdate();
    });

    canvas.addEventListener('lostpointercapture', () => {
      if (!this.dragState || this.dragState.pointerId == null) {
        return;
      }

      this.cancelDrag();
      this.onRequestUpdate();
    });

    map.on('click', (event: any) => {
      if (!this.dragState || Number(event.originalEvent?.button ?? 0) !== 0) {
        return;
      }

      void this.commitDrag(Number(event.lngLat.lat), Number(event.lngLat.lng));
    });
  }

  private bindAgentInspectionHandlers(canvas: HTMLCanvasElement) {
    const map = this.map;
    map.on('dblclick', (event: any) => {
      event.preventDefault?.();

      if (this.dragState) {
        return;
      }

      const agentName = this.findAgentNameAtPoint(event.point);
      if (!agentName) {
        return;
      }

      this.onAgentInspect?.(agentName);
    });

    canvas.addEventListener('dblclick', (event: MouseEvent) => {
      if (event.button !== 0) {
        return;
      }

      const point = this.getCanvasPointFromMouseEvent(event);
      if (!point) {
        return;
      }

      const agentName = this.findAgentNameAtPoint(point);
      if (!agentName) {
        return;
      }

      event.preventDefault();
      this.onAgentInspect?.(agentName);
    });
  }

  private bindEscapeToCancelTasking() {
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        this.cancelDrag();
      }
    });
  }

  private beginDrag(agentName: string, pointerId: number) {
    const agent = this.getAgent(agentName);
    if (!agent) {
      return;
    }

    const origin = this.coordinateConverter.localToLatLon(agent.position.x, agent.position.y);
    this.dragState = {
      agentName,
      origin,
      target: origin,
      hasMoved: false,
      pointerId,
    };

    this.map.dragPan.disable();
    this.map.getCanvas().style.cursor = 'crosshair';
    this.setCommandStatus(
      `${agentName}: right-drag and release, or left-click a destination. Esc cancels.`,
      'info',
    );
    this.refreshDragPreview();
  }

  private async commitDrag(lat: number, lon: number) {
    if (!this.dragState) {
      return;
    }

    const { agentName } = this.dragState;
    const agent = this.getAgent(agentName);
    const capability = this.controlCapabilitiesByAgent.get(agentName);
    if (!agent || !capability?.draggable) {
      this.cancelDrag();
      return;
    }

    const currentGps = this.coordinateConverter.localToGps(
      agent.position.x,
      agent.position.y,
      agent.position.z,
    );
    const targetLocal = this.coordinateConverter.latLonToLocal(lat, lon, currentGps.alt);
    let relativeAltMeters: number | null = null;

    try {
      if (capability.targetFrame === 'wgs84') {
        const defaultHeightMeters = Math.max(10, Math.round(Math.max(agent.position.z, 0)));
        relativeAltMeters = defaultHeightMeters;

        if (capability.requiresAltitudePrompt) {
          const response = await this.droneAltitudePrompt.request(agentName, defaultHeightMeters);
          if (response == null) {
            this.cancelDrag();
            this.onRequestUpdate();
            return;
          }

          relativeAltMeters = Number(response);
          if (!Number.isFinite(relativeAltMeters) || relativeAltMeters <= 0) {
            this.cancelDrag();
            this.onRequestUpdate();
            return;
          }
        }

        await this.rosService.publishAgentTarget(agentName, {
          frame: 'wgs84',
          lat,
          lon,
          relativeAltMeters,
        });
      } else {
        await this.rosService.publishAgentTarget(agentName, {
          frame: 'isaacsim_local',
          x: targetLocal.x,
          y: targetLocal.y,
          z: targetLocal.z,
        });
      }

      this.markTrailVisible(agentName);
      const note = this.describeRouting(
        agentName,
        { x: agent.position.x, y: agent.position.y },
        { x: targetLocal.x, y: targetLocal.y },
        relativeAltMeters,
      );
      this.setCommandStatus(note.message, note.tone, note.autoClearMs);
    } catch (error) {
      this.setCommandStatus(
        `Failed to send ${agentName} target: ${error instanceof Error ? error.message : String(error)}`,
        'error',
        5000,
      );
    } finally {
      this.cancelDrag(true);
      this.onRequestUpdate();
    }
  }

  // Re-run the shared trunk router to tell the operator whether the agent can
  // head straight there. Exact for drones (same clearance the server uses);
  // approximate for ground agents, which route with their own clearance.
  private describeRouting(
    agentName: string,
    from: { x: number; y: number },
    to: { x: number; y: number },
    relativeAltMeters: number | null,
  ): { message: string; tone: CommandStatusTone; autoClearMs: number } {
    const sent = {
      message: `Sent target to ${agentName}`,
      tone: 'success' as CommandStatusTone,
      autoClearMs: 3500,
    };

    const field = this.getTreeField();
    if (!field || field.centers.length === 0) {
      return sent;
    }

    // Drones above the canopy fly straight, matching the server's altitude gate.
    if (
      relativeAltMeters != null &&
      field.canopyTopM != null &&
      relativeAltMeters >= field.canopyTopM
    ) {
      return sent;
    }

    const clearance = field.clearanceM ?? 0.5;
    const route = routeAround(from, to, field.centers, field.radii, { clearance });
    const last = route[route.length - 1];
    const reachedGoal = last != null && Math.hypot(last.x - to.x, last.y - to.y) < 1e-3;

    if (!reachedGoal) {
      return {
        message: `${agentName}: can't reach there (blocked by trees) — going as close as possible`,
        tone: 'info',
        autoClearMs: 6000,
      };
    }

    if (route.length > 1) {
      return {
        message: `${agentName}: no direct path — routing around trees`,
        tone: 'info',
        autoClearMs: 6000,
      };
    }

    return sent;
  }

  private findAgentNameAtPoint(point: { x: number; y: number }) {
    const features = this.map.queryRenderedFeatures(
      [
        [point.x - HIT_RADIUS_PX, point.y - HIT_RADIUS_PX],
        [point.x + HIT_RADIUS_PX, point.y + HIT_RADIUS_PX],
      ],
      { layers: ['agent-points', 'agent-labels'] },
    );

    for (const feature of features) {
      const name = feature.properties?.name;
      if (typeof name === 'string' && name.length > 0) {
        return name;
      }
    }

    return null;
  }

  private getCanvasPointFromMouseEvent(event: MouseEvent) {
    const canvas = this.map.getCanvas();
    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;

    if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) {
      return null;
    }

    return { x, y };
  }

  private getMapPointerFromPointerEvent(event: PointerEvent) {
    return this.getMapPointerFromClientPosition(event.clientX, event.clientY);
  }

  private getMapPointerFromClientPosition(clientX: number, clientY: number) {
    const canvas = this.map.getCanvas();
    const bounds = canvas.getBoundingClientRect();
    const x = clientX - bounds.left;
    const y = clientY - bounds.top;

    if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) {
      return null;
    }

    const lngLat = this.map.unproject([x, y]);
    return {
      lat: Number(lngLat.lat),
      lon: Number(lngLat.lng),
    };
  }

  private canDragAgent(agentName: string) {
    return this.controlCapabilitiesByAgent.get(agentName)?.draggable ?? false;
  }

  private ensureCommandStatusElement(mapWrapper: HTMLElement) {
    let element = mapWrapper.querySelector('#map-command-status') as HTMLDivElement | null;
    if (!element) {
      element = document.createElement('div');
      element.id = 'map-command-status';
      element.className = 'map-command-status hidden';
      mapWrapper.append(element);
    }

    return element;
  }

  private setCommandStatus(message: string, tone: CommandStatusTone, autoClearMs?: number) {
    if (this.commandStatusTimer != null) {
      window.clearTimeout(this.commandStatusTimer);
      this.commandStatusTimer = null;
    }

    this.commandStatusEl.textContent = message;
    this.commandStatusEl.dataset.tone = tone;
    this.commandStatusEl.classList.remove('hidden');

    if (autoClearMs != null) {
      this.commandStatusTimer = window.setTimeout(() => {
        this.commandStatusTimer = null;
        this.clearCommandStatus();
      }, autoClearMs);
    }
  }

  private clearCommandStatus() {
    if (this.dragState) {
      return;
    }
    if (this.commandStatusTimer != null) {
      window.clearTimeout(this.commandStatusTimer);
      this.commandStatusTimer = null;
    }
    this.commandStatusEl.textContent = '';
    delete this.commandStatusEl.dataset.tone;
    this.commandStatusEl.classList.add('hidden');
  }
}
