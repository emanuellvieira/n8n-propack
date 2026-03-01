import { z } from 'zod';

export const configSchema = z.object({
  n8n: z.object({
    apiUrl: z.string().url().default('http://localhost:5678/api/v1'),
    apiKey: z.string().min(1),
  }),

  github: z.object({
    token: z.string().min(1),
    repo: z.string().regex(/^[^/]+\/[^/]+$/, 'Must be in owner/repo format'),
    branch: z.string().default('main'),
    workflowPath: z.string().default('workflows'),
  }),

  server: z.object({
    port: z.coerce.number().int().min(1).max(65535).default(3100),
    apiKey: z.string().min(1).optional(),
  }),

  queue: z.object({
    backend: z.enum(['sqlite', 'redis']).default('sqlite'),
    sqlitePath: z.string().default('./data/queue.sqlite'),
    redis: z.object({
      url: z.string().url().default('redis://localhost:6379'),
    }).optional(),
  }),

  sync: z.object({
    enabled: z.boolean().default(false),
    cron: z.string().default('*/5 * * * *'),
    direction: z.enum(['push', 'pull', 'bidirectional']).default('bidirectional'),
  }).default({}),

  logging: z.object({
    level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
    pretty: z.boolean().default(false),
  }).default({}),

  store: z.object({
    encryptionKey: z.string().min(32).optional(),
    allowExternalReads: z.boolean().default(false),
  }).default({}),
});

export type Config = z.infer<typeof configSchema>;
