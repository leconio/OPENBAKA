import http from 'node:http';

const server = http.createServer((request, response) => {
  const nonce = request.url.match(/^\/probe\/([a-f0-9-]{36})$/)?.[1];
  response.writeHead(nonce ? 200 : 404, { 'content-type': 'text/plain', connection: 'close' });
  response.end(nonce ? 'KAKA_NETWORK_ACCEPTANCE ' + nonce : 'Unknown test endpoint');
});
let closing = false;
const close = () => {
  if (closing) return;
  closing = true;
  server.closeAllConnections();
  server.close(() => {
    if (process.connected) process.disconnect();
  });
};
process.on('message', (message) => {
  if (message?.type === 'close') close();
});
process.on('disconnect', close);
await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
process.send({ type: 'ready', port: server.address().port, node: process.versions.node });
