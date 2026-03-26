class DroneAltitudePrompt {
  private readonly overlay: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly inputEl: HTMLInputElement;
  private readonly errorEl: HTMLDivElement;
  private readonly confirmButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private pendingResolve: ((value: number | null) => void) | null = null;

  constructor() {
    this.overlay = document.createElement('div');
    this.overlay.className = 'drone-altitude-prompt hidden';

    const panel = document.createElement('div');
    panel.className = 'drone-altitude-prompt-panel';

    this.titleEl = document.createElement('div');
    this.titleEl.className = 'drone-altitude-prompt-title';

    const descriptionEl = document.createElement('div');
    descriptionEl.className = 'drone-altitude-prompt-description';
    descriptionEl.textContent = 'Enter target height above ground in meters.';

    const fieldLabel = document.createElement('label');
    fieldLabel.className = 'drone-altitude-prompt-label';
    fieldLabel.textContent = 'Altitude (m)';

    this.inputEl = document.createElement('input');
    this.inputEl.className = 'drone-altitude-prompt-input';
    this.inputEl.type = 'number';
    this.inputEl.min = '0.1';
    this.inputEl.step = '0.1';
    this.inputEl.inputMode = 'decimal';

    this.errorEl = document.createElement('div');
    this.errorEl.className = 'drone-altitude-prompt-error hidden';

    const actions = document.createElement('div');
    actions.className = 'drone-altitude-prompt-actions';

    this.cancelButton = document.createElement('button');
    this.cancelButton.className = 'drone-altitude-prompt-button secondary';
    this.cancelButton.type = 'button';
    this.cancelButton.textContent = 'Cancel';

    this.confirmButton = document.createElement('button');
    this.confirmButton.className = 'drone-altitude-prompt-button primary';
    this.confirmButton.type = 'button';
    this.confirmButton.textContent = 'Send Target';

    actions.append(this.cancelButton, this.confirmButton);
    fieldLabel.append(this.inputEl);
    panel.append(this.titleEl, descriptionEl, fieldLabel, this.errorEl, actions);
    this.overlay.append(panel);
    document.body.append(this.overlay);

    this.cancelButton.addEventListener('click', () => {
      this.finish(null);
    });
    this.confirmButton.addEventListener('click', () => {
      this.submit();
    });
    this.overlay.addEventListener('click', (event) => {
      if (event.target === this.overlay) {
        this.finish(null);
      }
    });
    this.inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.submit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.finish(null);
      }
    });
  }

  request(agentName: string, defaultAltitudeMeters: number) {
    if (this.pendingResolve) {
      this.finish(null);
    }

    this.titleEl.textContent = `${agentName} target altitude`;
    this.inputEl.value = String(defaultAltitudeMeters);
    this.errorEl.textContent = '';
    this.errorEl.classList.add('hidden');
    this.overlay.classList.remove('hidden');

    return new Promise<number | null>((resolve) => {
      this.pendingResolve = resolve;
      window.setTimeout(() => {
        this.inputEl.focus();
        this.inputEl.select();
      }, 0);
    });
  }

  private submit() {
    const altitude = Number(this.inputEl.value);
    if (!Number.isFinite(altitude) || altitude <= 0) {
      this.errorEl.textContent = 'Altitude must be a positive number.';
      this.errorEl.classList.remove('hidden');
      this.inputEl.focus();
      this.inputEl.select();
      return;
    }

    this.finish(altitude);
  }

  private finish(value: number | null) {
    this.overlay.classList.add('hidden');
    this.errorEl.textContent = '';
    this.errorEl.classList.add('hidden');

    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    resolve?.(value);
  }
}

export default DroneAltitudePrompt;
