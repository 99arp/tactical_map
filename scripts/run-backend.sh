#!/usr/bin/env bash
set -eo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# ROS setup scripts read optional shell variables that may be unset.
set +u
source /opt/ros/humble/setup.bash

if [[ -f "/home/qnc/px4_ros2_ws/install/setup.bash" ]]; then
  source /home/qnc/px4_ros2_ws/install/setup.bash
fi

if [[ -x "${ROOT_DIR}/scripts/build-ros-workspace.sh" ]]; then
  "${ROOT_DIR}/scripts/build-ros-workspace.sh"
fi

if [[ -f "${ROOT_DIR}/ros2_ws/install/setup.bash" ]]; then
  source "${ROOT_DIR}/ros2_ws/install/setup.bash"
fi
set -u

node --import tsx "${ROOT_DIR}/server/control_adapter.ts" &
CONTROL_ADAPTER_PID=$!

cleanup() {
  if kill -0 "${CONTROL_ADAPTER_PID}" 2>/dev/null; then
    kill "${CONTROL_ADAPTER_PID}" 2>/dev/null || true
    wait "${CONTROL_ADAPTER_PID}" 2>/dev/null || true
  fi
}

trap cleanup EXIT INT TERM

node --import tsx "${ROOT_DIR}/server/index.ts"
