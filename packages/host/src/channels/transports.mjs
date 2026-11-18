export async function createTransport(id, credentials, context) {
  if (['telegram', 'matrix', 'imessage'].includes(id)) {
    const { createPollingTransport } = await import('./transport-polling.mjs');
    return createPollingTransport(id, credentials, context);
  }
  if (['slack', 'discord'].includes(id)) {
    const { createSocketTransport } = await import('./transport-sockets.mjs');
    return createSocketTransport(id, credentials, context);
  }
  const { createSdkTransport } = await import('./transport-sdks.mjs');
  return createSdkTransport(id, credentials, context);
}
