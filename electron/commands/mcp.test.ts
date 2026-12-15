import fs from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildTools,
  createMcpServer,
  mcpToolName,
  parseMcpArgs,
  startStdioServer,
} from '../../agent/mcpServer.mjs';
import { commandRegistry } from './registry.js';
import { agentSetup } from './setup.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('MCP tool definitions', () => {
  it('exposes help plus every non-uiOnly command with unique MCP-safe names and schemas', () => {
    const tools = buildTools();
    const publicCommands = Object.entries(commandRegistry).filter(([, def]) => !def.uiOnly);
    expect(tools).toHaveLength(publicCommands.length + 1);

    const names = new Set<string>();
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z0-9_]+$/);
      expect(tool.name.length).toBeLessThanOrEqual(64);
      expect(names.has(tool.name)).toBe(false);
      names.add(tool.name);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.properties).toBeTypeOf('object');
      const required =
        'required' in tool.inputSchema && Array.isArray(tool.inputSchema.required)
          ? tool.inputSchema.required
          : [];
      for (const req of required) {
        expect(Object.hasOwn(tool.inputSchema.properties, req)).toBe(true);
      }
      expect(tool.annotations).toBeDefined();
    }

    for (const [commandName, def] of Object.entries(commandRegistry)) {
      const toolName = mcpToolName(commandName);
      if (def.uiOnly) {
        expect(names.has(toolName)).toBe(false);
      } else {
        expect(names.has(toolName)).toBe(true);
      }
    }

    const inpaint = tools.find((tool) => tool.name === 'generate_inpaint');
    expect(inpaint).toBeDefined();
    expect(Object.hasOwn(inpaint!.inputSchema.properties, 'mask')).toBe(false);
    expect(Object.hasOwn(inpaint!.inputSchema.properties, 'shapes')).toBe(true);

    const open = tools.find((tool) => tool.name === 'workbench_open');
    expect(open).toBeDefined();
    expect(Object.hasOwn(open!.inputSchema.properties, 'source')).toBe(false);
    expect(Object.hasOwn(open!.inputSchema.properties, 'libraryId')).toBe(true);
  });

  it('parses --profile flags and NAI_STUDIO_PROFILE', () => {
    expect(parseMcpArgs([])).toEqual({ profile: 'default' });
    expect(parseMcpArgs(['--profile=demo'])).toEqual({ profile: 'demo' });
    expect(parseMcpArgs(['--profile', 'demo'])).toEqual({ profile: 'demo' });
    vi.stubEnv('NAI_STUDIO_PROFILE', 'demo');
    expect(parseMcpArgs([])).toEqual({ profile: 'demo' });
    expect(() => parseMcpArgs(['--unknown'])).toThrow('不支持的参数');
    expect(() => parseMcpArgs(['--profile'])).toThrow('缺少值');
  });
});

describe('MCP protocol handling', () => {
  it('handles initialize, ping, tools/list, tools/call, and skill resources', async () => {
    const calls: { name: string; input: unknown; profile: string }[] = [];
    const server = createMcpServer({
      profile: 'demo',
      version: '2.2.1',
      execute: async (name: string, input: unknown, profile: string) => {
        calls.push({ name, input, profile });
        return { ok: true, data: { echoed: name, input, profile } };
      },
    });

    const init = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agy' } },
    });
    expect(init).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'nai-studio', version: '2.2.1' },
      },
    });

    const fallbackInit = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2099-01-01' },
    });
    expect(fallbackInit?.result?.protocolVersion).toBe('2025-03-26');

    expect(
      await server.handleRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    ).toBeNull();
    expect(await server.handleRequest({ jsonrpc: '2.0', id: 3, method: 'ping' })).toEqual({
      jsonrpc: '2.0',
      id: 3,
      result: {},
    });

    const listed = await server.handleRequest({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
    expect(listed?.result?.tools?.length).toBeGreaterThan(90);

    const called = await server.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'workbench_save_to_library', arguments: { tabId: 'tab-1' } },
    });
    expect(calls[0]).toEqual({
      name: 'workbench.save-to-library',
      input: { tabId: 'tab-1' },
      profile: 'demo',
    });
    expect(called?.result?.isError).toBe(false);
    expect(JSON.parse(called?.result?.content?.[0]?.text ?? '')).toEqual({
      ok: true,
      data: { echoed: 'workbench.save-to-library', input: { tabId: 'tab-1' }, profile: 'demo' },
    });

    const resources = await server.handleRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'resources/list',
    });
    expect(resources?.result?.resources?.[0]?.uri).toBe('nai-studio://skill');

    const skill = await server.handleRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'resources/read',
      params: { uri: 'nai-studio://skill' },
    });
    expect(skill?.result?.contents?.[0]?.text).toBe(await fs.readFile('agent/SKILL.md', 'utf8'));

    const missingResource = await server.handleRequest({
      jsonrpc: '2.0',
      id: 8,
      method: 'resources/read',
      params: { uri: 'nai-studio://unknown' },
    });
    expect(missingResource?.error?.code).toBe(-32002);

    const unknownMethod = await server.handleRequest({
      jsonrpc: '2.0',
      id: 9,
      method: 'unknown/method',
    });
    expect(unknownMethod?.error?.code).toBe(-32601);
  });

  it('enforces agent command boundaries and returns structured error codes', async () => {
    const server = createMcpServer({ version: '2.2.1' });

    const forbidden = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'settings.ai.get', arguments: {} },
    });
    expect(forbidden?.result?.isError).toBe(true);
    expect(JSON.parse(forbidden?.result?.content?.[0]?.text ?? '')).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });

    const mcpSetupForbidden = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'agent.mcp-install', arguments: { target: 'antigravity' } },
    });
    expect(mcpSetupForbidden?.result?.isError).toBe(true);
    expect(JSON.parse(mcpSetupForbidden?.result?.content?.[0]?.text ?? '')).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });

    const invalid = await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'params_set', arguments: { tabId: 'synthetic', patch: { steps: 0 } } },
    });
    expect(invalid?.result?.isError).toBe(true);
    expect(JSON.parse(invalid?.result?.content?.[0]?.text ?? '')).toMatchObject({
      ok: false,
      error: { code: 'invalid_input' },
    });

    const help = await server.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'help', arguments: {} },
    });
    expect(help?.result?.isError).toBe(false);
    expect(JSON.parse(help?.result?.content?.[0]?.text ?? '').data.commands.length).toBeGreaterThan(
      90,
    );
  });

  it('handles chunked stdio framing, CRLF, notifications, and parse errors', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let collected = '';
    output.setEncoding('utf8');
    output.on('data', (chunk) => {
      collected += chunk;
    });
    const { done } = startStdioServer({ input, output, version: '2.2.1' });

    input.write('not-json\r\n');
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const ping = JSON.stringify({ jsonrpc: '2.0', id: 'p1', method: 'ping' });
    input.write(ping.slice(0, 10));
    input.write(ping.slice(10) + '\r\n');
    input.end();
    await done;

    const lines = collected
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { jsonrpc: '2.0', id: 'p1', result: {} },
    ]);
  });

  it('runs the installed standalone runtime agent/mcp.mjs process without node_modules', async () => {
    await fs.mkdir('.codex-runs', { recursive: true });
    const root = await fs.mkdtemp(path.resolve('.codex-runs', 'mcp-runtime-'));
    try {
      await fs.mkdir(path.join(root, 'home', '.gemini', 'config'), { recursive: true });
      const setup = agentSetup({
        appRoot: process.cwd(),
        userData: path.join(root, 'data'),
        testRoot: root,
        executable: process.execPath,
        packaged: false,
      });
      await setup.installMcp('antigravity');
      const configPath = path.join(root, 'home', '.gemini', 'config', 'mcp_config.json');
      const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
      const entry = config.mcpServers['nai-studio'];

      const responses = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const child = spawn(entry.command, entry.args, {
          env: { ...process.env, ...entry.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          shell: false,
        });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          stdout += chunk;
        });
        child.stderr.on('data', (chunk) => {
          stderr += chunk;
        });
        child.once('error', reject);
        child.once('close', (code) => {
          if (code !== 0) reject(Error(`MCP exit ${code}: ${stderr}\n${stdout}`));
          else
            resolve(
              stdout
                .trim()
                .split('\n')
                .map((line) => JSON.parse(line)),
            );
        });
        const requests = [
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-03-26' },
          },
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'help', arguments: {} } },
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'resources/read',
            params: { uri: 'nai-studio://skill' },
          },
        ];
        for (const req of requests) child.stdin.write(JSON.stringify(req) + '\n');
        child.stdin.end();
      });

      expect(responses).toHaveLength(3);
      expect(responses[0]).toMatchObject({
        id: 1,
        result: { serverInfo: { name: 'nai-studio' } },
      });
      const helpContent = JSON.parse(
        (responses[1] as { result: { content: { text: string }[] } }).result.content[0].text,
      );
      expect(helpContent.ok).toBe(true);
      expect(helpContent.data.commands.some((c: { name: string }) => c.name === 'params.set')).toBe(
        true,
      );
      const skillText = (responses[2] as { result: { contents: { text: string }[] } }).result
        .contents[0].text;
      expect(skillText).toContain('app_status');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
