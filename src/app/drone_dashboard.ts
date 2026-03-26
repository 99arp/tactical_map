import type { DroneStatus } from '../../shared/telemetry';
import type { IsaacSimMissionConfig } from '../mission/isaacsim_mission';

type DashboardTone = 'unknown' | 'ready' | 'active' | 'warning' | 'error';

type DroneDashboardRefs = {
  titleEl: HTMLDivElement;
  summaryEl: HTMLSpanElement;
  armEl: HTMLSpanElement;
  readinessEl: HTMLSpanElement;
  alertEl: HTMLSpanElement;
};

function collectDashboardRefs() {
  return Array.from(document.querySelectorAll('.drone-dashboard'))
    .map((root) => {
      const titleEl = root.querySelector('.drone-dashboard-title');
      const summaryEl = root.querySelector('[data-field="summary"]');
      const armEl = root.querySelector('[data-field="arm"]');
      const readinessEl = root.querySelector('[data-field="readiness"]');
      const alertEl = root.querySelector('[data-field="alert"]');

      if (
        !(titleEl instanceof HTMLDivElement) ||
        !(summaryEl instanceof HTMLSpanElement) ||
        !(armEl instanceof HTMLSpanElement) ||
        !(readinessEl instanceof HTMLSpanElement) ||
        !(alertEl instanceof HTMLSpanElement)
      ) {
        return null;
      }

      return {
        titleEl,
        summaryEl,
        armEl,
        readinessEl,
        alertEl,
      };
    })
    .filter((dashboard): dashboard is DroneDashboardRefs => dashboard != null);
}

function setTone(element: HTMLElement, tone: DashboardTone) {
  element.dataset.tone = tone;
}

function formatArmStatus(armed: boolean | null) {
  if (armed == null) {
    return 'Unknown';
  }

  return armed ? 'Armed' : 'Disarmed';
}

function isReadyForTakeoff(status: DroneStatus) {
  if (status.landedState !== 'on_ground' || status.issueSeverity !== 'none') {
    return false;
  }

  if (status.readyToTakeoff === true) {
    return true;
  }

  if (status.readyToTakeoff === false) {
    return false;
  }

  return status.autopilotState === 'Standby' || status.autopilotState === 'Active';
}

function formatReadinessStatus(status: DroneStatus) {
  switch (status.landedState) {
    case 'takeoff':
      return 'Taking off';
    case 'landing':
      return 'Landing';
    case 'in_air':
      return 'Airborne';
    default:
      break;
  }

  if (isReadyForTakeoff(status)) {
    return 'Ready for takeoff';
  }

  if (status.armed === true) {
    return 'Armed on ground';
  }

  if (status.readyToTakeoff === false) {
    return 'Preflight checks not ready';
  }

  return status.autopilotState || 'Waiting for MAVLink health';
}

function deriveSummary(status: DroneStatus): { label: string; tone: DashboardTone } {
  if (status.issueSeverity === 'error') {
    return { label: 'Error', tone: 'error' };
  }

  if (status.issueSeverity === 'warning') {
    return { label: 'Warning', tone: 'warning' };
  }

  if (status.landedState === 'takeoff') {
    return { label: 'Taking Off', tone: 'active' };
  }

  if (status.landedState === 'landing') {
    return { label: 'Landing', tone: 'warning' };
  }

  if (status.landedState === 'in_air') {
    return { label: 'Airborne', tone: 'active' };
  }

  if (isReadyForTakeoff(status)) {
    return { label: 'Ready', tone: 'ready' };
  }

  if (status.armed === true) {
    return { label: 'Armed', tone: 'active' };
  }

  return { label: 'Checking', tone: 'unknown' };
}

export class DroneDashboardController {
  private readonly dashboardsByDroneName = new Map<string, DroneDashboardRefs>();

  constructor(missionConfig: IsaacSimMissionConfig) {
    const titleElements = Array.from(document.querySelectorAll('.camera-title')) as HTMLDivElement[];
    const dashboardElements = collectDashboardRefs();
    const cameraSubscriptions = missionConfig.cameraSubscriptions ?? [];

    cameraSubscriptions.slice(0, titleElements.length).forEach((subscription, index) => {
      titleElements[index].textContent =
        subscription.label ?? subscription.droneName ?? subscription.topicName;

      const dashboard = dashboardElements[index];
      if (!dashboard) {
        return;
      }

      const droneName = subscription.droneName ?? subscription.label ?? subscription.topicName;
      dashboard.titleEl.textContent = `${droneName} Status`;

      if (subscription.droneName) {
        this.dashboardsByDroneName.set(subscription.droneName, dashboard);
      }
    });
  }

  updateStatus(agentName: string, status: DroneStatus) {
    const dashboard = this.dashboardsByDroneName.get(agentName);
    if (!dashboard) {
      return;
    }

    const summary = deriveSummary(status);
    dashboard.summaryEl.textContent = summary.label;
    setTone(dashboard.summaryEl, summary.tone);

    dashboard.armEl.textContent = formatArmStatus(status.armed);
    dashboard.readinessEl.textContent = formatReadinessStatus(status);
    dashboard.alertEl.textContent = status.issueText ?? 'No active errors';
    setTone(
      dashboard.alertEl,
      status.issueSeverity === 'none' ? 'unknown' : status.issueSeverity,
    );
  }
}
