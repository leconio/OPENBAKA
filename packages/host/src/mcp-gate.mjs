import { t as tr } from '../../i18n/src/index.mjs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const url = process.env.KAKA_GATE_URL;
const token = process.env.KAKA_GATE_TOKEN;
if (!url || !token) throw new Error(tr('host.hostPhoneConnection'));
async function host(endpoint, body, signal) {
  const response = await fetch(url + endpoint, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal ? { signal } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || tr('host.hostRejectedPhone'));
  return result;
}
const server = new Server({ name: 'kakabaka-phone-gate', version: '0.1.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await host('/tools') }));
server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  try {
    return await host(
      '/call',
      { name: request.params.name, arguments: request.params.arguments || {} },
      extra.signal,
    );
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
});
await server.connect(new StdioServerTransport());
