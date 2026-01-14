//// filepath: /home/qnc/tactical-map/src/visualizer_canvas.ts
import RosService from './ros_subscriber';
import AgentTypeGuesser from './agent_type_guesser';

type AgentPosition = { x: number; y: number; z: number };
type AgentDict = Record<string, AgentPosition>;
type AgentType = 'drone' | 'robot' | 'human';

interface AgentState {
    name: string;
    type: AgentType;
    position: AgentPosition;
}

interface ScreenAgentState extends AgentState {
    screenX: number;
    screenY: number;
}

class CanvasVisualizer {
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private rosService: RosService;
    private agents: Record<string, AgentState> = {};
    private guesser: AgentTypeGuesser;

    private readonly droneColor = '#00ff00';      // Green
    private readonly robotColor = '#ff00ff';      // Magenta
    private readonly humanColor = '#00ccff';      // Cyan

    // Emoji glyphs (3rd-ish “person” for human, similar style for others)
    private readonly glyphs: Record<AgentType, string> = {
        drone: '🚁',   // closest to “drone”
        robot: '🤖',
        human: '🧑',   // your requested “third” person-styled icon
    };

    private debugMode = false;
    private droneOneGrid: { x: number; y: number }[] = []; // NEW
    private droneTwoGrid: { x: number; y: number }[] = []; // NEW

    constructor(canvasId: string, rosService: RosService) {
        this.canvas = document.getElementById(canvasId) as HTMLCanvasElement;
        if (!this.canvas) {
            throw new Error(`Canvas with id "${canvasId}" not found`);
        }

        const ctx = this.canvas.getContext('2d');
        if (!ctx) {
            throw new Error('Unable to get 2D context from canvas');
        }

        this.ctx = ctx;
        this.rosService = rosService;
        this.guesser = new AgentTypeGuesser();

        // 1km x 1km grid, 1px per meter
        this.canvas.width = 1000;
        this.canvas.height = 1000;

        this.rosService.addEventListener('agentPositions', (ev: Event) => {
            const detail = (ev as CustomEvent<AgentDict>).detail;
            this.handleAgentPositions(detail);
        });

        // NEW: listen for grid updates
        this.rosService.addEventListener('droneOneGrid', (ev: Event) => {
            const msg = (ev as CustomEvent<any>).detail;
            this.droneOneGrid = this.extractGridPoints(msg);
            if (this.debugMode) this.redraw();
        });

        this.rosService.addEventListener('droneTwoGrid', (ev: Event) => {
            const msg = (ev as CustomEvent<any>).detail;
            this.droneTwoGrid = this.extractGridPoints(msg);
            if (this.debugMode) this.redraw();
        });

        this.drawBackground();
    }

    private handleAgentPositions(newAgents: AgentDict) {
        Object.entries(newAgents).forEach(([name, pos]) => {
            if (!this.agents[name]) {
                const type = this.guesser.guess(name);
                this.agents[name] = {
                    name,
                    type,
                    position: pos,
                };
            } else {
                this.agents[name].position = pos;
            }
        });

        this.redraw();
    }

    private drawBackground() {
        const { ctx, canvas } = this;
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        ctx.fillStyle = '#111';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.strokeStyle = '#333';
        ctx.lineWidth = 1;

        for (let i = 0; i <= 1000; i += 100) {
            ctx.beginPath();
            ctx.moveTo(i, 0);
            ctx.lineTo(i, 1000);
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(0, i);
            ctx.lineTo(1000, i);
            ctx.stroke();
        }
    }

    // Make this public so main.ts can call it
    setDebugMode(on: boolean) {
        this.debugMode = on;
        this.redraw();
    }

    private redraw() {
        this.drawBackground();

        let screenAgents: ScreenAgentState[] = [];

        for (const agent of Object.values(this.agents)) {
            const { position } = agent;
            const worldX = position.x;
            const worldY = position.y;

            const x = worldX + 500;
            const y = 1000 - (worldY + 500);

            if (x < 0 || x > 1000 || y < 0 || y > 1000) continue;

            screenAgents.push({
                ...agent,
                screenX: x,
                screenY: y,
            });
        }

        // Debug-only props
        if (this.debugMode) {
            this.drawTrapProp(336, -303);
            this.drawGridPoints(this.droneOneGrid, '#ff00ff'); // magenta-ish
            this.drawGridPoints(this.droneTwoGrid, '#00ff00'); // green-ish
        }

        // De‑overlap icons
        screenAgents = this.resolveMarkerOverlaps(screenAgents);

        // Draw icons
        screenAgents.forEach((agent) => {
            this.drawAgentMarker(agent);
        });

        // Draw labels
        this.layoutAndDrawLabels(screenAgents);
    }

    // NEW: simple trap marker at map coordinates (x,y)
    private drawTrapProp(worldX: number, worldY: number) {
        const { ctx } = this;

        const x = worldX + 500;
        const y = 1000 - (worldY + 500);

        // small red square with an X
        const size = 12;
        ctx.save();
        ctx.strokeStyle = '#ff0000';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.rect(x - size / 2, y - size / 2, size, size);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x - size / 2, y - size / 2);
        ctx.lineTo(x + size / 2, y + size / 2);
        ctx.moveTo(x + size / 2, y - size / 2);
        ctx.lineTo(x - size / 2, y + size / 2);
        ctx.stroke();
        ctx.restore();
    }

    // Interpret incoming msg into [{x,y}, ...]
    private extractGridPoints(msg: any): { x: number; y: number }[] {
        if (!msg) return [];
        // Flexible: support {points:[{x,y}]} or plain array [{x,y}]
        const pts = Array.isArray(msg.points) ? msg.points : (Array.isArray(msg) ? msg : []);
        return pts
            .map((p: any) => ({ x: Number(p.x), y: Number(p.y) }))
            .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
    }

    private drawGridPoints(points: { x: number; y: number }[], color: string) {
        const { ctx } = this;
        const radius = 2;

        ctx.save();
        ctx.fillStyle = color;
        points.forEach(p => {
            const x = p.x + 500;
            const y = 1000 - (p.y + 500);
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fill();
        });
        ctx.restore();
    }

    private resolveMarkerOverlaps(agents: ScreenAgentState[]): ScreenAgentState[] {
        const markerRadius = 10; // emoji are a bit bigger
        const minDistance = markerRadius * 2.5;

        for (let iteration = 0; iteration < 3; iteration++) {
            for (let i = 0; i < agents.length; i++) {
                for (let j = i + 1; j < agents.length; j++) {
                    const a = agents[i];
                    const b = agents[j];

                    const dx = b.screenX - a.screenX;
                    const dy = b.screenY - a.screenY;
                    const dist = Math.sqrt(dx * dx + dy * dy);

                    if (dist < minDistance && dist > 0) {
                        const angle = Math.atan2(dy, dx);
                        const pushDist = (minDistance - dist) / 2;

                        a.screenX -= Math.cos(angle) * pushDist;
                        a.screenY -= Math.sin(angle) * pushDist;

                        b.screenX += Math.cos(angle) * pushDist;
                        b.screenY += Math.sin(angle) * pushDist;
                    }
                }
            }
        }

        return agents;
    }

    private drawAgentMarker(agent: ScreenAgentState) {
        const { ctx } = this;
        const { screenX: x, screenY: y, type } = agent;

        const glyph = this.glyphs[type];
        const color = this.getColorForType(type);

        // Emoji: font size fairly large so icon is visible
        ctx.font = 'bold 22px system-ui, emoji';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        // Optional halo to make it pop on dark bg
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 2;
        ctx.strokeText(glyph, x, y);

        // But we can’t really recolor emoji reliably; the `color` is mostly for label/leader line
        ctx.fillText(glyph, x, y);
    }

    private layoutAndDrawLabels(screenAgents: ScreenAgentState[]): void {
        const ctx = this.ctx;
        ctx.font = '12px monospace';
        ctx.textBaseline = 'top';

        type LabelBox = { x: number; y: number; width: number; height: number };
        const placed: LabelBox[] = [];

        const verticalOffset = 16;   // vertical gap above marker
        const stepX = 20;            // how far to shift left/right when avoiding overlaps
        const maxShifts = 5;         // +/- shifts to try
        const glyphRadius = 8;       // half-size of glyph/marker area

        for (const agent of screenAgents) {
            const text = agent.name;
            const m = ctx.measureText(text);
            const w = m.width;
            const h = 14;

            const baseY = agent.screenY - verticalOffset - h;
            let bestX = agent.screenX - w / 2;
            let bestY = baseY;

            let chosen: LabelBox | null = null;

            const candidates: number[] = [0];
            for (let i = 1; i <= maxShifts; i++) {
                candidates.push(i, -i);
            }

            for (const k of candidates) {
                const cx = agent.screenX - w / 2 + k * stepX;
                const cy = baseY;

                const box: LabelBox = { x: cx, y: cy, width: w, height: h };
                if (!this.intersectsAny(box, placed)) {
                    bestX = cx;
                    bestY = cy;
                    chosen = box;
                    placed.push(box);
                    break;
                }
            }

            if (!chosen) {
                const box: LabelBox = { x: bestX, y: bestY, width: w, height: h };
                placed.push(box);
            }

            // Draw leader line but stop before it hits the glyph
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1;
            ctx.beginPath();
            // start just above the glyph, not at exact center
            const startX = agent.screenX;
            const startY = agent.screenY - glyphRadius;
            const endX = bestX + w / 2;
            const endY = bestY + h;
            ctx.moveTo(startX, startY);
            ctx.lineTo(endX, endY);
            ctx.stroke();

            // Label
            ctx.fillStyle = this.getColorForType(agent.type);
            ctx.fillText(text, bestX, bestY);
        }
    }

    private getColorForType(type: AgentType): string {
        switch (type) {
            case 'drone':
                return this.droneColor;
            case 'robot':
                return this.robotColor;
            case 'human':
                return this.humanColor;
        }
    }

    private intersectsAny(
        box: { x: number; y: number; width: number; height: number },
        others: { x: number; y: number; width: number; height: number }[],
    ): boolean {
        return others.some((b) => {
            const noOverlap =
                box.x + box.width < b.x ||
                box.x > b.x + b.width ||
                box.y + box.height < b.y ||
                box.y > b.y + b.height;
            return !noOverlap;
        });
    }
}

export default CanvasVisualizer;