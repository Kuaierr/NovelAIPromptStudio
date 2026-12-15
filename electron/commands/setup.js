// @ts-check
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
const registryTool = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
const powershell = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

// No user values are interpolated into this PowerShell program.
export const environmentBroadcast = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class StudioEnvironment {
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
}
'@
[UIntPtr] $result = [UIntPtr]::Zero
[void][StudioEnvironment]::SendMessageTimeout([IntPtr]0xffff, 0x001a, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)`;

/** @param {string} previous @param {string} bin @param {typeof execute} [run] */
export async function writeWindowsPath(previous, bin, run = execute) {
  await run(
    registryTool,
    [
      'add',
      'HKCU\\Environment',
      '/v',
      'Path',
      '/t',
      'REG_EXPAND_SZ',
      '/d',
      previous ? `${previous};${bin}` : bin,
      '/f',
    ],
    { windowsHide: true },
  );
  await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', environmentBroadcast], {
    windowsHide: true,
    timeout: 10000,
  }).catch((error) => console.warn('Agent PATH broadcast failed', error));
}

/** @param {string} value */
const shQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
/** @param {string} value */
const bashPath = (value) =>
  value.replaceAll('\\', '/').replace(/^([a-z]):\//i, (_, drive) => `/${drive.toLowerCase()}/`);
/** @param {string} executable @param {string} script @param {NodeJS.Platform} platform */
export function launcherScripts(executable, script, platform) {
  const sh = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shQuote(platform === 'win32' ? bashPath(executable) : executable)} ${shQuote(script)} "$@"\n`;
  if (platform !== 'win32') return { 'nai-studio': sh };
  const quote = (/** @type {string} */ s) => `"${s.replaceAll('%', '%%')}"`;
  return {
    'nai-studio': sh,
    'nai-studio.cmd': `@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n${quote(executable)} ${quote(script)} %*\r\nexit /b %errorlevel%\r\n`,
  };
}

/** @param {{appRoot:string,userData:string,defaultUserData?:string,executable:string,packaged:boolean,testRoot?:string,platform?:NodeJS.Platform}} options */
export function agentSetup(options) {
  const platform = options.platform || process.platform;
  const home = options.testRoot ? path.join(options.testRoot, 'home') : os.homedir();
  const bin = options.testRoot
    ? path.join(options.testRoot, 'bin')
    : path.join(home, '.local', 'bin');
  const runtime = options.testRoot
    ? path.join(options.testRoot, 'runtime')
    : path.join(options.userData, 'agent-tool');
  const command = path.join(bin, platform === 'win32' ? 'nai-studio.cmd' : 'nai-studio');
  const skillPath = path.join(
    options.packaged ? path.dirname(options.appRoot) : options.appRoot,
    'agent',
    'SKILL.md',
  );
  /** @param {string} file */
  const exists = (file) =>
    fs.access(file).then(
      () => true,
      () => false,
    );
  /** @param {string} dir */
  const isDirectory = (dir) =>
    fs.stat(dir).then(
      (s) => s.isDirectory(),
      () => false,
    );
  const mcpServerName = 'nai-studio';
  const mcpScriptPath = path.join(runtime, 'agent', 'mcp.mjs');
  const mcpEntry = () => ({
    command: options.executable,
    args: [mcpScriptPath],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  });
  /** @param {string} file @param {string} text */
  async function atomicWriteText(file, text) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, text, 'utf8');
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  async function antigravityRoot() {
    if (!options.testRoot && process.env.ANTIGRAVITY_CONFIG_DIR) {
      const configured = path.resolve(process.env.ANTIGRAVITY_CONFIG_DIR);
      return { root: configured, available: await isDirectory(configured) };
    }
    // Antigravity 2.0+ stores global customizations in ~/.gemini/config;
    // older Antigravity 1.x IDE installs used ~/.gemini/antigravity.
    const primary = path.join(home, '.gemini', 'config');
    if (await isDirectory(primary)) return { root: primary, available: true };
    const legacy = path.join(home, '.gemini', 'antigravity');
    if (await isDirectory(legacy)) return { root: legacy, available: true };
    return { root: primary, available: false };
  }
  /** @param {string} target */
  async function skillLocation(target) {
    if (!['claude', 'codex', 'dsh', 'antigravity'].includes(target))
      throw Error('Invalid skill target');
    if (target === 'antigravity') {
      const { root, available } = await antigravityRoot();
      return {
        root,
        available,
        directory: path.join(root, 'skills', 'nai-studio'),
        path: path.join(root, 'skills', 'nai-studio', 'SKILL.md'),
      };
    }
    // DeepSeek Harness reads ~/.dsh/skills; $DSH_HOME moves its home.
    const root =
      target === 'dsh' && !options.testRoot && process.env.DSH_HOME
        ? path.resolve(process.env.DSH_HOME)
        : path.join(home, `.${target}`);
    return {
      root,
      available: await isDirectory(root),
      directory: path.join(root, 'skills', 'nai-studio'),
      path: path.join(root, 'skills', 'nai-studio', 'SKILL.md'),
    };
  }
  /** @param {string} target */
  async function mcpLocation(target) {
    if (target !== 'antigravity') throw Error('Invalid MCP target');
    const { root, available } = await antigravityRoot();
    return {
      root,
      available,
      path: path.join(root, 'mcp_config.json'),
    };
  }
  /** @param {unknown} value */
  const isObjectRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  /** @param {unknown} actual @param {ReturnType<typeof mcpEntry>} expected */
  function mcpEntryEquals(actual, expected) {
    if (!isObjectRecord(actual)) return false;
    const record = /** @type {Record<string, unknown>} */ (actual);
    if (record.command !== expected.command) return false;
    if (!Array.isArray(record.args) || record.args.length !== expected.args.length) return false;
    if (record.args.some((arg, i) => arg !== expected.args[i])) return false;
    if (!isObjectRecord(record.env)) return false;
    const env = /** @type {Record<string, unknown>} */ (record.env);
    const expectedKeys = Object.keys(expected.env);
    return (
      Object.keys(env).length === expectedKeys.length &&
      expectedKeys.every(
        (key) => env[key] === expected.env[/** @type {keyof typeof expected.env} */ (key)],
      )
    );
  }
  /** @param {string} configPath */
  async function readMcpConfigFile(configPath) {
    let raw;
    try {
      raw = await fs.readFile(configPath, 'utf8');
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT')
        return { exists: false, data: /** @type {Record<string, unknown>} */ ({ mcpServers: {} }) };
      throw error;
    }
    if (!raw.trim())
      return { exists: true, data: /** @type {Record<string, unknown>} */ ({ mcpServers: {} }) };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw Error('Antigravity MCP 配置文件（mcp_config.json）格式无效，请检查 JSON 语法');
    }
    if (!isObjectRecord(parsed))
      throw Error('Antigravity MCP 配置文件（mcp_config.json）顶层必须是 JSON 对象');
    const data = /** @type {Record<string, unknown>} */ (parsed);
    if (data.mcpServers !== undefined && !isObjectRecord(data.mcpServers))
      throw Error('Antigravity MCP 配置文件中的 mcpServers 必须是对象');
    return { exists: true, data };
  }
  /** @param {string} target */
  async function mcpStatus(target) {
    const location = await mcpLocation(target);
    /** @type {import('../../src/shared/commands').AgentMcpState} */
    let state = 'unavailable';
    /** @type {string|undefined} */
    let errorMessage;
    if (location.available) {
      try {
        const { data } = await readMcpConfigFile(location.path);
        const servers = /** @type {Record<string, unknown>|undefined} */ (data.mcpServers);
        const entry = servers?.[mcpServerName];
        if (entry === undefined) {
          state = 'missing';
        } else {
          const runtimeReady = await exists(mcpScriptPath);
          state = runtimeReady && mcpEntryEquals(entry, mcpEntry()) ? 'installed' : 'outdated';
        }
      } catch (error) {
        state = 'outdated';
        errorMessage = error instanceof Error ? error.message : String(error);
      }
    }
    return {
      state,
      path: location.path,
      serverName: mcpServerName,
      ...(errorMessage ? { error: errorMessage } : {}),
    };
  }
  async function mcp() {
    return {
      antigravity: await mcpStatus('antigravity'),
    };
  }
  /** @param {string} target */
  async function hasConfiguredMcp(target) {
    const info = await mcpStatus(target);
    return (info.state === 'installed' || info.state === 'outdated') && !info.error;
  }
  /** @param {string} target @param {Buffer} bundled */
  async function skillStatus(target, bundled) {
    const location = await skillLocation(target);
    /** @type {import('../../src/shared/commands').AgentSkills['claude']['state']} */
    let state = 'unavailable';
    if (location.available) {
      try {
        state = (await fs.readFile(location.path)).equals(bundled) ? 'installed' : 'outdated';
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
        state = 'missing';
      }
    }
    return { state, path: location.path };
  }
  async function skills() {
    const bundled = await fs.readFile(skillPath);
    return {
      claude: await skillStatus('claude', bundled),
      codex: await skillStatus('codex', bundled),
      dsh: await skillStatus('dsh', bundled),
      antigravity: await skillStatus('antigravity', bundled),
    };
  }
  async function userPath() {
    if (platform !== 'win32' || options.testRoot) return process.env.PATH || '';
    try {
      const { stdout } = await execute(registryTool, ['query', 'HKCU\\Environment', '/v', 'Path'], {
        windowsHide: true,
      });
      return stdout.match(/Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i)?.[1] || '';
    } catch {
      return '';
    }
  }
  /** @param {string} value */
  const includesBin = (value) =>
    value
      .split(platform === 'win32' ? ';' : ':')
      .some(
        (p) => path.resolve(p.replace(/%USERPROFILE%/gi, home)).toLowerCase() === bin.toLowerCase(),
      );
  const status = async () => ({
    installed: await exists(command),
    path: command,
    onPath: includesBin(process.env.PATH || '') || includesBin(await userPath()),
    skillPath,
    platform,
    skills: await skills(),
    mcp: await mcp(),
  });
  async function appVersion() {
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(options.appRoot, 'package.json'), 'utf8'));
      return typeof pkg?.version === 'string' ? pkg.version : undefined;
    } catch {
      return undefined;
    }
  }
  async function sharedRuntimeFiles() {
    /** @type {Map<string, Buffer>} */
    const files = new Map();
    for (const file of [
      'agent/nai-studio.mjs',
      'agent/client.mjs',
      'agent/mcp.mjs',
      'agent/mcpServer.mjs',
      'agent/SKILL.md',
      'electron/commands/registry.js',
      'electron/commands/parameterValidation.js',
      'src/shared/params.ts',
      'src/shared/positions.ts',
      'electron/appProfile.js',
    ]) {
      files.set(
        path.join(runtime, file),
        await fs.readFile(file === 'agent/SKILL.md' ? skillPath : path.join(options.appRoot, file)),
      );
    }
    const version = await appVersion();
    files.set(
      path.join(runtime, 'package.json'),
      Buffer.from(JSON.stringify({ type: 'module', ...(version ? { version } : {}) })),
    );
    files.set(
      path.join(runtime, 'agent', 'launch.json'),
      Buffer.from(
        JSON.stringify({
          executable: options.executable,
          args: options.packaged ? [] : [options.appRoot],
          userData: options.defaultUserData || options.userData,
          ...(version ? { version } : {}),
        }),
      ),
    );
    return files;
  }
  async function runtimeFiles(includeCli = true) {
    const files = await sharedRuntimeFiles();
    if (includeCli) {
      for (const [name, text] of Object.entries(
        launcherScripts(
          options.executable,
          path.join(runtime, 'agent', 'nai-studio.mjs'),
          platform,
        ),
      )) {
        files.set(path.join(bin, name), Buffer.from(text));
      }
    }
    return files;
  }
  /** @param {Map<string, Buffer>} files */
  async function writeRuntime(files) {
    for (const [file, content] of files) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
    }
    if (files.has(path.join(bin, 'nai-studio')))
      await fs.chmod(path.join(bin, 'nai-studio'), 0o755);
  }
  /** @param {Map<string, Buffer>} files */
  async function filesOutdated(files) {
    for (const [file, content] of files) {
      if (
        !(await fs.readFile(file).then(
          (current) => current.equals(content),
          () => false,
        ))
      ) {
        return true;
      }
    }
    return false;
  }
  /** @param {string} target */
  async function writeMcpEntry(target) {
    const location = await mcpLocation(target);
    if (!location.available) throw Error(`${target} is unavailable`);
    const { data } = await readMcpConfigFile(location.path);
    const servers = /** @type {Record<string, unknown>} */ (
      isObjectRecord(data.mcpServers) ? { .../** @type {object} */ (data.mcpServers) } : {}
    );
    servers[mcpServerName] = mcpEntry();
    const next = { ...data, mcpServers: servers };
    await atomicWriteText(location.path, JSON.stringify(next, null, 2) + '\n');
  }
  return {
    status,
    skill: () => fs.readFile(skillPath, 'utf8'),
    skillPath,
    async install() {
      await writeRuntime(await runtimeFiles(true));
      let pathFailed = false;
      if (platform === 'win32' && !options.testRoot) {
        const previous = await userPath();
        if (!includesBin(previous)) {
          try {
            await writeWindowsPath(previous, bin);
          } catch {
            pathFailed = true;
          }
        }
      }
      return { ...(await status()), pathFailed };
    },
    async uninstall() {
      for (const name of ['nai-studio', 'nai-studio.cmd'])
        await fs.rm(path.join(bin, name), { force: true });
      if (!(await hasConfiguredMcp('antigravity'))) {
        await fs.rm(runtime, { recursive: true, force: true });
      }
      return status();
    },
    /** @param {string} target */
    async installSkill(target) {
      const location = await skillLocation(target);
      if (!location.available) throw Error(`${target} is unavailable`);
      await fs.mkdir(location.directory, { recursive: true });
      await fs.writeFile(location.path, await fs.readFile(skillPath));
      return { skills: await skills() };
    },
    /** @param {string} target */
    async uninstallSkill(target) {
      const location = await skillLocation(target);
      await fs.rm(location.directory, { recursive: true, force: true });
      return { skills: await skills() };
    },
    /** @param {string} target */
    async installMcp(target) {
      const location = await mcpLocation(target);
      if (!location.available) throw Error(`${target} is unavailable`);
      await writeRuntime(await sharedRuntimeFiles());
      await writeMcpEntry(target);
      return { mcp: await mcp() };
    },
    /** @param {string} target */
    async uninstallMcp(target) {
      const location = await mcpLocation(target);
      if (location.available) {
        const { exists: configExists, data } = await readMcpConfigFile(location.path);
        if (configExists && isObjectRecord(data.mcpServers)) {
          const servers = { .../** @type {Record<string, unknown>} */ (data.mcpServers) };
          if (Object.hasOwn(servers, mcpServerName)) {
            delete servers[mcpServerName];
            await atomicWriteText(
              location.path,
              JSON.stringify({ ...data, mcpServers: servers }, null, 2) + '\n',
            );
          }
        }
      }
      if (!(await exists(command))) {
        await fs.rm(runtime, { recursive: true, force: true });
      }
      return { mcp: await mcp() };
    },
    async mcpConfig() {
      await writeRuntime(await sharedRuntimeFiles());
      return JSON.stringify({ mcpServers: { [mcpServerName]: mcpEntry() } }, null, 2) + '\n';
    },
    async refresh() {
      try {
        // Recognize older Windows installs that only have the .cmd launcher.
        const hasCli = await exists(command);
        const mcpInfo = await mcpStatus('antigravity');
        const hasMcp =
          (mcpInfo.state === 'installed' || mcpInfo.state === 'outdated') && !mcpInfo.error;
        if (!hasCli && !hasMcp) return false;
        let updated = false;
        const files = await runtimeFiles(hasCli);
        if (await filesOutdated(files)) {
          await writeRuntime(files);
          updated = true;
        }
        if (hasMcp && mcpInfo.state === 'outdated') {
          await writeMcpEntry('antigravity');
          updated = true;
        }
        return updated;
      } catch (error) {
        console.warn('Agent runtime update failed', error);
        return false;
      }
    },
  };
}
