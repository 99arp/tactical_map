#!/usr/bin/env python3

import json
import os
import re
import sys
from pathlib import Path

import _jsonnet
import yaml


def terrain_origin_is_center(terrain_config):
    value = terrain_config.get("origin_is_center")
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


def topic_subscriptions(entries, suffix, key_name="stage_prefix"):
    output = []
    for entry in sorted(entries, key=lambda item: natural_sort_key(item.get(key_name, ""))):
        identifier = entry.get(key_name) or entry.get("name")
        if not identifier:
            continue
        output.append(
            {
                "agentName": identifier,
                "topicName": f"/{identifier}{suffix}",
            }
        )
    return output


def ros_target_subscriptions(entries, suffix, key_name="stage_prefix"):
    output = []
    for entry in sorted(entries, key=lambda item: natural_sort_key(item.get(key_name, ""))):
        identifier = entry.get(key_name)
        if not identifier:
            continue
        output.append(
            {
                "agentName": identifier,
                "transport": "ros",
                "topicName": f"/{identifier}{suffix}",
            }
        )
    return output


def mavlink_target_subscriptions(drones, terrain_config):
    output = []
    for drone in sorted(drones, key=lambda item: natural_sort_key(item.get("name", ""))):
        agent_name = drone.get("ros_topic_identifier") or drone.get("name")
        px4 = drone.get("px4_mavlink_backend") or {}
        vehicle_id = px4.get("vehicle_id")
        if not agent_name or vehicle_id is None:
            continue
        vehicle_id = int(vehicle_id)
        output.append(
            {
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
            }
        )
    return output


def control_capabilities(drones, people, carters):
    output = []

    for drone in sorted(drones, key=lambda item: natural_sort_key(item.get("name", ""))):
        identifier = drone.get("ros_topic_identifier") or drone.get("name")
        if not identifier:
            continue
        output.append(
            {
                "agentName": identifier,
                "draggable": True,
                "targetFrame": "wgs84",
                "requiresAltitudePrompt": True,
            }
        )

    for entry in sorted(people + carters, key=lambda item: natural_sort_key(item.get("stage_prefix", ""))):
        identifier = entry.get("stage_prefix")
        if not identifier:
            continue
        output.append(
            {
                "agentName": identifier,
                "draggable": True,
                "targetFrame": "isaacsim_local",
                "requiresAltitudePrompt": False,
            }
        )

    return output


def build_camera_subscriptions(drones):
    camera_subscriptions = []

    for drone in sorted(drones, key=lambda item: natural_sort_key(item.get("name", ""))):
        drone_name = drone.get("name")
        default_publish_mode = drone.get("sensors", {}).get("publish_mode")
        candidates = []

        for camera_group in drone.get("sensors", {}).get("cameras", []):
            if not isinstance(camera_group, dict):
                continue
            for sensor_name, sensor in camera_group.items():
                if not isinstance(sensor, dict) or not supports_ros(sensor, default_publish_mode):
                    continue

                topic_name = (
                    sensor.get("ros2_topic_rgb")
                    if sensor.get("type") == "stereo_depth"
                    else sensor.get("ros2_topic")
                )
                if not topic_name:
                    continue

                candidates.append(
                    {
                        "droneName": drone_name,
                        "sensorName": sensor_name,
                        "label": sensor.get("name") or sensor_name,
                        "topicName": topic_name,
                    }
                )

        if not candidates:
            continue

        candidates.sort(key=lambda item: (camera_priority(item), natural_sort_key(item["sensorName"])))
        selected = candidates[0]
        camera_subscriptions.append(
            {
                "droneName": selected["droneName"],
                "label": selected["label"],
                "topicName": selected["topicName"],
            }
        )

    return camera_subscriptions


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

        camera_topic = selected_camera_topic_by_drone.get(agent_name) or selected_camera_topic_by_drone.get(
            drone.get("name")
        )
        if camera_topic:
            ros_topics.append({"label": "Camera", "topic": camera_topic})

        output.append(
            {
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
            }
        )

    for entry in sorted(carters, key=lambda item: natural_sort_key(item.get("stage_prefix", ""))):
        agent_name = entry.get("stage_prefix")
        if not agent_name:
            continue

        output.append(
            {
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
            }
        )

    for entry in sorted(people, key=lambda item: natural_sort_key(item.get("stage_prefix", ""))):
        agent_name = entry.get("stage_prefix")
        if not agent_name:
            continue

        output.append(
            {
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
            }
        )

    return output


def evaluate_mission_config(config_path, action_name):
    config = yaml.safe_load(_jsonnet.evaluate_file(str(config_path))) or {}
    objects = config.get("objects", {})
    terrain_config = objects.get("terrain_config", {})
    camera_subscriptions = build_camera_subscriptions(objects.get("drones", []))

    # Must match tree_field_dump_path() on the Isaac side: env override wins,
    # otherwise the runtime dump sits next to the evaluated config.
    tree_field_path = os.environ.get("TACTICAL_MAP_TREE_FIELD_PATH") or str(
        Path(config_path).resolve().parent / "runtime_tree_field.json"
    )

    return {
        "sourceConfigPath": str(config_path),
        "treeFieldPath": tree_field_path,
        "cameraSubscriptions": camera_subscriptions,
        "agentPoseSubscriptions": topic_subscriptions(
            objects.get("drones", []), "/pose", key_name="ros_topic_identifier"
        )
        + topic_subscriptions(objects.get("people", []), "/pose")
        + topic_subscriptions(objects.get("carters", []), "/pose"),
        "droneStatusSubscriptions": topic_subscriptions(
            objects.get("drones", []), "/status", key_name="ros_topic_identifier"
        ),
        "controlCapabilities": control_capabilities(
            objects.get("drones", []),
            objects.get("people", []),
            objects.get("carters", []),
        ),
        "agentDetailsCatalog": build_agent_details_catalog(
            objects.get("drones", []),
            objects.get("people", []),
            objects.get("carters", []),
            camera_subscriptions,
            action_name,
        ),
        "targetCommandSubscriptions": mavlink_target_subscriptions(objects.get("drones", []), terrain_config)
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


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: generate_isaacsim_mission_config.py <config-path> <action-name>")

    config_path = Path(sys.argv[1]).expanduser().resolve()
    action_name = sys.argv[2]
    manifest = evaluate_mission_config(config_path, action_name)
    print(json.dumps(manifest))


if __name__ == "__main__":
    main()
