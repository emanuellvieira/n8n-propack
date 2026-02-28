import type { Logger } from '../core/logger.js';
import type { Config } from '../config/index.js';

export interface Job {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'running' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export class QueueManager {
  private readonly config: Config;
  private readonly logger: Logger;

  constructor(config: Config, logger: Logger) {
    this.config = config;
    this.logger = logger.child({ component: 'queue-manager' });
  }

  async initialize(): Promise<void> {
    this.logger.info({ backend: this.config.queue.backend }, 'Initializing queue');
    // TODO: initialize SQLite or Redis/BullMQ backend
  }

  async addJob(type: string, payload: Record<string, unknown>): Promise<Job> {
    this.logger.debug({ type }, 'Adding job');
    // TODO: implement job creation
    return {
      id: crypto.randomUUID(),
      type,
      payload,
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  async getJob(id: string): Promise<Job | null> {
    this.logger.debug({ id }, 'Getting job');
    // TODO: implement job lookup
    return null;
  }

  async listJobs(_status?: Job['status']): Promise<Job[]> {
    // TODO: implement job listing
    return [];
  }

  async shutdown(): Promise<void> {
    this.logger.info('Shutting down queue');
    // TODO: graceful shutdown
  }
}
