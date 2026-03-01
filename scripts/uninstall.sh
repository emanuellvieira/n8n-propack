#!/usr/bin/env bash
# ============================================================================
# n8n-propack — Uninstall script
# ============================================================================
set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
BOLD='\033[1m'
NC='\033[0m'

info()  { echo -e "${BLUE}[INFO]${NC}  $*"; }
ok()    { echo -e "${GREEN}[OK]${NC}    $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*" >&2; }
fatal() { error "$*"; exit 1; }

# ---------------------------------------------------------------------------
# Determine install directory
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="$(dirname "$SCRIPT_DIR")"

if [[ ! -f "$INSTALL_DIR/docker/Dockerfile" ]]; then
  fatal "Cannot find n8n-propack installation at $INSTALL_DIR"
fi

cd "$INSTALL_DIR"

echo
echo -e "${BOLD}============================================================${NC}"
echo -e "${BOLD}         n8n-propack uninstaller${NC}"
echo -e "${BOLD}============================================================${NC}"
echo
echo -e "  ${YELLOW}This will remove n8n-propack from your system.${NC}"
echo -e "  Install directory: ${INSTALL_DIR}"
echo

# ---------------------------------------------------------------------------
# Confirm
# ---------------------------------------------------------------------------
echo -en "${BOLD}Are you sure you want to uninstall? (y/N):${NC} "
read -r CONFIRM
if [[ "${CONFIRM,,}" != "y" ]]; then
  info "Aborted."
  exit 0
fi

# Detect compose command
if docker compose version &>/dev/null 2>&1; then
  COMPOSE_CMD="docker compose"
elif command -v docker-compose &>/dev/null; then
  COMPOSE_CMD="docker-compose"
else
  COMPOSE_CMD=""
fi

# ---------------------------------------------------------------------------
# Stop and remove containers
# ---------------------------------------------------------------------------
info "Stopping containers..."

if [[ -n "$COMPOSE_CMD" ]]; then
  for file in docker/docker-compose.full.yml docker/docker-compose.propack.yml; do
    if [[ -f "$file" ]]; then
      $COMPOSE_CMD -f "$file" --env-file docker/.env down 2>/dev/null || true
    fi
  done
else
  # Fallback: stop the container directly
  docker stop n8n-propack 2>/dev/null || true
  docker rm n8n-propack 2>/dev/null || true
fi
ok "Containers stopped and removed"

# ---------------------------------------------------------------------------
# Remove Docker image
# ---------------------------------------------------------------------------
if docker images n8n-propack -q 2>/dev/null | grep -q .; then
  info "Removing Docker image..."
  docker rmi n8n-propack 2>/dev/null || true
  ok "Docker image removed"
fi

# ---------------------------------------------------------------------------
# Data volume
# ---------------------------------------------------------------------------
echo
echo -en "${BOLD}Remove data volume (SQLite databases, queue data)? (y/N):${NC} "
read -r REMOVE_DATA
if [[ "${REMOVE_DATA,,}" == "y" ]]; then
  docker volume rm propack-data 2>/dev/null || true
  docker volume rm docker_propack-data 2>/dev/null || true
  ok "Data volume removed"
else
  info "Data volume preserved. Remove manually with: docker volume rm propack-data"
fi

# ---------------------------------------------------------------------------
# Remove installation directory
# ---------------------------------------------------------------------------
echo
echo -en "${BOLD}Remove installation directory (${INSTALL_DIR})? (y/N):${NC} "
read -r REMOVE_DIR
if [[ "${REMOVE_DIR,,}" == "y" ]]; then
  # Safety: don't remove if we're inside the directory
  cd /tmp
  sudo rm -rf "$INSTALL_DIR"
  ok "Installation directory removed"
else
  info "Installation directory preserved at ${INSTALL_DIR}"
fi

# ---------------------------------------------------------------------------
# Done
# ---------------------------------------------------------------------------
echo
echo -e "${GREEN}${BOLD}n8n-propack has been uninstalled.${NC}"
echo
echo "  Note: If you used the full-stack setup (docker-compose.full.yml),"
echo "  the PostgreSQL and n8n containers/volumes were also stopped."
echo "  To remove those volumes: docker volume ls | grep n8n"
echo
