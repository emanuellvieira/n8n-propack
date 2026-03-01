#!/usr/bin/env bash
# ============================================================================
# n8n-propack — Interactive VPS installer
# ============================================================================
#
# One-liner:
#   curl -fsSL https://raw.githubusercontent.com/emanuellvieira/n8n-propack/main/scripts/install.sh | bash
#
# Or clone and run:
#   git clone https://github.com/emanuellvieira/n8n-propack.git
#   cd n8n-propack && bash scripts/install.sh
# ============================================================================
set -euo pipefail

# ---------------------------------------------------------------------------
# Colors and helpers
# ---------------------------------------------------------------------------
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
BOLD='\033[1m'
NC='\033[0m' # No Color

info()  { echo -e "${BLUE}[INFO]${NC}  $*"; }
ok()    { echo -e "${GREEN}[OK]${NC}    $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*" >&2; }
fatal() { error "$*"; exit 1; }

prompt() {
  local varname="$1" message="$2" default="${3:-}"
  if [[ -n "$default" ]]; then
    echo -en "${BOLD}${message}${NC} [${default}]: "
  else
    echo -en "${BOLD}${message}${NC}: "
  fi
  read -r value
  value="${value:-$default}"
  eval "$varname=\"\$value\""
}

prompt_secret() {
  local varname="$1" message="$2"
  echo -en "${BOLD}${message}${NC}: "
  read -rs value
  echo
  eval "$varname=\"\$value\""
}

generate_key() {
  openssl rand -hex 16 2>/dev/null || head -c 32 /dev/urandom | xxd -p -c 32 2>/dev/null || cat /proc/sys/kernel/random/uuid 2>/dev/null | tr -d '-'
}

# ---------------------------------------------------------------------------
# Banner
# ---------------------------------------------------------------------------
echo
echo -e "${BOLD}============================================================${NC}"
echo -e "${BOLD}         n8n-propack installer${NC}"
echo -e "${BOLD}   GitHub sync & job queue for n8n Community Edition${NC}"
echo -e "${BOLD}============================================================${NC}"
echo

# ---------------------------------------------------------------------------
# OS detection
# ---------------------------------------------------------------------------
OS="$(uname -s)"
if [[ "$OS" != "Linux" && "$OS" != "Darwin" ]]; then
  fatal "Unsupported OS: $OS. This installer supports Linux and macOS."
fi

if [[ "$OS" == "Linux" ]]; then
  if command -v lsb_release &>/dev/null; then
    DISTRO="$(lsb_release -is 2>/dev/null || echo "Unknown")"
    if [[ "$DISTRO" != "Ubuntu" && "$DISTRO" != "Debian" ]]; then
      warn "This installer is tested on Ubuntu/Debian. Your distro ($DISTRO) may work but is not officially supported."
    fi
  fi
fi

# ---------------------------------------------------------------------------
# Check prerequisites
# ---------------------------------------------------------------------------
info "Checking prerequisites..."

MISSING=()
for cmd in docker curl; do
  if ! command -v "$cmd" &>/dev/null; then
    MISSING+=("$cmd")
  fi
done

# Check for docker compose (v2 plugin or standalone)
if docker compose version &>/dev/null 2>&1; then
  COMPOSE_CMD="docker compose"
elif command -v docker-compose &>/dev/null; then
  COMPOSE_CMD="docker-compose"
else
  MISSING+=("docker-compose")
fi

if [[ ${#MISSING[@]} -gt 0 ]]; then
  fatal "Missing required tools: ${MISSING[*]}
  Install Docker:         https://docs.docker.com/engine/install/
  Install Docker Compose: https://docs.docker.com/compose/install/"
fi

# Verify Docker is running
if ! docker info &>/dev/null 2>&1; then
  fatal "Docker is installed but not running. Start it with: sudo systemctl start docker"
fi

ok "All prerequisites met (Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo 'unknown'))"

# ---------------------------------------------------------------------------
# Detect existing n8n
# ---------------------------------------------------------------------------
N8N_DETECTED=""
N8N_CONTAINER=""
N8N_NETWORK=""

if docker ps --format '{{.Names}}' 2>/dev/null | grep -qi 'n8n'; then
  N8N_CONTAINER="$(docker ps --format '{{.Names}}' | grep -i 'n8n' | head -1)"
  N8N_NETWORK="$(docker inspect "$N8N_CONTAINER" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' 2>/dev/null | awk '{print $1}')"
  N8N_DETECTED="true"
  ok "Detected running n8n container: ${N8N_CONTAINER} (network: ${N8N_NETWORK})"
fi

# ---------------------------------------------------------------------------
# Installation directory
# ---------------------------------------------------------------------------
INSTALL_DIR="/opt/n8n-propack"
prompt INSTALL_DIR "Installation directory" "$INSTALL_DIR"

if [[ -d "$INSTALL_DIR" && -f "$INSTALL_DIR/docker/.env" ]]; then
  warn "Existing installation found at $INSTALL_DIR"
  prompt OVERWRITE "Overwrite? (y/N)" "N"
  if [[ "${OVERWRITE,,}" != "y" ]]; then
    fatal "Aborted. Use scripts/update.sh to update an existing installation."
  fi
fi

# ---------------------------------------------------------------------------
# Collect configuration
# ---------------------------------------------------------------------------
echo
info "Let's configure n8n-propack."
echo

# n8n URL
if [[ -n "$N8N_DETECTED" ]]; then
  DEFAULT_N8N_URL="http://${N8N_CONTAINER}:5678/api/v1"
else
  DEFAULT_N8N_URL="http://localhost:5678/api/v1"
fi
prompt N8N_API_URL "n8n API URL" "$DEFAULT_N8N_URL"

# n8n API key
echo
echo -e "  ${YELLOW}To generate an n8n API key:${NC}"
echo "    1. Open your n8n instance"
echo "    2. Go to Settings > API"
echo "    3. Click 'Create API Key'"
echo "    4. Copy the key"
echo
prompt_secret N8N_API_KEY "n8n API key"
[[ -z "$N8N_API_KEY" ]] && fatal "n8n API key is required."

# GitHub token
echo
echo -e "  ${YELLOW}To create a GitHub personal access token:${NC}"
echo "    1. Go to https://github.com/settings/tokens/new?scopes=repo"
echo "    2. Give it a name like 'n8n-propack'"
echo "    3. Select the 'repo' scope"
echo "    4. Click 'Generate token' and copy it"
echo
prompt_secret GITHUB_TOKEN "GitHub personal access token"
[[ -z "$GITHUB_TOKEN" ]] && fatal "GitHub token is required."

# GitHub repo
prompt GITHUB_REPO "GitHub repository (owner/repo)" ""
[[ -z "$GITHUB_REPO" ]] && fatal "GitHub repository is required."
if [[ ! "$GITHUB_REPO" =~ ^[^/]+/[^/]+$ ]]; then
  fatal "Repository must be in owner/repo format (e.g., john/n8n-workflows)"
fi

# Propack API key
DEFAULT_API_KEY="$(generate_key)"
echo
echo -e "  ${YELLOW}The API key protects your propack endpoints.${NC}"
echo "  A random key has been generated for you. Press Enter to accept it."
echo
prompt PROPACK_API_KEY "Propack API key" "$DEFAULT_API_KEY"

# Queue backend
prompt QUEUE_BACKEND "Queue backend (sqlite/redis)" "sqlite"

# Port
prompt PROPACK_PORT "Propack port" "3500"

# Docker network (if existing n8n found)
if [[ -n "$N8N_DETECTED" ]]; then
  prompt N8N_DOCKER_NETWORK "Docker network for n8n" "${N8N_NETWORK:-n8n_default}"
else
  N8N_DOCKER_NETWORK="n8n_default"
fi

# ---------------------------------------------------------------------------
# Download / clone the repo
# ---------------------------------------------------------------------------
echo
info "Setting up installation directory..."

if [[ ! -d "$INSTALL_DIR" ]]; then
  sudo mkdir -p "$INSTALL_DIR"
  sudo chown "$(id -u):$(id -g)" "$INSTALL_DIR"
fi

# If we're running from within the repo, copy files; otherwise clone
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"

if [[ -f "${REPO_ROOT}/docker/Dockerfile" && -f "${REPO_ROOT}/package.json" ]]; then
  info "Copying project files from local repo..."
  # We're running from within the cloned repo
  if [[ "$(realpath "$REPO_ROOT")" != "$(realpath "$INSTALL_DIR")" ]]; then
    cp -r "$REPO_ROOT"/* "$INSTALL_DIR/"
    cp -r "$REPO_ROOT"/.env.example "$INSTALL_DIR/" 2>/dev/null || true
  fi
else
  if command -v git &>/dev/null; then
    info "Cloning repository..."
    git clone https://github.com/emanuellvieira/n8n-propack.git "$INSTALL_DIR" 2>/dev/null || {
      # If directory exists, pull instead
      cd "$INSTALL_DIR" && git pull origin main
    }
  else
    fatal "git is required to download n8n-propack. Install it with: sudo apt install git"
  fi
fi

cd "$INSTALL_DIR"

# ---------------------------------------------------------------------------
# Write .env file
# ---------------------------------------------------------------------------
info "Writing configuration..."

cat > docker/.env << ENVEOF
# n8n-propack configuration — generated by install.sh
# $(date -u +"%Y-%m-%dT%H:%M:%SZ")

# n8n connection
N8N_API_URL=${N8N_API_URL}
N8N_API_KEY=${N8N_API_KEY}

# GitHub
GITHUB_TOKEN=${GITHUB_TOKEN}
GITHUB_REPO=${GITHUB_REPO}

# Propack server
PROPACK_PORT=${PROPACK_PORT}
PROPACK_API_KEY=${PROPACK_API_KEY}

# Queue backend
QUEUE_BACKEND=${QUEUE_BACKEND}

# Docker network
N8N_DOCKER_NETWORK=${N8N_DOCKER_NETWORK}
ENVEOF

# Secure the .env file
chmod 600 docker/.env
ok "Configuration written to ${INSTALL_DIR}/docker/.env"

# ---------------------------------------------------------------------------
# Select compose file
# ---------------------------------------------------------------------------
if [[ -n "$N8N_DETECTED" ]]; then
  COMPOSE_FILE="docker/docker-compose.propack.yml"
  info "Using add-on mode (connecting to existing n8n)"
else
  prompt INSTALL_MODE "Install mode: (1) Add-on to existing n8n  (2) Full stack (n8n + propack)" "1"
  if [[ "$INSTALL_MODE" == "2" ]]; then
    COMPOSE_FILE="docker/docker-compose.full.yml"
    info "Using full-stack mode (n8n + PostgreSQL + propack)"
  else
    COMPOSE_FILE="docker/docker-compose.propack.yml"
    info "Using add-on mode"
  fi
fi

# ---------------------------------------------------------------------------
# Build and start
# ---------------------------------------------------------------------------
info "Building Docker image (this may take a minute)..."
$COMPOSE_CMD -f "$COMPOSE_FILE" --env-file docker/.env build

info "Starting services..."
$COMPOSE_CMD -f "$COMPOSE_FILE" --env-file docker/.env up -d

# ---------------------------------------------------------------------------
# Health check
# ---------------------------------------------------------------------------
info "Waiting for propack to start..."
HEALTH_URL="http://localhost:${PROPACK_PORT}/health"
MAX_RETRIES=20
RETRY=0

while [[ $RETRY -lt $MAX_RETRIES ]]; do
  if curl -sf "$HEALTH_URL" &>/dev/null; then
    break
  fi
  RETRY=$((RETRY + 1))
  sleep 2
done

if curl -sf "$HEALTH_URL" &>/dev/null; then
  ok "n8n-propack is running!"
else
  warn "n8n-propack started but health check is not passing yet."
  warn "Check logs with: cd ${INSTALL_DIR} && ${COMPOSE_CMD} -f ${COMPOSE_FILE} logs -f propack"
fi

# ---------------------------------------------------------------------------
# Success
# ---------------------------------------------------------------------------
echo
echo -e "${GREEN}${BOLD}============================================================${NC}"
echo -e "${GREEN}${BOLD}   Installation complete!${NC}"
echo -e "${GREEN}${BOLD}============================================================${NC}"
echo
echo -e "  ${BOLD}Dashboard:${NC}     http://localhost:${PROPACK_PORT}/health"
echo -e "  ${BOLD}API Key:${NC}       ${PROPACK_API_KEY}"
echo -e "  ${BOLD}Install dir:${NC}   ${INSTALL_DIR}"
echo -e "  ${BOLD}Config:${NC}        ${INSTALL_DIR}/docker/.env"
echo
echo -e "  ${YELLOW}Save your API key somewhere safe!${NC}"
echo
echo -e "  ${BOLD}Trigger your first sync:${NC}"
echo "    curl -X POST http://localhost:${PROPACK_PORT}/api/sync \\"
echo "      -H 'x-propack-api-key: ${PROPACK_API_KEY}'"
echo
echo -e "  ${BOLD}View logs:${NC}"
echo "    cd ${INSTALL_DIR} && ${COMPOSE_CMD} -f ${COMPOSE_FILE} logs -f propack"
echo
echo -e "  ${BOLD}Update:${NC}        bash ${INSTALL_DIR}/scripts/update.sh"
echo -e "  ${BOLD}Uninstall:${NC}     bash ${INSTALL_DIR}/scripts/uninstall.sh"
echo
