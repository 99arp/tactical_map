import type { AgentPositionDict } from '../../shared/telemetry';
import { IsaacSimCoordinateConverter } from '../mission/isaacsim_mission';
import RosService from '../services/ros_subscriber';

type AgentPosition2D = {
  x: number;
  y: number;
};

type CanvasXyViewOptions = {
  rosService: RosService;
  coordinateConverter: IsaacSimCoordinateConverter;
  viewModeSelect: HTMLSelectElement;
  mapContainer: HTMLDivElement;
  canvas: HTMLCanvasElement;
};

export class CanvasXyView {
  private readonly rosService: RosService;
  private readonly coordinateConverter: IsaacSimCoordinateConverter;
  private readonly viewModeSelect: HTMLSelectElement;
  private readonly mapContainer: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly agents: Record<string, AgentPosition2D> = {};

  constructor(options: CanvasXyViewOptions) {
    this.rosService = options.rosService;
    this.coordinateConverter = options.coordinateConverter;
    this.viewModeSelect = options.viewModeSelect;
    this.mapContainer = options.mapContainer;
    this.canvas = options.canvas;

    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Unable to get 2D context for canvas XY view');
    }

    this.ctx = ctx;
  }

  initialize() {
    this.rosService.addEventListener('agentPositions', (event: Event) => {
      const positions = (event as CustomEvent<AgentPositionDict>).detail;
      for (const [name, position] of Object.entries(positions)) {
        this.agents[name] = { x: position.x, y: position.y };
      }

      if (!this.canvas.classList.contains('hidden')) {
        this.draw();
      }
    });

    this.viewModeSelect.addEventListener('change', () => {
      this.applyView();
    });

    window.addEventListener('resize', () => {
      if (!this.canvas.classList.contains('hidden')) {
        this.draw();
      }
    });

    this.applyView();
  }

  private applyView() {
    if (this.viewModeSelect.value === 'canvas') {
      this.mapContainer.classList.add('hidden');
      this.canvas.classList.remove('hidden');
      this.draw();
      return;
    }

    this.mapContainer.classList.remove('hidden');
    this.canvas.classList.add('hidden');
  }

  private draw() {
    const rect = this.canvas.getBoundingClientRect();
    if (this.canvas.width !== rect.width || this.canvas.height !== rect.height) {
      this.canvas.width = rect.width;
      this.canvas.height = rect.height;
    }

    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.fillStyle = '#111';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    if (Object.keys(this.agents).length === 0) {
      this.ctx.fillStyle = '#888';
      this.ctx.font = '16px system-ui, sans-serif';
      this.ctx.textAlign = 'center';
      this.ctx.fillText('No agents yet', this.canvas.width / 2, 24);
      return;
    }

    const half = this.coordinateConverter.getCanvasHalfExtentLocalUnits();
    const localCenter = this.coordinateConverter.getLocalCenter();
    const margin = 40;
    const drawWidth = this.canvas.width - margin * 2;
    const drawHeight = this.canvas.height - margin * 2;
    const scale = Math.min(drawWidth / (half * 2), drawHeight / (half * 2));
    const offsetX = this.canvas.width / 2;
    const offsetY = this.canvas.height / 2;

    const worldToScreen = (x: number, y: number): [number, number] => [
      offsetX + (x - localCenter.x) * scale,
      offsetY - (y - localCenter.y) * scale,
    ];

    this.ctx.strokeStyle = '#444';
    this.ctx.lineWidth = 1;

    {
      const [x0, y0] = worldToScreen(0, localCenter.y - half);
      const [x1, y1] = worldToScreen(0, localCenter.y + half);
      this.ctx.beginPath();
      this.ctx.moveTo(x0, y0);
      this.ctx.lineTo(x1, y1);
      this.ctx.stroke();
    }

    {
      const [x0, y0] = worldToScreen(localCenter.x - half, 0);
      const [x1, y1] = worldToScreen(localCenter.x + half, 0);
      this.ctx.beginPath();
      this.ctx.moveTo(x0, y0);
      this.ctx.lineTo(x1, y1);
      this.ctx.stroke();
    }

    this.ctx.fillStyle = '#0f0';
    this.ctx.strokeStyle = '#000';
    this.ctx.lineWidth = 1.5;
    this.ctx.font = '12px system-ui, sans-serif';
    this.ctx.textAlign = 'left';
    this.ctx.textBaseline = 'middle';

    for (const [name, position] of Object.entries(this.agents)) {
      const [screenX, screenY] = worldToScreen(position.x, position.y);
      this.ctx.beginPath();
      this.ctx.arc(screenX, screenY, 5, 0, Math.PI * 2);
      this.ctx.fill();
      this.ctx.stroke();
      this.ctx.fillStyle = '#fff';
      this.ctx.fillText(name, screenX + 9, screenY);
      this.ctx.fillStyle = '#0f0';
    }

    this.ctx.fillStyle = '#888';
    this.ctx.font = '12px system-ui, sans-serif';
    this.ctx.textAlign = 'right';
    this.ctx.fillText('Canvas XY view', this.canvas.width - 8, this.canvas.height - 8);
  }
}
