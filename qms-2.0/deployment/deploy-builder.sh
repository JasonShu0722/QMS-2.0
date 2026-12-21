#!/usr/bin/env bash
# Sourced by deployment and the standalone cleanup under the same host lock.
builder_name=qms2-deploy

local_engine() {
  [[ -z ${DOCKER_HOST:-} && $(docker context show) == default &&
     $(docker context inspect default --format '{{.Endpoints.docker.Host}}') == unix:///var/run/docker.sock ]]
}

dedicated_builder() {
  local details
  local_engine || return 1
  details=$(docker buildx inspect "$builder_name" 2>/dev/null) || return 1
  awk -v name="$builder_name" '
    /^Name:/ { ++names; if (NF != 2 || $2 != (names == 1 ? name : name "0")) bad = 1 }
    /^Driver:/ { ++drivers; if ($2 != "docker-container") bad = 1 }
    /^Endpoint:/ { ++endpoints; if ($2 != "default" && $2 != "unix:///var/run/docker.sock") bad = 1 }
    /^Status:/ { ++states; if ($2 != "running") bad = 1 }
    END { exit !(names == 2 && drivers == 1 && endpoints == 1 && states == 1 && !bad) }
  ' <<< "$details" || return 1
  docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "buildx_buildkit_${builder_name}0" |
    grep -Fx "QMS_DEPLOY_BUILDER=$builder_name" >/dev/null
}

prepare_builder() {
  local_engine || return 1
  if ! docker buildx inspect "$builder_name" >/dev/null 2>&1; then
    docker buildx create --name "$builder_name" --driver docker-container \
      --driver-opt "env.QMS_DEPLOY_BUILDER=$builder_name" --driver-opt default-load=true default || return 1
  fi
  docker buildx inspect --bootstrap "$builder_name" >/dev/null || return 1
  dedicated_builder
}
