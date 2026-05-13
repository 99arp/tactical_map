import type { AgentDetailsCatalogEntry, AgentKind } from '../../../shared/agent_details';
import type { AgentPosition, DroneStatus } from '../../../shared/telemetry';
import { IsaacSimCoordinateConverter } from '../../mission/isaacsim_mission';

type AgentRuntimeSnapshot = {
  position: AgentPosition | null;
  lastPositionAtMs: number | null;
  droneStatus: DroneStatus | null;
};

function createRow(label: string, initialValue = 'Waiting for telemetry') {
  const row = document.createElement('div');
  row.className = 'agent-details-row';

  const labelEl = document.createElement('span');
  labelEl.className = 'agent-details-label';
  labelEl.textContent = label;

  const valueEl = document.createElement('span');
  valueEl.className = 'agent-details-value';
  valueEl.textContent = initialValue;

  row.append(labelEl, valueEl);
  return { row, valueEl };
}

function formatAgentKind(kind: AgentKind) {
  switch (kind) {
    case 'drone':
      return 'Drone';
    case 'robot':
      return 'Carter';
    default:
      return 'Human';
  }
}

function formatWorldPosition(position: AgentPosition | null) {
  if (!position) {
    return 'Waiting for telemetry';
  }

  return `x=${position.x.toFixed(2)}  y=${position.y.toFixed(2)}  z=${position.z.toFixed(2)} m`;
}

function formatGpsPosition(
  converter: IsaacSimCoordinateConverter,
  position: AgentPosition | null,
) {
  if (!position) {
    return 'Waiting for telemetry';
  }

  const gps = converter.localToGps(position.x, position.y, position.z);
  return `${gps.lat.toFixed(7)}, ${gps.lon.toFixed(7)}  alt ${gps.alt.toFixed(2)} m`;
}

function formatPositionAge(timestampMs: number | null) {
  if (!timestampMs) {
    return 'No samples yet';
  }

  const ageMs = Math.max(0, Date.now() - timestampMs);
  if (ageMs < 1_000) {
    return 'Live';
  }
  if (ageMs < 60_000) {
    return `${Math.round(ageMs / 1_000)} s ago`;
  }

  return `${Math.round(ageMs / 60_000)} min ago`;
}

function formatTriState(value: boolean | null, truthy: string, falsy: string) {
  if (value == null) {
    return 'Unknown';
  }

  return value ? truthy : falsy;
}

abstract class AgentDetailsWidget {
  readonly root: HTMLDivElement;

  protected readonly metadata: AgentDetailsCatalogEntry;
  protected readonly coordinateConverter: IsaacSimCoordinateConverter;
  private readonly titleEl: HTMLDivElement;
  private readonly kindBadgeEl: HTMLSpanElement;
  private readonly worldPositionEl: HTMLSpanElement;
  private readonly gpsPositionEl: HTMLSpanElement;
  private readonly poseAgeEl: HTMLSpanElement;
  private readonly controlSurfaceEl: HTMLSpanElement;
  private readonly targetFrameEl: HTMLSpanElement;
  protected readonly detailsBodyEl: HTMLDivElement;

  constructor(
    metadata: AgentDetailsCatalogEntry,
    coordinateConverter: IsaacSimCoordinateConverter,
  ) {
    this.metadata = metadata;
    this.coordinateConverter = coordinateConverter;
    this.root = document.createElement('div');
    this.root.className = `agent-details-widget agent-details-widget-${metadata.agentType}`;

    const header = document.createElement('div');
    header.className = 'agent-details-header';

    this.titleEl = document.createElement('div');
    this.titleEl.className = 'agent-details-title';
    this.titleEl.textContent = metadata.agentName;

    this.kindBadgeEl = document.createElement('span');
    this.kindBadgeEl.className = 'agent-details-kind';
    this.kindBadgeEl.textContent = formatAgentKind(metadata.agentType);

    header.append(this.titleEl, this.kindBadgeEl);

    const commonSection = document.createElement('div');
    commonSection.className = 'agent-details-section';

    const commonHeading = document.createElement('div');
    commonHeading.className = 'agent-details-section-title';
    commonHeading.textContent = 'Live State';

    const worldPositionRow = createRow('World XYZ');
    this.worldPositionEl = worldPositionRow.valueEl;

    const gpsPositionRow = createRow('GPS');
    this.gpsPositionEl = gpsPositionRow.valueEl;

    const poseAgeRow = createRow('Pose age');
    this.poseAgeEl = poseAgeRow.valueEl;

    const controlSurfaceRow = createRow('Control surface');
    this.controlSurfaceEl = controlSurfaceRow.valueEl;

    const targetFrameRow = createRow('Target frame');
    this.targetFrameEl = targetFrameRow.valueEl;

    commonSection.append(
      commonHeading,
      worldPositionRow.row,
      gpsPositionRow.row,
      poseAgeRow.row,
      controlSurfaceRow.row,
      targetFrameRow.row,
    );

    const topicsSection = document.createElement('div');
    topicsSection.className = 'agent-details-section';

    const topicsHeading = document.createElement('div');
    topicsHeading.className = 'agent-details-section-title';
    topicsHeading.textContent = 'ROS Topics';

    const topicsList = document.createElement('div');
    topicsList.className = 'agent-details-topics';

    for (const rosTopic of metadata.rosTopics) {
      const topicRow = document.createElement('div');
      topicRow.className = 'agent-details-topic-row';

      const topicLabel = document.createElement('span');
      topicLabel.className = 'agent-details-topic-label';
      topicLabel.textContent = rosTopic.label;

      const topicValue = document.createElement('code');
      topicValue.className = 'agent-details-topic-value';
      topicValue.textContent = rosTopic.topic;

      topicRow.append(topicLabel, topicValue);
      topicsList.append(topicRow);
    }

    topicsSection.append(topicsHeading, topicsList);

    this.detailsBodyEl = document.createElement('div');
    this.detailsBodyEl.className = 'agent-details-body';
    this.detailsBodyEl.append(commonSection, topicsSection);

    this.root.append(header, this.detailsBodyEl);
  }

  update(snapshot: AgentRuntimeSnapshot) {
    this.worldPositionEl.textContent = formatWorldPosition(snapshot.position);
    this.gpsPositionEl.textContent = formatGpsPosition(this.coordinateConverter, snapshot.position);
    this.poseAgeEl.textContent = formatPositionAge(snapshot.lastPositionAtMs);

    if (this.metadata.control) {
      this.controlSurfaceEl.textContent =
        `${this.metadata.control.interfaceName} -> ${this.metadata.control.backendTarget}`;
      this.targetFrameEl.textContent = this.metadata.control.targetFrame;
    } else {
      this.controlSurfaceEl.textContent = 'Read-only';
      this.targetFrameEl.textContent = 'N/A';
    }

    this.updateSpecific(snapshot);
  }

  protected abstract buildSpecificSection(): HTMLElement;

  protected abstract updateSpecific(snapshot: AgentRuntimeSnapshot): void;

  protected mountSpecificSection(section: HTMLElement) {
    this.detailsBodyEl.append(section);
  }
}

class DroneDetailsWidget extends AgentDetailsWidget {
  private vehicleIdEl!: HTMLSpanElement;
  private armEl!: HTMLSpanElement;
  private readinessEl!: HTMLSpanElement;
  private landedEl!: HTMLSpanElement;
  private autopilotEl!: HTMLSpanElement;
  private issueEl!: HTMLSpanElement;

  constructor(
    metadata: AgentDetailsCatalogEntry,
    coordinateConverter: IsaacSimCoordinateConverter,
  ) {
    super(metadata, coordinateConverter);
    this.mountSpecificSection(this.buildSpecificSection());
  }

  protected buildSpecificSection(): HTMLElement {
    const section = document.createElement('div');
    section.className = 'agent-details-section';

    const heading = document.createElement('div');
    heading.className = 'agent-details-section-title';
    heading.textContent = 'Drone Systems';

    const vehicleIdRow = createRow('Vehicle ID', this.metadata.vehicleId != null ? String(this.metadata.vehicleId) : 'Unknown');
    this.vehicleIdEl = vehicleIdRow.valueEl;

    const armRow = createRow('Arm');
    this.armEl = armRow.valueEl;

    const readinessRow = createRow('Readiness');
    this.readinessEl = readinessRow.valueEl;

    const landedRow = createRow('Flight state');
    this.landedEl = landedRow.valueEl;

    const autopilotRow = createRow('Autopilot');
    this.autopilotEl = autopilotRow.valueEl;

    const issueRow = createRow('Alert');
    this.issueEl = issueRow.valueEl;

    section.append(
      heading,
      vehicleIdRow.row,
      armRow.row,
      readinessRow.row,
      landedRow.row,
      autopilotRow.row,
      issueRow.row,
    );

    return section;
  }

  protected updateSpecific(snapshot: AgentRuntimeSnapshot) {
    this.vehicleIdEl.textContent = this.metadata.vehicleId != null ? String(this.metadata.vehicleId) : 'Unknown';

    const status = snapshot.droneStatus;
    if (!status) {
      this.armEl.textContent = 'Waiting for telemetry';
      this.readinessEl.textContent = 'Waiting for telemetry';
      this.landedEl.textContent = 'Waiting for telemetry';
      this.autopilotEl.textContent = 'Waiting for telemetry';
      this.issueEl.textContent = 'No active alert';
      return;
    }

    this.armEl.textContent = formatTriState(status.armed, 'Armed', 'Disarmed');
    this.readinessEl.textContent = formatTriState(
      status.readyToTakeoff,
      'Ready to take off',
      'Not ready',
    );
    this.landedEl.textContent = status.landedState;
    this.autopilotEl.textContent = status.autopilotState;
    this.issueEl.textContent = status.issueText ?? 'No active alert';
  }
}

class RobotDetailsWidget extends AgentDetailsWidget {
  private mobilityEl!: HTMLSpanElement;
  private backendEl!: HTMLSpanElement;
  private commandTargetEl!: HTMLSpanElement;

  constructor(
    metadata: AgentDetailsCatalogEntry,
    coordinateConverter: IsaacSimCoordinateConverter,
  ) {
    super(metadata, coordinateConverter);
    this.mountSpecificSection(this.buildSpecificSection());
  }

  protected buildSpecificSection(): HTMLElement {
    const section = document.createElement('div');
    section.className = 'agent-details-section';

    const heading = document.createElement('div');
    heading.className = 'agent-details-section-title';
    heading.textContent = 'Carter Control';

    const mobilityRow = createRow('Mobility', 'Ground robot');
    this.mobilityEl = mobilityRow.valueEl;

    const backendRow = createRow('Backend');
    this.backendEl = backendRow.valueEl;

    const commandTargetRow = createRow('Target endpoint');
    this.commandTargetEl = commandTargetRow.valueEl;

    section.append(heading, mobilityRow.row, backendRow.row, commandTargetRow.row);
    return section;
  }

  protected updateSpecific(_snapshot: AgentRuntimeSnapshot) {
    this.mobilityEl.textContent = 'Ground robot';
    this.backendEl.textContent = this.metadata.control?.backendType ?? 'Read-only';
    this.commandTargetEl.textContent = this.metadata.control?.backendTarget ?? 'N/A';
  }
}

class HumanDetailsWidget extends AgentDetailsWidget {
  private mobilityEl!: HTMLSpanElement;
  private backendEl!: HTMLSpanElement;
  private commandTargetEl!: HTMLSpanElement;

  constructor(
    metadata: AgentDetailsCatalogEntry,
    coordinateConverter: IsaacSimCoordinateConverter,
  ) {
    super(metadata, coordinateConverter);
    this.mountSpecificSection(this.buildSpecificSection());
  }

  protected buildSpecificSection(): HTMLElement {
    const section = document.createElement('div');
    section.className = 'agent-details-section';

    const heading = document.createElement('div');
    heading.className = 'agent-details-section-title';
    heading.textContent = 'Human Control';

    const mobilityRow = createRow('Mobility', 'Pedestrian');
    this.mobilityEl = mobilityRow.valueEl;

    const backendRow = createRow('Backend');
    this.backendEl = backendRow.valueEl;

    const commandTargetRow = createRow('Target endpoint');
    this.commandTargetEl = commandTargetRow.valueEl;

    section.append(heading, mobilityRow.row, backendRow.row, commandTargetRow.row);
    return section;
  }

  protected updateSpecific(_snapshot: AgentRuntimeSnapshot) {
    this.mobilityEl.textContent = 'Pedestrian';
    this.backendEl.textContent = this.metadata.control?.backendType ?? 'Read-only';
    this.commandTargetEl.textContent = this.metadata.control?.backendTarget ?? 'N/A';
  }
}

function createWidgetForAgent(
  metadata: AgentDetailsCatalogEntry,
  coordinateConverter: IsaacSimCoordinateConverter,
) {
  switch (metadata.agentType) {
    case 'drone':
      return new DroneDetailsWidget(metadata, coordinateConverter);
    case 'robot':
      return new RobotDetailsWidget(metadata, coordinateConverter);
    default:
      return new HumanDetailsWidget(metadata, coordinateConverter);
  }
}

class AgentDetailsPanel {
  private readonly root: HTMLElement;
  private readonly metadataByAgent = new Map<string, AgentDetailsCatalogEntry>();
  private readonly snapshots = new Map<string, AgentRuntimeSnapshot>();
  private readonly coordinateConverter: IsaacSimCoordinateConverter;

  private activeAgentName: string | null = null;
  private activeWidget: AgentDetailsWidget | null = null;

  constructor(
    containerId: string,
    entries: AgentDetailsCatalogEntry[],
    coordinateConverter: IsaacSimCoordinateConverter,
  ) {
    this.coordinateConverter = coordinateConverter;
    const root = document.getElementById(containerId);
    if (!root) {
      throw new Error(`Agent details container "${containerId}" not found`);
    }

    this.root = root;
    for (const entry of entries) {
      this.metadataByAgent.set(entry.agentName, entry);
      this.snapshots.set(entry.agentName, {
        position: null,
        lastPositionAtMs: null,
        droneStatus: null,
      });
    }

    this.renderEmptyState();
  }

  selectAgent(agentName: string) {
    const metadata = this.metadataByAgent.get(agentName);
    if (!metadata) {
      return;
    }

    this.activeAgentName = agentName;
    this.activeWidget = createWidgetForAgent(metadata, this.coordinateConverter);
    this.root.replaceChildren(this.activeWidget.root);
    this.root.dataset.empty = 'false';
    this.refresh();
  }

  updateAgentPosition(agentName: string, position: AgentPosition) {
    const snapshot = this.getOrCreateSnapshot(agentName);
    snapshot.position = position;
    snapshot.lastPositionAtMs = Date.now();
    this.refresh(agentName);
  }

  updateDroneStatus(agentName: string, status: DroneStatus) {
    const snapshot = this.getOrCreateSnapshot(agentName);
    snapshot.droneStatus = status;
    this.refresh(agentName);
  }

  private getOrCreateSnapshot(agentName: string) {
    const existing = this.snapshots.get(agentName);
    if (existing) {
      return existing;
    }

    const created: AgentRuntimeSnapshot = {
      position: null,
      lastPositionAtMs: null,
      droneStatus: null,
    };
    this.snapshots.set(agentName, created);
    return created;
  }

  private refresh(agentName = this.activeAgentName ?? '') {
    if (!this.activeWidget || !this.activeAgentName || this.activeAgentName !== agentName) {
      return;
    }

    const snapshot = this.snapshots.get(this.activeAgentName);
    if (!snapshot) {
      return;
    }

    this.activeWidget.update(snapshot);
  }

  private renderEmptyState() {
    const empty = document.createElement('div');
    empty.className = 'agent-details-empty';
    empty.textContent = 'Double-click any agent on the map to inspect live telemetry, GPS, ROS topics, and control endpoints.';
    this.root.replaceChildren(empty);
    this.root.dataset.empty = 'true';
  }
}

export default AgentDetailsPanel;
