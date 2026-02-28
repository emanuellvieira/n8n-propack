import type { Logger } from '../core/logger.js';
import type { Config } from '../config/index.js';

export interface GitHubFile {
  path: string;
  content: string;
  sha: string;
}

export class GitHubClient {
  private readonly token: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly logger: Logger;

  constructor(config: Config, logger: Logger) {
    this.token = config.github.token;
    this.repo = config.github.repo;
    this.branch = config.github.branch;
    this.logger = logger.child({ component: 'github-client' });
  }

  async listFiles(path: string): Promise<GitHubFile[]> {
    this.logger.debug({ path, repo: this.repo, branch: this.branch }, 'Listing files');
    // TODO: implement actual API call
    return [];
  }

  async getFile(path: string): Promise<GitHubFile | null> {
    this.logger.debug({ path, token: !!this.token }, 'Getting file');
    // TODO: implement actual API call
    return null;
  }

  async putFile(path: string, _content: string, _sha?: string): Promise<void> {
    this.logger.debug({ path }, 'Putting file');
    // TODO: implement actual API call
  }
}
