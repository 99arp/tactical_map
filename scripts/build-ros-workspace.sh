#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROS_WS_DIR="${ROOT_DIR}/ros2_ws"
STAMP_FILE="${ROS_WS_DIR}/install/.tactical_map_interfaces.stamp"

if [[ ! -d "${ROS_WS_DIR}/src/tactical_map_interfaces" ]]; then
  exit 0
fi

needs_build=0
if [[ ! -f "${ROS_WS_DIR}/install/setup.bash" || ! -f "${STAMP_FILE}" ]]; then
  needs_build=1
elif find "${ROS_WS_DIR}/src/tactical_map_interfaces" -type f -newer "${STAMP_FILE}" | grep -q .; then
  needs_build=1
fi

if [[ "${needs_build}" -eq 0 ]]; then
  exit 0
fi

set +u
source /opt/ros/humble/setup.bash
set -u

colcon build \
  --base-paths "${ROS_WS_DIR}/src" \
  --build-base "${ROS_WS_DIR}/build" \
  --install-base "${ROS_WS_DIR}/install" \
  --packages-select tactical_map_interfaces

touch "${STAMP_FILE}"
