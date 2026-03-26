import type { RosConnectionState, RosConnectionStatus } from '../../shared/telemetry';

export class ConnectionStatusIndicator {
  private readonly element: HTMLSpanElement;

  constructor(elementId = 'rosConnectionStatus') {
    const element = document.getElementById(elementId);
    if (!(element instanceof HTMLSpanElement)) {
      throw new Error(`Connection status element "${elementId}" not found`);
    }

    this.element = element;
  }

  update(status: RosConnectionStatus) {
    this.updateState(status.state, status.message);
  }

  updateState(state: RosConnectionState, message: string) {
    this.element.textContent = message;
    this.element.dataset.state = state;
  }
}
