import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { GoogleAuthStore } from '../src/main/google-auth-store';
import { GoogleWorkspaceTransport } from '../src/main/google-workspace-transport';

const toolSchema = {
  type: 'object',
  properties: { query: { type: 'string' } },
};

type CapturedRequest = {
  headers: Headers;
  body: {
    id?: string | number;
    method: string;
    params?: Record<string, unknown>;
  };
};

function createFetch(
  respond: (request: CapturedRequest) => Response,
  captured: CapturedRequest[] = [],
) {
  return async (url: string | URL, init?: RequestInit): Promise<Response> => {
    assert.equal(String(url), 'https://gmailmcp.googleapis.com/mcp/v1self');
    const body = JSON.parse(String(init?.body)) as CapturedRequest['body'];
    const request = {
      headers: new Headers(init?.headers),
      body,
    };
    captured.push(request);
    return respond(request);
  };
}

function jsonRpcResponse(id: string | number, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('Google transport connects the MCP SDK and discovers tools', async () => {
  const captured: CapturedRequest[] = [];
  const fetchImpl = createFetch((request) => {
    if (request.body.method === 'tools/list') {
      return jsonRpcResponse(request.body.id!, {
        tools: [
          {
            name: 'search_messages',
            description: 'Search Gmail.',
            inputSchema: toolSchema,
          },
        ],
      });
    }
    if (request.body.method === 'tools/call') {
      return jsonRpcResponse(request.body.id!, {
        content: [{ type: 'text', text: 'ok' }],
      });
    }
    return jsonRpcResponse(request.body.id!, {});
  }, captured);

  const transport = new GoogleWorkspaceTransport({
    url: 'https://gmailmcp.googleapis.com/mcp/v1self',
    serverName: 'Gmail',
    getAccessToken: async () => 'access-token',
    fetchImpl: fetchImpl as typeof fetch,
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.equal(tools.tools[0].name, 'search_messages');

    const result = await client.callTool({
      name: 'search_messages',
      arguments: { query: 'from:test@example.com' },
    });
    assert.deepEqual(result.content, [{ type: 'text', text: 'ok' }]);

    assert.ok(captured.length >= 2);
    for (const request of captured) {
      assert.equal(request.headers.get('authorization'), 'Bearer access-token');
      assert.equal(request.headers.get('mcp-protocol-version'), '2026-07-28');
      assert.equal(request.headers.get('mcp-method'), request.body.method);
      assert.equal(
        request.headers.get('accept'),
        'application/json, text/event-stream',
      );
      assert.equal(
        request.body.params?._meta &&
          typeof request.body.params._meta === 'object',
        true,
      );
    }
    const call = captured.find(({ body }) => body.method === 'tools/call');
    assert.equal(call?.headers.get('mcp-name'), 'search_messages');
  } finally {
    await client.close();
  }
});

test('Google transport refreshes once after an unauthorized response', async () => {
  let calls = 0;
  let refreshed = 0;
  let observedToken = '';
  const fetchImpl = createFetch((request) => {
    calls += 1;
    observedToken = request.headers.get('authorization') ?? '';
    if (calls === 1) return new Response('', { status: 401 });
    return jsonRpcResponse(request.body.id!, {
      tools: [{ name: 'list_messages', inputSchema: toolSchema }],
    });
  });

  const transport = new GoogleWorkspaceTransport({
    url: 'https://gmailmcp.googleapis.com/mcp/v1self',
    serverName: 'Gmail',
    getAccessToken: async () => (calls === 0 ? 'expired-token' : 'fresh-token'),
    onUnauthorized: async () => {
      refreshed += 1;
      return 'fresh-token';
    },
    fetchImpl: fetchImpl as typeof fetch,
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.equal(tools.tools[0].name, 'list_messages');
    assert.equal(refreshed, 1);
    assert.equal(calls, 2);
    assert.equal(observedToken, 'Bearer fresh-token');
  } finally {
    await client.close();
  }
});

test('Google transport parses streamable HTTP SSE responses', async () => {
  const captured: CapturedRequest[] = [];
  const fetchImpl = createFetch((request) => {
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id: request.body.id,
      result: { tools: [{ name: 'sse_tool', inputSchema: toolSchema }] },
    });
    return new Response(`event: message\ndata: ${payload}\n\n`, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }, captured);

  const transport = new GoogleWorkspaceTransport({
    url: 'https://gmailmcp.googleapis.com/mcp/v1self',
    serverName: 'Gmail',
    getAccessToken: async () => 'access-token',
    fetchImpl: fetchImpl as typeof fetch,
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.equal(tools.tools[0].name, 'sse_tool');
    assert.ok(captured.some(({ body }) => body.method === 'tools/list'));
  } finally {
    await client.close();
  }
});

test('Google transport Base64-encodes non-ASCII routing names', async () => {
  const captured: CapturedRequest[] = [];
  const unicodeName = 'rechercher_messages_é';
  const fetchImpl = createFetch((request) => {
    return jsonRpcResponse(request.body.id!, {
      content: [{ type: 'text', text: 'ok' }],
    });
  }, captured);
  const transport = new GoogleWorkspaceTransport({
    url: 'https://gmailmcp.googleapis.com/mcp/v1self',
    serverName: 'Gmail',
    getAccessToken: async () => 'access-token',
    fetchImpl: fetchImpl as typeof fetch,
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try {
    await client.connect(transport);
    await client.callTool({ name: unicodeName, arguments: {} });
    const call = captured.find(({ body }) => body.method === 'tools/call');
    assert.equal(
      call?.headers.get('mcp-name'),
      `=?base64?${Buffer.from(unicodeName, 'utf8').toString('base64')}?=`,
    );
  } finally {
    await client.close();
  }
});

test('Google credentials are encrypted at rest and round-trip', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-google-test-'));
  try {
    const fakeStorage = {
      isAsyncEncryptionAvailable: async () => true,
      encryptString: (input: string) => Buffer.from(`encrypted:${input}`),
      decryptStringAsync: async (input: Buffer) => ({
        result: input.toString().replace(/^encrypted:/, ''),
      }),
    } as unknown as typeof import('electron').safeStorage;
    const store = new GoogleAuthStore(dir, fakeStorage);
    await store.save({
      profile: {
        id: 'google-user',
        email: 'user@example.com',
        name: 'Test User',
      },
      basic: {
        accessToken: 'identity-token',
        expiryDate: Date.now() + 60_000,
        scopes: ['openid', 'email'],
      },
      workspace: {
        gmail: {
          accessToken: 'gmail-access',
          refreshToken: 'gmail-refresh',
          expiryDate: Date.now() + 60_000,
          scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
        },
      },
    });

    const serialized = await fs.readFile(
      path.join(dir, 'google-auth.dat'),
      'utf8',
    );
    assert.equal(serialized.includes('gmail-refresh'), false);
    assert.equal(serialized.includes('identity-token'), false);

    const loaded = await store.load();
    assert.equal(loaded?.profile.email, 'user@example.com');
    assert.equal(loaded?.workspace.gmail?.refreshToken, 'gmail-refresh');
    assert.equal(loaded?.workspace.drive, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
