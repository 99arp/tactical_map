import { execFileSync } from 'node:child_process';
import type { AgentCommandCapability } from '../shared/agent_control.ts';
import type { AgentDetailsCatalogEntry } from '../shared/agent_details.ts';
import { AGENT_TARGET_ACTION_NAME } from '../shared/control_contract.ts';

const defaultIsaacSimEnv = '/home/qnc/Desktop/pip_isaacsim/env_isaacsim';
const defaultPythonExecutable = `${defaultIsaacSimEnv}/bin/python3`;
const defaultConfigPath =
  `${defaultIsaacSimEnv}/lib/python3.11/site-packages/isaacsim/extsUser/auspex.platform_interface/auspex_platform_interface_python/config/config.jsonnet`;
const cameraEventNames = ['cameraImageOne', 'cameraImageTwo'] as const;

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
  const pythonScript = String.raw`
import json
import re
import sys
from pathlib import Path

import _jsonnet
import yaml

config_path = Path(sys.argv[1]).expanduser().resolve()
config = yaml.safe_load(_jsonnet.evaluate_file(str(config_path))) or {}
objects = config.get("objects", {})
terrain_config = objects.get("terrain_config", {})

def terrain_origin_is_center(tc):
    value = tc.get("origin_is_center")
    if value is None:
        return True
    return bool(value)

def natural_sort_key(text):
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", text or "")]

def supports_ros(sensor, default_publish_mode):
    publish_mode = sensor.get("publisher") or default_publish_mode
    if publish_mode is None:
        publish_mode = "both" if sensor.get("zmq_publisher") else "ros"
    return str(publish_mode).lower() in {"ros", "both"}

def camera_priority(camera):
    sensor_name = camera["sensorName"].lower()
    topic_name = camera["topicName"].lower()
    if "/front_camera/" in topic_name or "frontcamera" in sensor_name:
        return 0
    if "/stereo_depth/rgb" in topic_name or "stereodepth" in sensor_name:
        return 1
    if "/follow_camera/" in topic_name or "followcamera" in sensor_name:
        return 2
    if "/back_camera/" in topic_name or "backcamera" in sensor_name:
        return 3
    return 4

camera_subscriptions = []
for drone in sorted(objects.get("drones", []), key=lambda item: natural_sort_key(item.get("name", ""))):
    drone_name = drone.get("name")
    default_publish_mode = drone.get("sensors", {}).get("publish_mode")
    candidates = []

    for camera_group in drone.get("sensors", {}).get("cameras", []):
        if not isinstance(camera_group, dict):
            continue
        for sensor_name, sensor in camera_group.items():
            if not isinstance(sensor, dict) or not supports_ros(sensor, default_publish_mode):
                continue

            topic_name = sensor.get("ros2_topic_rgb") if sensor.get("type") == "stereo_depth" else sensor.get("ros2_topic")
            if not topic_name:
                continue

            candidates.append({
                "droneName": drone_name,
                "sensorName": sensor_name,
                "label": sensor.get("name") or sensor_name,
                "topicName": topic_name,
            })

    if not candidates:
        continue

    candidates.sort(key=lambda item: (camera_priority(item), natural_sort_key(item["sensorName"])))
    selected = candidates[0]
    camera_subscriptions.append({
        "droneName": selected["droneName"],
        "label": selected["label"],
        "topicName": selected["topicName"],
    })

def topic_subscriptions(entries, suffix, key_name="stage_prefix"):
    output = []
    for entry in sorted(entries, key=lambda item: natural_sort_key(item.get(key_name, ""))):
        identifier = entry.get(key_name) or entry.get("name")
        if not identifier:
            continue
        output.append({
            "agentName": identifier,
            "topicName": f"/{identifier}{suffix}",
        })
    return output

def ros_target_subscriptions(entries, suffix, key_name="stage_prefix"):
    output = []
    for entry in sorted(entries, key=lambda item: natural_sort_key(item.get(key_name, ""))):
        identifier = entry.get(key_name)
        if not identifier:
            continue
        output.append({
            "agentName": identifier,
            "transport": "ros",
            "topicName": f"/{identifier}{suffix}",
        })
    return output

def mavlink_target_subscriptions(drones):
    output = []
    for drone in sorted(drones, key=lambda item: natural_sort_key(item.get("name", ""))):
        agent_name = drone.get("ros_topic_identifier") or drone.get("name")
        px4 = drone.get("px4_mavlink_backend") or {}
        vehicle_id = px4.get("vehicle_id")
        if not agent_name or vehicle_id is None:
            continue
        vehicle_id = int(vehicle_id)
        output.append({
            "agentName": agent_name,
            "transport": "mavlink",
            "vehicleId": vehicle_id,
            "receivePort": 14540 + vehicle_id,
            "sendPort": 14580 + vehicle_id,
            "telemetryReceivePort": 14550,
            "telemetrySendPort": 18570 + vehicle_id,
            "targetSystem": vehicle_id + 1,
            "targetComponent": 1,
            "homeAlt": float(drone.get("alt", terrain_config.get("origin_alt", 0.0))),
        })
    return output

def control_capabilities(drones, people, carters):
    output = []
    for drone in sorted(drones, key=lambda item: natural_sort_key(item.get("name", ""))):
        identifier = drone.get("ros_topic_identifier") or drone.get("name")
        if not identifier:
            continue
        output.append({
            "agentName": identifier,
            "draggable": True,
            "targetFrame": "wgs84",
            "requiresAltitudePrompt": True,
        })

    for entry in sorted(people + carters, key=lambda item: natural_sort_key(item.get("stage_prefix", ""))):
        identifier = entry.get("stage_prefix")
        if not identifier:
            continue
        output.append({
            "agentName": identifier,
            "draggable": True,
            "targetFrame": "isaacsim_local",
            "requiresAltitudePrompt": False,
        })

    return output

def build_agent_details_catalog(drones, people, carters, camera_subscriptions, action_name):
    selected_camera_topic_by_drone = {
        item.get("droneName"): item.get("topicName")
        for item in camera_subscriptions
        if item.get("droneName") and item.get("topicName")
    }

    output = []

    for drone in sorted(drones, key=lambda item: natural_sort_key(item.get("name", ""))):
        agent_name = drone.get("ros_topic_identifier") or drone.get("name")
        px4 = drone.get("px4_mavlink_backend") or {}
        vehicle_id = px4.get("vehicle_id")
        if not agent_name:
            continue

        ros_topics = [
            {"label": "Pose", "topic": f"/{agent_name}/pose"},
            {"label": "Status", "topic": f"/{agent_name}/status"},
        ]

        camera_topic = selected_camera_topic_by_drone.get(agent_name) or selected_camera_topic_by_drone.get(drone.get("name"))
        if camera_topic:
            ros_topics.append({"label": "Camera", "topic": camera_topic})

        output.append({
            "agentName": agent_name,
            "agentType": "drone",
            "rosTopics": ros_topics,
            "control": {
                "interfaceType": "ros_action",
                "interfaceName": action_name,
                "backendType": "mavlink",
                "backendTarget": f"PX4 vehicle {int(vehicle_id)}" if vehicle_id is not None else "PX4 vehicle",
                "targetFrame": "wgs84",
            },
            "vehicleId": int(vehicle_id) if vehicle_id is not None else None,
        })

    for entry in sorted(carters, key=lambda item: natural_sort_key(item.get("stage_prefix", ""))):
        agent_name = entry.get("stage_prefix")
        if not agent_name:
            continue

        output.append({
            "agentName": agent_name,
            "agentType": "robot",
            "rosTopics": [
                {"label": "Pose", "topic": f"/{agent_name}/pose"},
                {"label": "Target", "topic": f"/{agent_name}/set_target"},
            ],
            "control": {
                "interfaceType": "ros_action",
                "interfaceName": action_name,
                "backendType": "ros_topic",
                "backendTarget": f"/{agent_name}/set_target",
                "targetFrame": "isaacsim_local",
            },
            "vehicleId": None,
        })

    for entry in sorted(people, key=lambda item: natural_sort_key(item.get("stage_prefix", ""))):
        agent_name = entry.get("stage_prefix")
        if not agent_name:
            continue

        output.append({
            "agentName": agent_name,
            "agentType": "human",
            "rosTopics": [
                {"label": "Pose", "topic": f"/{agent_name}/pose"},
                {"label": "Target", "topic": f"/{agent_name}/set_target"},
            ],
            "control": {
                "interfaceType": "ros_action",
                "interfaceName": action_name,
                "backendType": "ros_topic",
                "backendTarget": f"/{agent_name}/set_target",
                "targetFrame": "isaacsim_local",
            },
            "vehicleId": None,
        })

    return output

manifest = {
    "sourceConfigPath": str(config_path),
    "cameraSubscriptions": camera_subscriptions,
    "agentPoseSubscriptions":
        topic_subscriptions(objects.get("drones", []), "/pose", key_name="ros_topic_identifier")
        +
        topic_subscriptions(objects.get("people", []), "/pose")
        + topic_subscriptions(objects.get("carters", []), "/pose"),
    "droneStatusSubscriptions":
        topic_subscriptions(objects.get("drones", []), "/status", key_name="ros_topic_identifier"),
    "controlCapabilities":
        control_capabilities(
            objects.get("drones", []),
            objects.get("people", []),
            objects.get("carters", []),
        ),
    "agentDetailsCatalog":
        build_agent_details_catalog(
            objects.get("drones", []),
            objects.get("people", []),
            objects.get("carters", []),
            camera_subscriptions,
            ${JSON.stringify(AGENT_TARGET_ACTION_NAME)},
        ),
    "targetCommandSubscriptions":
        mavlink_target_subscriptions(objects.get("drones", []))
        + ros_target_subscriptions(objects.get("people", []), "/set_target")
        + ros_target_subscriptions(objects.get("carters", []), "/set_target"),
    "geoReference": {
        "terrainConfig": {
            "lat": float(terrain_config["lat"]),
            "lon": float(terrain_config["lon"]),
            "originAlt": float(terrain_config.get("origin_alt", 0.0)),
            "originIsCenter": terrain_origin_is_center(terrain_config),
            "yawDeg": float(terrain_config.get("yaw_deg", 0.0)),
            "useUtm": bool(terrain_config.get("use_utm", True)),
            "aoiLengthM": float(terrain_config["aoi_length_m"]),
            "aoiWidthM": float(terrain_config["aoi_width_m"]),
            "primPath": str(terrain_config.get("prim_path", "/World/Terrain")),
        },
        "runtimeTerrainOffsetMeters": {
            "x": float(terrain_config["aoi_length_m"]) / 2.0,
            "y": float(terrain_config["aoi_width_m"]) / 2.0,
            "z": 0.0,
        },
        "stageMetersPerUnit": 1.0,
        "runtimeNotes": [
            "Matches the runtime TerrainGeoConverter path used by SpawnContext, not the standalone Jsonnet gps_to_local helper.",
            "Current Isaac Sim convention: terrain_config.lat/lon are the AOI center, while terrain-local (0,0) is the south-west terrain corner.",
            "spawner.py currently passes half-AOI terrain_xy_offset_m into TerrainGeoConverter so the AOI-center GPS anchor maps to half-AOI in local meters.",
            "Published PoseStamped positions are treated as terrain-local stage coordinates in metres for this mission.",
        ],
    },
}

print(json.dumps(manifest))
`;

  const stdout = execFileSync(pythonExecutable, ['-c', pythonScript, configPath], {
    encoding: 'utf8',
  });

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
