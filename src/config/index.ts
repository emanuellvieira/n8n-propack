import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { config as loadDotenv } from 'dotenv';
import { configSchema, type Config } from './schema.js';

loadDotenv();

function loadYamlConfig(): Record<string, unknown> {
  const configPath = resolve(process.cwd(), 'config.yaml');
  if (!existsSync(configPath)) return {};
  const raw = readFileSync(configPath, 'utf-8');
  return (parseYaml(raw) as Record<string, unknown>) ?? {};
}

function mergeEnvOverrides(base: Record<string, unknown>): Record<string, unknown> {
  const env = process.env;

  return {
    ...base,
    n8n: {
      ...(base.n8n as Record<string, unknown> | undefined),
      ...(env.N8N_API_URL && { apiUrl: env.N8N_API_URL }),
      ...(env.N8N_API_KEY && { apiKey: env.N8N_API_KEY }),
    },
    github: {
      ...(base.github as Record<string, unknown> | undefined),
      ...(env.GITHUB_TOKEN && { token: env.GITHUB_TOKEN }),
      ...(env.GITHUB_REPO && { repo: env.GITHUB_REPO }),
    },
    server: {
      ...(base.server as Record<string, unknown> | undefined),
      ...(env.PROPACK_PORT && { port: Number(env.PROPACK_PORT) }),
      ...(env.PROPACK_API_KEY && { apiKey: env.PROPACK_API_KEY }),
    },
    queue: {
      ...(base.queue as Record<string, unknown> | undefined),
      ...(env.QUEUE_BACKEND && { backend: env.QUEUE_BACKEND }),
      ...(env.QUEUE_SQLITE_PATH && { sqlitePath: env.QUEUE_SQLITE_PATH }),
      ...(env.REDIS_URL && {
        redis: { url: env.REDIS_URL },
      }),
    },
    store: {
      ...(base.store as Record<string, unknown> | undefined),
      ...(env.PROPACK_ENCRYPTION_KEY && { encryptionKey: env.PROPACK_ENCRYPTION_KEY }),
      ...(env.VARS_ALLOW_EXTERNAL === 'true' && { allowExternalReads: true }),
    },
  };
}

let cachedConfig: Config | null = null;

export function loadConfig(): Config {
  if (cachedConfig) return cachedConfig;

  const yamlConfig = loadYamlConfig();
  const merged = mergeEnvOverrides(yamlConfig);
  cachedConfig = configSchema.parse(merged);
  return cachedConfig;
}

export function resetConfig(): void {
  cachedConfig = null;
}

export type { Config };
