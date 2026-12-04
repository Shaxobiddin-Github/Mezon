#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="$(cd "$(dirname "$0")/.." && pwd)/osrm-data"
PBF_FILE="uzbekistan-latest.osm.pbf"
OSRM_FILE="uzbekistan-latest.osrm"
OSRM_IMAGE="ghcr.io/project-osrm/osrm-backend:v5.27.1"

mkdir -p "$DATA_DIR"
cd "$DATA_DIR"

if [ ! -f "$PBF_FILE" ]; then
  echo "Downloading Uzbekistan OpenStreetMap extract..."
  curl -L -o "$PBF_FILE" "https://download.geofabrik.de/asia/uzbekistan-latest.osm.pbf"
else
  echo "$PBF_FILE already exists, skipping download."
fi

echo "Extracting road network with car profile..."
docker run --rm -t -v "$DATA_DIR:/data" "$OSRM_IMAGE" osrm-extract -p /opt/car.lua "/data/$PBF_FILE"

echo "Partitioning OSRM graph..."
docker run --rm -t -v "$DATA_DIR:/data" "$OSRM_IMAGE" osrm-partition "/data/$OSRM_FILE"

echo "Customizing OSRM graph..."
docker run --rm -t -v "$DATA_DIR:/data" "$OSRM_IMAGE" osrm-customize "/data/$OSRM_FILE"

echo "Done! Start OSRM with: docker compose --profile osrm up -d osrm"
