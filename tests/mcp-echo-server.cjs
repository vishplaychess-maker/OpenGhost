'use strict';

// A small MCP server for tests/mcp.cjs: two tools that answer without a network, spoken over stdio. It uses the same
// SDK and the same shape as a real server, so the client is exercised end to end rather than against a stub.

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');

const server = new McpServer({ name: 'echo-server', version: '1.0.0' });

server.registerTool('echo', {
 description: 'Echo the text back',
 inputSchema: { text: z.string().describe('The text to echo') },
}, async ({ text }) => ({ content: [{ type: 'text', text: `Echo: ${text}` }] }));

server.registerTool('add', {
 description: 'Add two numbers',
 inputSchema: { a: z.number(), b: z.number() },
}, async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] }));

server.connect(new StdioServerTransport()).catch(error => {
 console.error(error);
 process.exit(1);
});