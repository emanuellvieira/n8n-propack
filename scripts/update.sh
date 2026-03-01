#!/usr/bin/env bash
# ============================================================================
# n8n-propack — Update script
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

# Detect compose command
if docker compose version &>/dev/null 2>&1; then
  COMPOSE_CMD="docker compose"
elif command -v docker-compose &>/dev/null; then
  COMPOSE_CMD="docker-compose"
else
  fatal "Docker Compose is required."
fi

# Detect which compose file is in use
if [[ -f "docker/docker-compose.full.yml" ]] && $COMPOSE_CMD -f docker/docker-compose.full.yml ps --quiet 2>/dev/null | grep -q .; then
  COMPOSE_FILE="docker/docker-compose.full.yml"
else
  COMPOSE_FILE="docker/docker-compose.propack.yml"
fi

echo
echo -e "${BOLD}============================================================${NC}"
echo -e "${BOLD}         n8n-propack updater${NC}"
echo -e "${BOLD}============================================================${NC}"
echo
info "Install directory: $INSTALL_DIR"
info "Compose file:      $COMPOSE_FILE"
echo

# ---------------------------------------------------------------------------
# Backup
# ---------------------------------------------------------------------------
BACKUP_DIR="$INSTALL_DIR/backups/$(date +%Y%m%d-%H%M%S)"
info "Creating backup at $BACKUP_DIR..."
mkdir -p "$BACKUP_DIR"

cp docker/.env "$BACKUP_DIR/.env" 2>/dev/null || true
ok "Configuration backed up"

# Backup data volume (SQLite files)
CONTAINER_NAME="n8n-propack"
if docker ps -a --format '{{.Names}}' | grep -q "^${CONTAINER_NAME}$"; then
  docker cp "${CONTAINER_NAME}:/data" "$BACKUP_DIR/data" 2>/dev/null || warn "Could not backup data volume"
  ok "Data volume backed up"
fi

# ---------------------------------------------------------------------------
# Pull latest code
# ---------------------------------------------------------------------------
if [[ -d ".git" ]]; then
  info "Pulling latest changes..."
  git pull origin main
  ok "Repository updated"
else
  warn "Not a git repository — skipping code pull. Rebuild will use existing files."
fi

# ---------------------------------------------------------------------------
# Rebuild and restart
# ---------------------------------------------------------------------------
info "Rebuilding Docker image..."
$COMPOSE_CMD -f "$COMPOSE_FILE" --env-file docker/.env build --no-cache

info "Restarting services..."
$COMPOSE_CMD -f "$COMPOSE_FILE" --env-file docker/.env up -d

# ---------------------------------------------------------------------------
# Health check
# ---------------------------------------------------------------------------
PROPACK_PORT="$(grep PROPACK_PORT docker/.env 2>/dev/null | cut -d= -f2 || echo 3500)"
PROPACK_PORT="${PROPACK_PORT:-3500}"

info "Waiting for propack to start..."
sleep 5

if curl -sf "http://localhost:${PROPACK_PORT}/health" &>/dev/null; then
  ok "n8n-propack is running and healthy!"
else
  warn "Health check not passing yet. Check logs:"
  echo "  ${COMPOSE_CMD} -f ${COMPOSE_FILE} logs -f propack"
fi

# ---------------------------------------------------------------------------
# Done
# ---------------------------------------------------------------------------
echo
echo -e "${GREEN}${BOLD}Update complete!${NC}"
echo
echo -e "  ${BOLD}Backup location:${NC} $BACKUP_DIR"
echo -e "  ${BOLD}View logs:${NC}       cd ${INSTALL_DIR} && ${COMPOSE_CMD} -f ${COMPOSE_FILE} logs -f propack"
echo
