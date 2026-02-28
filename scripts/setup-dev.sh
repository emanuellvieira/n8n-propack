#!/usr/bin/env bash
set -euo pipefail

# Dev environment setup for n8n-propack

echo "==> Setting up n8n-propack dev environment"

# Check Node version
NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 20 ]; then
  echo "Error: Node.js >= 20 is required (found v${NODE_VERSION})." >&2
  exit 1
fi

# Install dependencies
echo "==> Installing dependencies"
npm install

# Copy example configs if they don't exist
if [ ! -f .env ]; then
  cp .env.example .env
  echo "==> Created .env from .env.example"
fi

if [ ! -f config.yaml ]; then
  cp config.example.yaml config.yaml
  echo "==> Created config.yaml from config.example.yaml"
fi

# Create data directory for SQLite
mkdir -p data

echo ""
echo "==> Dev environment ready!"
echo "    1. Edit .env and config.yaml with your settings"
echo "    2. Run: npm run dev"
