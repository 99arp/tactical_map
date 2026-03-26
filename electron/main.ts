import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, dialog } from 'electron';
import {
  TACTICAL_MAP_HEALTH_APP,
  TACTICAL_MAP_HEALTH_MESSAGE,
} from '../shared/runtime_identity.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const backendPort = Number(process.env.PORT ?? 3001);
const rendererUrl = process.env.ELECTRON_RENDERER_URL ?? `http://127.0.0.1:${backendPort}`;
const backendHealthUrl = `http://127.0.0.1:${backendPort}/api/health`;
const isDevRenderer = Boolean(process.env.ELECTRON_RENDERER_URL);

let backendProcess: ChildProcess | null = null;
let mainWindow: BrowserWindow | null = null;
let isQuitting = false;

async function waitForHttp(url: string, label: string, timeoutMs = 60_000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (response.ok) {
        return;
      }
    } catch {
      // Keep polling until the timeout expires.
    }

    await delay(250);
  }

  throw new Error(`Timed out waiting for ${label} at ${url}`);
}

type BackendHealthPayload = {
  ok?: boolean;
  app?: string;
  message?: string;
};

async function isTacticalMapBackendHealthy(url: string) {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) {
      return false;
    }

    const payload = (await response.json()) as BackendHealthPayload;
    return (
      payload.ok === true &&
      payload.app === TACTICAL_MAP_HEALTH_APP &&
      payload.message === TACTICAL_MAP_HEALTH_MESSAGE
    );
  } catch {
    return false;
  }
}

async function isTcpPortOpen(port: number, host = '127.0.0.1', timeoutMs = 500) {
  return await new Promise<boolean>((resolvePromise) => {
    const socket = new net.Socket();

    const finish = (result: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolvePromise(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function stopBackend() {
  if (!backendProcess || backendProcess.killed) {
    return;
  }

  backendProcess.kill('SIGTERM');
}

function startBackend() {
  const backendEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(backendPort),
  };

  if (!isDevRenderer && !backendEnv.BACKEND_STATIC_DIR) {
    backendEnv.BACKEND_STATIC_DIR = 'dist';
  }

  backendProcess = spawn('bash', ['scripts/run-backend.sh'], {
    cwd: repoRoot,
    env: backendEnv,
    stdio: 'inherit',
  });

  backendProcess.on('exit', (code, signal) => {
    backendProcess = null;

    if (isQuitting) {
      return;
    }

    dialog.showErrorBox(
      'Telemetry Backend Stopped',
      `The ROS backend exited unexpectedly (code: ${code ?? 'null'}, signal: ${signal ?? 'null'}).`,
    );
    app.quit();
  });
}

async function ensureBackend() {
  if (await isTcpPortOpen(backendPort)) {
    if (await isTacticalMapBackendHealthy(backendHealthUrl)) {
      console.log(`[electron] reusing existing backend on port ${backendPort}`);
      return;
    }

    throw new Error(
      `Port ${backendPort} is already in use, but the process on that port did not identify itself as tactical-map. Stop the conflicting process or free the port.`,
    );
  }

  startBackend();
  await waitForHttp(backendHealthUrl, 'backend');
}

async function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1680,
    height: 1020,
    minWidth: 1200,
    minHeight: 760,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: '#101418',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(rendererUrl);
}

app.on('before-quit', () => {
  isQuitting = true;
  stopBackend();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow == null) {
    void createMainWindow();
  }
});

app.whenReady().then(async () => {
  try {
    await ensureBackend();

    if (isDevRenderer) {
      await waitForHttp(rendererUrl, 'renderer');
    }

    await createMainWindow();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    dialog.showErrorBox('Failed To Launch Tactical Map', message);
    app.quit();
  }
});
