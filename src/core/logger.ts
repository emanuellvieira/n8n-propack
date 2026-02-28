import pino from 'pino';

export function createLogger(level = 'info', pretty = false) {
  return pino({
    level,
    ...(pretty && {
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:yyyy-mm-dd HH:MM:ss',
          ignore: 'pid,hostname',
        },
      },
    }),
  });
}

export type Logger = pino.Logger;
