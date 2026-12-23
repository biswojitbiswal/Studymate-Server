import type { Response } from 'express';

// Client disconnects stop delivery, not generation/accounting. Bound buffering
// for slow clients; the saved result can still be recovered with requestId.
export function createAIStreamResponse(response: Response) {
  let connected = !response.destroyed;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    connected = false;
    if (heartbeat) clearInterval(heartbeat);
  };
  response.once('close', cleanup);
  response.on('error', cleanup);
  const start = () => {
    if (!connected || response.headersSent) return;
    try {
      response.status(200);
      response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      response.setHeader('Cache-Control', 'no-cache, no-transform');
      response.setHeader('X-Accel-Buffering', 'no');
      response.flushHeaders();
      heartbeat = setInterval(() => write(': keep-alive\n\n'), 15_000);
      heartbeat.unref();
    } catch {
      cleanup();
      response.destroy();
    }
  };
  const write = (frame: string) => {
    if (!connected || response.writableEnded || response.destroyed) return;
    try {
      if (response.writableLength > 256 * 1024) {
        cleanup();
        response.destroy();
      } else response.write(frame);
    } catch {
      cleanup();
      response.destroy();
    }
  };
  return {
    start,
    send: (event: string, data: unknown) => {
      start();
      write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end: () => {
      cleanup();
      response.removeListener('close', cleanup);
      if (
        !response.destroyed &&
        !response.writableEnded &&
        response.headersSent
      )
        response.end();
    },
  };
}
