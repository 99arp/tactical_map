import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AgentCommandCapability } from '../shared/agent_control.ts';
import type { AgentDetailsCatalogEntry } from '../shared/agent_details.ts';
import { AGENT_TARGET_ACTION_NAME } from '../shared/control_contract.ts';

const defaultIsaacSimEnv = '/home/qnc/Desktop/pip_isaacsim/env_isaacsim';
const defaultPythonExecutable = `${defaultIsaacSimEnv}/bin/python3`;
const defaultConfigPath =
  `${defaultIsaacSimEnv}/lib/python3.11/site-packages/isaacsim/extsUser/auspex.platform_interface/auspex_platform_interface_python/config/config.jsonnet`;
const cameraEventNames = ['cameraImageOne', 'cameraImageTwo'] as const;
const missionConfigScriptPath = fileURLToPath(
  new URL('./generate_isaacsim_mission_config.py', import.meta.url),
);

type CameraEventName = (typeof cameraEventNames)[number];

export type CameraSubscription = {
  droneName?: string;
  label?: string;
  topicName: string;
  eventName?: CameraEventName;
};

export type AgentPoseSubscription = {
  agentName: string;
  topicName: string;
};

export type DroneStatusSubscription = {
  agentName: string;
  topicName: string;
};

export type RosTargetCommandSubscription = {
  agentName: string;
  transport: 'ros';
  topicName: string;
};

export type MavlinkTargetCommandSubscription = {
  agentName: string;
  transport: 'mavlink';
  vehicleId: number;
  receivePort: number;
  sendPort: number;
  telemetryReceivePort: number;
  telemetrySendPort: number;
  targetSystem: number;
  targetComponent: number;
  homeAlt: number;
};

export type TargetCommandSubscription =
  | RosTargetCommandSubscription
  | MavlinkTargetCommandSubscription;

export type IsaacSimGeoReference = {
  terrainConfig: {
    lat: number;
    lon: number;
    originAlt: number;
    originIsCenter: boolean;
    yawDeg: number;
    useUtm: boolean;
    aoiLengthM: number;
    aoiWidthM: number;
    primPath: string;
  };
  runtimeTerrainOffsetMeters: {
    x: number;
    y: number;
    z: number;
  };
  stageMetersPerUnit: number;
  runtimeNotes: string[];
};

export type IsaacSimMissionConfig = {
  sourceConfigPath?: string;
  treeFieldPath?: string;
  cameraSubscriptions?: CameraSubscription[];
  agentPoseSubscriptions?: AgentPoseSubscription[];
  droneStatusSubscriptions?: DroneStatusSubscription[];
  controlCapabilities?: AgentCommandCapability[];
  agentDetailsCatalog?: AgentDetailsCatalogEntry[];
  targetCommandSubscriptions?: TargetCommandSubscription[];
  geoReference: IsaacSimGeoReference;
};

function evaluateMissionConfig(
  pythonExecutable: string,
  configPath: string,
): IsaacSimMissionConfig {
  const stdout = execFileSync(
    pythonExecutable,
    [missionConfigScriptPath, configPath, AGENT_TARGET_ACTION_NAME],
    {
      encoding: 'utf8',
    },
  );

  return JSON.parse(stdout) as IsaacSimMissionConfig;
}

export function loadMissionConfigFromIsaacSim(): IsaacSimMissionConfig {
  const pythonExecutable = process.env.ISAACSIM_PYTHON ?? defaultPythonExecutable;
  const configPath = process.env.ISAACSIM_CONFIG_PATH ?? defaultConfigPath;
  const manifest = evaluateMissionConfig(pythonExecutable, configPath);

  manifest.cameraSubscriptions = (manifest.cameraSubscriptions ?? [])
    .slice(0, cameraEventNames.length)
    .map((subscription, index) => ({
      ...subscription,
      eventName: cameraEventNames[index],
    }));

  return manifest;
}
