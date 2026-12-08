import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import worker from "../worker/index.js";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
try {
  process.loadEnvFile(envFile);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const env = { BRAVE_SEARCH_API_KEY: process.env.BRAVE_SEARCH_API_KEY };
let nextRequest = 0;

async function dispatch(method, params) {
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextRequest, method, params }),
  });
  const { result, error } = await (await worker.fetch(request, env)).json();
  if (error) throw new McpError(error.code, error.message);
  return result;
}

const { serverInfo, instructions } = await dispatch("server/discover");
const server = new Server(serverInfo, { capabilities: { tools: {} }, instructions });
server.setRequestHandler(ListToolsRequestSchema, () => dispatch("tools/list"));
server.setRequestHandler(CallToolRequestSchema, ({ params }) => dispatch("tools/call", params));
await server.connect(new StdioServerTransport());
