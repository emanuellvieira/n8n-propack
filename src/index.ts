import { loadConfig } from './config/index.js';
import { createLogger } from './core/logger.js';
import { createServer } from './api/server.js';
import { QueueManager } from './queue/manager.js';

async function main() {
  const config = loadConfig();
  const logger = createLogger(config.logging.level, config.logging.pretty);

  logger.info('Starting n8n-propack');

  const queue = new QueueManager(config, logger);
  await queue.initialize();

  const { start } = createServer(config, logger);
  await start();

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    await queue.shutdown();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
