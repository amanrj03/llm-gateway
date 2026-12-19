import { createServer } from 'node:http';

export function gatewayServer(app, db, logger, signals = process) {
  const server = createServer({
    maxHeaderSize: 16384, headersTimeout: 10000, requestTimeout: 30000,
    connectionsCheckingInterval: 1000, keepAliveTimeout: 5000,
  }, app);
  // The byte ceiling bounds headers. Never silently truncate duplicate Authorization fields.
  server.maxHeadersCount = 0;
  server.maxRequestsPerSocket = 100;
  server.maxConnections = 256;

  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    const deadline = setTimeout(() => signals.exit(1), 25000);
    deadline.unref();
    const stopped = new Promise(resolve => server.close(resolve));
    try {
      await Promise.all([stopped, app.locals.protection.drain()]);
      await db.$disconnect();
      logger.info('shutdown complete');
    } catch {
      logger.error('shutdown failed');
      signals.exitCode = 1;
    }
  }

  server.on('error', () => {
    logger.error('HTTP listener failed');
    signals.exitCode = 1;
    shutdown();
  });
  signals.on('SIGINT', shutdown);
  signals.on('SIGTERM', shutdown);
  return server;
}
