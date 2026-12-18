import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandRegistry } from '../electron/commands/registry.js';
import { parseAppProfile } from '../electron/appProfile.js';
import { MODEL_ORDER, NOISE_SCHEDULES, SAMPLERS } from '../src/shared/params.ts';
import { execute } from './client.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const SKILL_RESOURCE_URI = 'nai-studio://skill';
const ALLOWED_ERROR_CODES = new Set([
  'invalid_input',
  'not_found',
  'conflict',
  'forbidden',
  'app_busy',
  'needs_confirm',
  'branch_generating',
]);
const CATEGORIES = [
  'ArtistEra',
  'Subject',
  'Identity',
  'Body',
  'Clothing',
  'Action',
  'Environment',
  'Composition',
  'StyleQuality',
  'Unsorted',
];
const OMITTED_AGENT_FIELDS = {
  'generate.inpaint': new Set(['mask']),
  'workbench.open': new Set(['source']),
};

const COMMAND_DESCRIPTIONS = {
  help: '返回当前版本支持的全部 Agent 命令、输入字段与图片操作工作流说明。',
  'app.status': '查看本机 NovelAI Prompt Studio 版本、图片库数量、工作台标签页数量与整体修订号。',
  'image.read': '读取本地 NovelAI 图片的提示词、角色、参数与按块文档结构，不打开标签页。',
  'workbench.list': '列出工作台所有打开的标签页、修订号、修改状态与当前活动标签页。',
  'workbench.new': '新建空白作品标签页，可指定名称、尺寸与初始生成参数。',
  'workbench.open': '从本地文件路径（path）或图片库 ID（libraryId）在工作台打开图片或作品。',
  'workbench.get': '读取指定工作台标签页的完整草稿、提示词块、角色、参数、参考图与修订号。',
  'workbench.close': '关闭指定工作台标签页（带 expectedRevision 避免覆盖未读修改）。',
  'workbench.save-to-library': '将当前工作台标签页的提示词草稿存入图片库（不修改原始图片文件）。',
  'work.save': '将当前标签页的原图保存到图片库并建立作品记录。',
  'work.open': '按作品 ID 打开已有作品，可定位到指定版本与图片。',
  'work.open-from-image': '从指定图片另起或定位所属作品并打开。',
  'work.remove-original':
    '从当前作品移除原图（图库原图移入回收站，文件原图不删文件），返回 undo 令牌。',
  'work.restore-original': '通过 undo 令牌撤销移除原图操作。',
  'work.detach-images': '仅从指定作品移出共用图片（不移入回收站），返回 undo 令牌。',
  'work.restore-detached': '通过 undo 令牌恢复从作品移出的图片。',
  'prompt.set': '替换指定范围（如 base:prompt、base:undesired 或角色范围）的整段提示词文本。',
  'prompt.set-size': '设置工作台草稿的生成尺寸（自动取最近 64 倍数）。',
  'prompt.copy': '按软件复制规则生成整理后的提示词文本，不写入系统剪贴板。',
  'block.set-text': '修改指定范围与索引的提示词块文本。',
  'block.set-type': '将提示词块切换为 tags（Tag 块）或 paragraph（段落块）。',
  'block.random.insert': '向基础或角色正面提示词插入随机块（引用指定随机池）。',
  'block.random.update': '更新已有随机块的随机池、抽取数量、重复规则或权重范围。',
  'tag.add': '向指定 Tag 块添加 Tag（可用 before 指定插入位置）。',
  'tag.remove': '删除指定 Tag 块中对应 index 的 Tag。',
  'tag.set': '修改指定 Tag 的文字或权重（text / weight 至少提供一项）。',
  'character.add': '向工作台草稿添加一个角色提示词节。',
  'character.remove': '从工作台草稿移除指定 characterId 的角色。',
  'params.set': '修改模型、步数、引导强度、采样器、负面预设、角色位置等生成参数。',
  'reference.set-base': '为当前工作台草稿设置图生图底图及强度/噪声。',
  'reference.add-vibe': '从 Vibe 库、图库图片或本地文件添加 Vibe 参考。',
  'reference.add-precise': '从图库图片或本地文件添加精确参考（V4.5 / V5 支持）。',
  'reference.set-image': '为无图精确参考补上或更换参考图片。',
  'reference.set': '修改已有 Vibe 或精确参考的强度、信息提取、类型或保真度。',
  'reference.remove': '移除工作台草稿中指定 ID 的参考图。',
  'vibe.library': '列出本地 Vibe 库中已保存的 Vibe。',
  'vibe.rename': '重命名 Vibe 库中的指定 Vibe。',
  'vibe.delete': '将指定 Vibe 移入素材回收站（可恢复）。',
  'material.list': '列出本机素材库中的常用块、角色、整套提示词与随机池。',
  'material.save': '将工作台块、角色或整套提示词保存为本机素材。',
  'material.insert': '将本机素材插入到工作台草稿中。',
  'material.rename': '重命名指定素材。',
  'material.meta': '更新素材的标签、示例图片与封面。',
  'material.delete': '将指定素材移入素材回收站（可恢复）。',
  'material.trash.list': '查看素材回收站中的已删除素材和 Vibe。',
  'material.restore': '从素材回收站恢复指定 ID 的素材或 Vibe。',
  'material.pool.create': '创建新的随机池素材。',
  'material.pool.rename': '重命名随机池并同步打开的草稿引用。',
  'material.pool.delete': '将随机池移入素材回收站。',
  'material.pool.entry.add': '向随机池添加条目（可指定相对概率 chance）。',
  'material.pool.entry.update': '更新随机池条目的文字或相对概率。',
  'material.pool.entry.delete': '删除随机池中的指定条目。',
  'material.pool.replace': '按行整池替换随机池条目（忽略空行，概率重置为 1）。',
  'version.list': '列出当前标签页所属作品的全部版本、分支与图片记录。',
  'version.open': '在工作台切换到指定版本（及可选的图片）。',
  'version.delete': '将指定版本（及后代或仅该版本 only:true）移入回收站，多版需 confirmed:true。',
  'version.apply-random': '将所选版本图片实际抽取的随机块内容写回当前草稿。',
  'branch.create': '从指定版本及图片手动创建新分支（固定该图作为分支首个底图版本）并切换 HEAD 至该分支。',
  'branch.switch': '将标签页当前工作分支（HEAD）切换到指定分支并打开其最新版本。',
  'branch.rename': '重命名指定分支。',
  'branch.delete': '将非主线分支及后代移入回收站（有子分支时先返回 needs_confirm）。',
  'branch.restore': '通过 undo 令牌恢复已删除的分支或版本。',
  'library.search': '按关键词、Tag、模型、Vibe、收藏集与日期范围搜索图片库卡片。',
  'library.get': '读取图片库中指定图片 ID 的完整提示词、参数、作品归属与随机记录。',
  'library.import': '将本地图片导入图片库（不修改原图文件）。',
  'library.rename': '修改图片库中指定图片的显示名称。',
  'library.rename-many': '批量修改图片库中多张图片的显示名称。',
  'library.trash': '将指定图片移入图片库回收站（可恢复，不永久删除）。',
  'library.restore': '从图片库回收站恢复指定图片。',
  'library.nsfw.mark': '将图片库中的图片标记为 nsfw、safe 或 auto。',
  'collection.list': '列出全部手动收藏集与智能收藏集。',
  'collection.create': '新建手动收藏集或按筛选规则自动收录的智能收藏集。',
  'collection.update': '修改收藏集名称或智能收藏集筛选条件。',
  'collection.add': '将图片添加到指定普通收藏集。',
  'collection.remove': '将图片从指定普通收藏集移出。',
  'dictionary.lookup': '查询指定 Tag 列表的中文译文与分类。',
  'dictionary.list': '按关键词、分类或来源浏览本机翻译词典。',
  'dictionary.suggest': '根据输入联想内置词典与本地词典中的 Tag。',
  'dictionary.set': '修改单条 Tag 的中文译文或分类。',
  'dictionary.set-many': '批量修改多条 Tag 的中文译文或分类。',
  'image.grid': '生成带原图像素坐标网格的临时参考图，便于规划局部重绘区域。',
  'inpaint.get': '读取用户在软件中当前涂抹的局部重绘遮罩预览、裁剪图与范围。',
  'generate.estimate': '估算当前工作台草稿生成的尺寸与 Anlas 消耗。',
  'generate.start': '提交生成任务（默认进入待确认队列，等用户在软件中确认后才发出）。',
  'generate.queue': '将当前草稿生成任务加入队列（同样遵守确认与每日上限规则）。',
  'generate.status': '查询指定任务或当前全部未结束任务与最近已结束任务的状态。',
  'generate.estimate-op': '估算放大（upscale）、增强（enhance）或变体（variations）的尺寸与消耗。',
  'generate.upscale': '对指定版本图片发起放大任务（遵守确认规则）。',
  'generate.enhance': '对指定版本图片发起增强任务（遵守确认规则）。',
  'generate.variations': '以指定图片为底图发起变体生成任务（遵守确认规则）。',
  'generate.estimate-outpaint': '估算向四周扩图（outpaint）的尺寸、推荐模式与消耗。',
  'generate.outpaint': '使用当前草稿发起扩图任务（遵守确认规则）。',
  'generate.estimate-inpaint':
    '估算局部重绘消耗并生成预览图（shapes / maskPath / useCurrent 三选一）。',
  'generate.inpaint':
    '使用当前草稿发起局部重绘任务（shapes / maskPath / useCurrent 三选一，遵守确认规则）。',
  'generate.estimate-director': '估算导演工具（去背景、线稿、草图、上色、换表情、去杂物）的消耗。',
  'generate.director': '发起导演工具任务（遵守确认规则）。',
  'generate.pause': '暂停生成队列（需用户在「设置 → Agent」开启「允许 Agent 管理队列」）。',
  'generate.resume': '继续已暂停的生成队列（需开启队列管理权限且征得用户同意）。',
  'generate.cancel': '取消排队中、待确认或失败的任务（需开启队列管理权限）。',
  'generate.stop': '停止正在生成的任务，当前张完成后停止（需开启队列管理权限）。',
  'usage.summary': '按 today / week / month 查看 Anlas 消耗与生成张数汇总。',
  'usage.daily': '查看最近 N 天每天的 Anlas 消耗与生成张数明细。',
};

const FILTERS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    query: { type: 'string' },
    nsfw: { type: 'string', enum: ['any', 'nsfw', 'safe'] },
    includeTags: { type: 'array', items: { type: 'string', minLength: 1 } },
    excludeTags: { type: 'array', items: { type: 'string', minLength: 1 } },
    tagMatch: { type: 'string', enum: ['all', 'any'] },
    models: { type: 'array', items: { type: 'string', minLength: 1 } },
    vibes: { type: 'array', items: { type: 'string', minLength: 1 } },
    datePreset: { type: 'string', enum: ['all', 'today', '7d', '30d', '90d', 'year', 'custom'] },
    dateFrom: { type: 'string' },
    dateTo: { type: 'string' },
  },
};

const GENERATION_PATCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    model: { type: 'string', enum: MODEL_ORDER },
    effort: { anyOf: [{ type: 'string', enum: ['High', 'Medium'] }, { type: 'null' }] },
    steps: { type: 'integer', minimum: 1, maximum: 50 },
    scale: { type: 'number', minimum: 0, maximum: 10 },
    rescale: { anyOf: [{ type: 'number', minimum: 0, maximum: 1 }, { type: 'null' }] },
    sampler: { type: 'string', enum: SAMPLERS.map((s) => s.id) },
    noise: { anyOf: [{ type: 'string', enum: NOISE_SCHEDULES }, { type: 'null' }] },
    quality: { type: 'string', enum: ['None', 'Standard', 'Light'] },
    uc: { type: 'string', enum: ['Heavy', 'Light', 'Furry Focus', 'Human Focus', 'None'] },
    aiPositions: { type: 'boolean' },
    positions: {
      type: 'object',
      description: '角色 ID 到坐标 {x, y}（0–1）或 5×5 格号（如 "B4"）的映射',
      additionalProperties: {
        anyOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              x: { type: 'number', minimum: 0, maximum: 1 },
              y: { type: 'number', minimum: 0, maximum: 1 },
            },
            required: ['x', 'y'],
          },
          { type: 'string' },
        ],
      },
    },
  },
};

export function mcpToolName(commandName) {
  return commandName.replace(/[.-]/g, '_');
}

export function fieldSchema(type) {
  switch (type) {
    case 'string':
      return { type: 'string', minLength: 1 };
    case 'text':
      return { type: 'string' };
    case 'integer':
      return { type: 'integer', minimum: 0 };
    case 'number':
      return { type: 'number' };
    case 'unit':
      return { type: 'number', minimum: 0, maximum: 1 };
    case 'boolean':
      return { type: 'boolean' };
    case 'strings':
      return { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 };
    case 'stringList':
      return { type: 'array', items: { type: 'string', minLength: 1 } };
    case 'labels':
      return { type: 'array', items: { type: 'string' } };
    case 'nullableId':
      return { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] };
    case 'array':
      return {
        type: 'array',
        description:
          '形状数组：rect ({type:"rect",x,y,width,height})、ellipse ({type:"ellipse",cx,cy,rx,ry}) 或 polygon ({type:"polygon",points:[[x,y],...]})',
        items: { type: 'object' },
      };
    case 'inpaintRect':
      return {
        type: 'object',
        additionalProperties: false,
        properties: {
          x: { type: 'integer', minimum: 0 },
          y: { type: 'integer', minimum: 0 },
          width: { type: 'integer', minimum: 64 },
          height: { type: 'integer', minimum: 64 },
        },
        required: ['x', 'y', 'width', 'height'],
      };
    case 'outpaintEdges':
      return {
        type: 'object',
        additionalProperties: false,
        description: '四边扩展像素（均为 64 的非负整数倍，且至少一边大于 0）',
        properties: {
          left: { type: 'integer', minimum: 0 },
          right: { type: 'integer', minimum: 0 },
          top: { type: 'integer', minimum: 0 },
          bottom: { type: 'integer', minimum: 0 },
        },
        required: ['left', 'right', 'top', 'bottom'],
      };
    case 'enhanceScale':
      return {
        anyOf: [
          { type: 'number', enum: [1, 1.5, 2] },
          { type: 'string', enum: ['max'] },
        ],
        description: '放大倍率：1、1.5、2 或 "max"',
      };
    case 'filters':
      return FILTERS_SCHEMA;
    case 'generationPatch':
      return GENERATION_PATCH_SCHEMA;
    case 'collectionInput':
      return {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          kind: { type: 'string', enum: ['manual', 'smart'] },
          filters: FILTERS_SCHEMA,
        },
        required: ['name'],
      };
    case 'collectionPatch':
      return {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          filters: FILTERS_SCHEMA,
        },
      };
    case 'renames':
      return {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', minLength: 1 },
            name: { type: 'string' },
            has_custom_name: { type: 'boolean' },
          },
          required: ['id', 'name'],
        },
      };
    case 'dictionaryEntries':
      return {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            tag: { type: 'string', minLength: 1 },
            translation: { type: 'string' },
            category: { type: 'string', enum: CATEGORIES },
          },
          required: ['tag'],
        },
      };
    default:
      if (type.includes('|')) return { type: 'string', enum: type.split('|') };
      return { type: 'string' };
  }
}

export function buildTools() {
  const tools = [
    {
      name: 'help',
      description: `[help] ${COMMAND_DESCRIPTIONS.help}`,
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
  ];
  for (const [commandName, def] of Object.entries(commandRegistry)) {
    if (def.uiOnly) continue;
    const omitted = OMITTED_AGENT_FIELDS[commandName];
    const properties = {};
    for (const [field, type] of Object.entries(def.fields)) {
      if (omitted?.has(field)) continue;
      properties[field] = fieldSchema(type);
    }
    const required = (def.required || []).filter((field) => !omitted?.has(field));
    const description = COMMAND_DESCRIPTIONS[commandName]
      ? `[${commandName}] ${COMMAND_DESCRIPTIONS[commandName]}`
      : `[${commandName}] 执行 NovelAI Prompt Studio 的 ${commandName} 命令。`;
    const readOnly = !def.mutation && !def.agentGate;
    const destructive = /(?:delete|trash|remove|cancel|stop)/.test(commandName);
    const openWorld =
      commandName.startsWith('generate.') &&
      !commandName.includes('estimate') &&
      commandName !== 'generate.status';
    tools.push({
      name: mcpToolName(commandName),
      description,
      inputSchema: {
        type: 'object',
        properties,
        ...(required.length ? { required } : {}),
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: readOnly,
        destructiveHint: destructive,
        idempotentHint: readOnly,
        openWorldHint: openWorld,
      },
    });
  }
  return tools;
}

function buildCommandLookup() {
  const map = new Map([['help', 'help']]);
  for (const [commandName, def] of Object.entries(commandRegistry)) {
    if (def.uiOnly) continue;
    map.set(mcpToolName(commandName), commandName);
    map.set(commandName, commandName);
  }
  return map;
}

export function parseMcpArgs(argv = process.argv.slice(2)) {
  let profile = process.env.NAI_STUDIO_PROFILE || 'default';
  const args = [...argv];
  while (args.length) {
    const flag = args.shift();
    if (flag === '--profile') {
      const value = args.shift();
      if (!value) throw Error('--profile 缺少值');
      profile = value;
      continue;
    }
    if (flag.startsWith('--profile=')) {
      profile = flag.slice(10);
      continue;
    }
    throw Error(`不支持的参数：${flag}`);
  }
  return { profile: parseAppProfile([`--profile=${profile}`]) };
}

async function readVersion() {
  for (const candidate of [
    path.resolve(directory, '..', 'package.json'),
    path.join(directory, 'launch.json'),
  ]) {
    try {
      const data = JSON.parse(await fs.readFile(candidate, 'utf8'));
      if (typeof data?.version === 'string' && data.version.trim()) return data.version.trim();
    } catch {
      // ignore missing metadata
    }
  }
  return '0.0.0';
}

function formatError(error) {
  const code = error?.code && ALLOWED_ERROR_CODES.has(error.code) ? error.code : 'invalid_input';
  return {
    ok: false,
    error: {
      code,
      message: error instanceof Error ? error.message : String(error),
      ...(error?.details ? { details: error.details } : {}),
    },
  };
}

export function createMcpServer(options = {}) {
  const profile = parseAppProfile([`--profile=${options.profile || 'default'}`]);
  const runCommand = options.execute || ((name, input, p) => execute(name, input, p));
  const skillPath = options.skillPath || path.join(directory, 'SKILL.md');
  const tools = buildTools();
  const lookup = buildCommandLookup();
  let versionPromise =
    typeof options.version === 'string' ? Promise.resolve(options.version) : readVersion();

  async function handleRequest(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }
    const { id, method, params } = message;
    const isNotification = id === undefined;
    if (typeof method !== 'string') {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    if (isNotification) return null;

    if (method === 'initialize') {
      const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
          },
          serverInfo: {
            name: 'nai-studio',
            version: await versionPromise,
          },
          instructions:
            '连接本机 NovelAI Prompt Studio 的 MCP 服务。先调用 app_status 确认状态，编辑工作台草稿前先通过 workbench_list 与 workbench_get 读取修订号（expectedRevision），生成与修图前先估算费用并遵守软件待确认规则。完整用法可读取资源 nai-studio://skill 或调用 help 工具。',
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools } };
    }

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name : '';
      const rawArgs = params?.arguments === undefined ? {} : params.arguments;
      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing tool name' },
        };
      }
      if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Tool arguments must be an object' },
        };
      }
      const commandName = lookup.get(toolName) || toolName;
      try {
        const result = await runCommand(commandName, rawArgs, profile);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            isError: !result?.ok,
          },
        };
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(formatError(error)) }],
            isError: true,
          },
        };
      }
    }

    if (method === 'resources/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: SKILL_RESOURCE_URI,
              name: 'nai-studio-skill',
              description:
                'NovelAI Prompt Studio Agent 技能指南（读写顺序、修订号、能力边界与完整工作流）',
              mimeType: 'text/markdown',
            },
          ],
        },
      };
    }

    if (method === 'resources/read') {
      const uri = typeof params?.uri === 'string' ? params.uri : '';
      if (uri !== SKILL_RESOURCE_URI) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `Resource not found: ${uri}` },
        };
      }
      try {
        const text = await fs.readFile(skillPath, 'utf8');
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri: SKILL_RESOURCE_URI, mimeType: 'text/markdown', text }],
          },
        };
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  return { handleRequest, tools };
}

export function startStdioServer(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const server = createMcpServer(options);
  let buffer = '';
  let queue = Promise.resolve();
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const write = (payload) => {
    output.write(JSON.stringify(payload) + '\n');
  };
  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    queue = queue.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        write({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        });
        return;
      }
      try {
        const response = await server.handleRequest(parsed);
        if (response) write(response);
      } catch (error) {
        if (parsed && typeof parsed === 'object' && parsed.id !== undefined) {
          write({
            jsonrpc: '2.0',
            id: parsed.id,
            error: {
              code: -32603,
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }
      }
    });
  };

  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      processLine(line);
    }
  });
  input.on('end', () => {
    if (buffer.trim()) {
      const tail = buffer;
      buffer = '';
      processLine(tail);
    }
    void queue.finally(resolveDone);
  });
  input.on('error', () => {
    void queue.finally(resolveDone);
  });

  return { server, done };
}
