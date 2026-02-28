import type { Logger } from '../core/logger.js';
import type { Config } from '../config/index.js';

export interface N8nWorkflow {
  id: string;
  name: string;
  active: boolean;
  nodes: unknown[];
  connections: Record<string, unknown>;
  settings: Record<string, unknown>;
  updatedAt: string;
}

export class N8nClient {
  readonly baseUrl: string;
  readonly apiKey: string;
  private readonly logger: Logger;

  constructor(config: Config, logger: Logger) {
    this.baseUrl = config.n8n.apiUrl;
    this.apiKey = config.n8n.apiKey;
    this.logger = logger.child({ component: 'n8n-client' });
  }

  async listWorkflows(): Promise<N8nWorkflow[]> {
    this.logger.debug('Listing workflows');
    // TODO: implement actual API call
    return [];
  }

  async getWorkflow(id: string): Promise<N8nWorkflow | null> {
    this.logger.debug({ id }, 'Getting workflow');
    // TODO: implement actual API call
    return null;
  }

  async updateWorkflow(id: string, _data: Partial<N8nWorkflow>): Promise<void> {
    this.logger.debug({ id }, 'Updating workflow');
    // TODO: implement actual API call
  }
}
