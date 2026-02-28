#!/usr/bin/env bash
set -euo pipefail

# n8n-propack one-line VPS installer
# Usage: curl -fsSL https://raw.githubusercontent.com/<owner>/n8n-propack/main/scripts/install.sh | bash

INSTALL_DIR="${PROPACK_INSTALL_DIR:-/opt/n8n-propack}"
REPO_URL="https://github.com/<owner>/n8n-propack.git"
BRANCH="${PROPACK_BRANCH:-main}"

echo "==> Installing n8n-propack to ${INSTALL_DIR}"

# Check prerequisites
for cmd in git node npm; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "Error: $cmd is required but not installed." >&2
    exit 1
  fi
done

NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 20 ]; then
  echo "Error: Node.js >= 20 is required (found v${NODE_VERSION})." >&2
  exit 1
fi

# Clone or update
if [ -d "$INSTALL_DIR" ]; then
  echo "==> Updating existing installation"
  cd "$INSTALL_DIR"
  git pull origin "$BRANCH"
else
  echo "==> Cloning repository"
  git clone --branch "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
  cd "$INSTALL_DIR"
fi

# Install and build
echo "==> Installing dependencies"
npm ci --production=false

echo "==> Building"
npm run build

# Create data directory
mkdir -p data

# Copy example config if no config exists
if [ ! -f config.yaml ]; then
  cp config.example.yaml config.yaml
  echo "==> Created config.yaml from example — please edit it with your settings"
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "==> Created .env from example — please edit it with your credentials"
fi

echo ""
echo "==> Installation complete!"
echo "    Edit ${INSTALL_DIR}/config.yaml and ${INSTALL_DIR}/.env"
echo "    Then run: cd ${INSTALL_DIR} && npm start"
