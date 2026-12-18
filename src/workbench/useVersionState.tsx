import { useEffect, useMemo, useRef, useState } from 'react';
import { useAsk } from '../kit/dialog';
import { type MenuEntry } from '../kit/menu';
import { ms } from '../kit/motion';
import { useResizable } from '../kit/resize';
import { useNotifications } from '../kit/toast';
import { errorCode, errorDetails, invokeUI } from '../lib/commands';
import { versionDiff } from '../lib/versionDiff';
import { createVersionDifferenceCache } from '../lib/versionDifferenceCache';
import { useVersionList, versionLists } from '../state/versions';
import type { CommandTab } from '../shared/commands';
import type { GenerationJob, ImageOperation, WorkOrigin, WorkVersion } from '../shared/generation';
import { useSharedTrash } from '../shell/SharedTrash';
import { useGenerationSelector } from '../state/generation';
import { originGone, originMenu, trashImage } from './original';
import { openCompare } from './Compare';
import { openPick } from './Pick';
import { applyRedrawPrompt, isRedraw, promptOf, seedVersionMedia } from './versionHelpers';
import { applyRandom } from './RandomBlock';
import { nsfwMenu } from '../kit/blur';
import { imageFileMenu } from '../kit/imageFiles';
import {
  ancestorFolderIds,
  createVersionTree,
  listBranches,
  type VersionFilterMode,
} from '../lib/versionTree';
import type { BlurImage } from '../kit/blur';

function opMergeKey(op?: ImageOperation): string | null {
  if (!op || !op.sourceProjectId) return null;
  if (op.kind === 'director' && op.tool) return `director:${op.tool}:${op.sourceProjectId}`;
  if (['upscale', 'enhance', 'variations'].includes(op.kind))
    return `${op.kind}:${op.sourceProjectId}`;
  return null;
}

/** 悬停在缩略图上：看大图（11-01）。path 不给时按 id 读原图 */
export type PeekImage = {
  id: string;
  path?: string;
  image?: BlurImage;
  label: string;
  /** 抽到了什么、是哪种变体 */
  tip?: string;
  /** 卡片贴在版本栏右边、顶边对齐这张缩略图 */
  at: [number, number];
};
export type PeekState = {
  key: string;
  v: WorkVersion;
  title: string;
  against: string;
  img?: PeekImage;
};
export type PeekStore = {
  get: () => PeekState | null;
  set: (next: PeekState | null) => void;
  subscribe: (listener: () => void) => () => void;
};
function createPeekStore(): PeekStore {
  let current: PeekState | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next) => {
      if (current === next) return;
      if (
        current &&
        next &&
        current.key === next.key &&
        current.title === next.title &&
        current.against === next.against &&
        current.v === next.v &&
        current.img?.id === next.img?.id &&
        current.img?.at[0] === next.img?.at[0] &&
        current.img?.at[1] === next.img?.at[1]
      )
        return;
      current = next;
      for (const fn of listeners) fn();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
function sameTabJobs(a: GenerationJob[], b: GenerationJob[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i],
      y = b[i];
    if (
      x !== y &&
      (x.id !== y.id ||
        x.state !== y.state ||
        x.completed !== y.completed ||
        x.count !== y.count ||
        x.progress !== y.progress ||
        x.deferred !== y.deferred ||
        x.versionId !== y.versionId ||
        x.parentId !== y.parentId ||
        x.branchId !== y.branchId ||
        x.summary !== y.summary)
    )
      return false;
  }
  return true;
}
// 每一版的缩略图收没收起来，按版本记住（11-01）
const FOLD_KEY = 'nps:version-folded';
// 目录树里每个分支目录夹的折叠状态，按目录起点版本记住
const FOLDER_FOLD_KEY = 'nps:version-tree-collapsed';
const readIdSet = (key: string) => {
  try {
    return new Set<string>(JSON.parse(localStorage.getItem(key) || '[]'));
  } catch {
    return new Set<string>();
  }
};
const writeIdSet = (key: string, next: Set<string>) => {
  try {
    localStorage.setItem(key, JSON.stringify([...next].slice(-2000)));
  } catch {
    // 存不了就只在这次打开时有效
  }
};
type Loaded = {
  tab: string;
  versions: WorkVersion[];
  origin: WorkOrigin | null;
  derived: { workId: string; source: WorkOrigin }[];
};
const differenceCaches = new Map<
  string,
  ReturnType<typeof createVersionDifferenceCache<ReturnType<typeof versionDiff>>>
>();
function differencesFor(tab: string, versions: WorkVersion[]) {
  const cache = differenceCaches.get(tab) || createVersionDifferenceCache(versionDiff);
  differenceCaches.delete(tab);
  differenceCaches.set(tab, cache);
  if (differenceCaches.size > 64) differenceCaches.delete(differenceCaches.keys().next().value!);
  return cache.update(versions, promptOf);
}
export function useVersionState({
  tab,
  before,
}: {
  tab: CommandTab;
  before?: () => Promise<void>;
}) {
  const jobs = useGenerationSelector((s) => s.jobs.filter((j) => j.tabId === tab.id), sameTabJobs);
  const notify = useNotifications();
  const [dialog, ask] = useAsk();
  const [sharedDialog, askShared] = useSharedTrash();
  const col = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const rz = useResizable(col, {
    key: 'versions',
    edge: 'right',
    min: () => ms('--versions-w'),
    max: () => ms('--popover-w-wide'),
    def: () => ms('--versions-w'),
    storage: 'nps.versions-width',
    label: '版本栏宽度',
  });
  const fetched = useVersionList(tab, true, before);
  const previous = useRef<Loaded>({
    tab: '',
    versions: [],
    origin: null,
    derived: [],
  });
  // 切到没看过的标签页、还没读到之前，先照旧显示，但不拿上一个标签页的版本算"未生成"
  const loaded = fetched ? { ...fetched, tab: tab.id } : previous.current;
  useEffect(() => {
    if (fetched) previous.current = { ...fetched, tab: tab.id };
  }, [fetched, tab.id]);
  const { versions, origin, derived } = loaded;
  useMemo(() => {
    seedVersionMedia(versions);
  }, [versions]);
  const stale = loaded.tab !== tab.id;
  const [open, setOpen] = useState<string[]>([]);
  const [filterMode, setFilterMode] = useState<VersionFilterMode>('all');
  const [refresh, setRefresh] = useState(0);
  const peekStoreRef = useRef<PeekStore | null>(null);
  if (!peekStoreRef.current) peekStoreRef.current = createPeekStore();
  const peekStore = peekStoreRef.current;
  const [folded, setFolded] = useState(() => readIdSet(FOLD_KEY));
  const saveFolded = (next: Set<string>) => {
    setFolded(next);
    writeIdSet(FOLD_KEY, next);
  };
  const toggleFold = (id: string) => {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    saveFolded(next);
  };
  const [collapsedFolders, setCollapsedFolders] = useState(() => readIdSet(FOLDER_FOLD_KEY));
  const saveCollapsedFolders = (next: Set<string>) => {
    setCollapsedFolders(next);
    writeIdSet(FOLDER_FOLD_KEY, next);
  };
  const toggleFolder = (folderId: string) => {
    const next = new Set(collapsedFolders);
    if (!next.delete(folderId)) next.add(folderId);
    saveCollapsedFolders(next);
  };
  const [menu, setMenu] = useState<{ at: [number, number]; items: MenuEntry[] } | null>(null);
  const [rename, setRename] = useState<{ v: WorkVersion; anchor: string; text: string } | null>(
    null,
  );
  const [branchCreate, setBranchCreate] = useState<{
    version: WorkVersion;
    imageId?: string;
    name: string;
  } | null>(null);
  const peekTimer = useRef(0);
  const refreshed = useRef(refresh);
  useEffect(() => {
    if (refreshed.current === refresh) return;
    refreshed.current = refresh;
    versionLists.invalidate(tab.id);
  }, [tab.id, refresh]);
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  const current = versions.find((v) => v.id === tab.versionId) || versions[0];
  const tree = useMemo(() => createVersionTree(versions), [versions]);
  const activeBranchId = tab.activeBranchId || current?.branchId || versions[0]?.branchId;
  const branches = useMemo(
    () => listBranches(versions, tree, activeBranchId),
    [versions, tree, activeBranchId],
  );
  const activeBranch = branches.find((b) => b.isHead) || branches[0];
  const nextBranchNumber = Math.max(0, ...versions.map((x) => x.branchNumber)) + 1;
  const prevCurrentRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const nextId = current?.id;
    if (!nextId || prevCurrentRef.current === nextId) return;
    prevCurrentRef.current = nextId;
    const needed = ancestorFolderIds(versions, tree, nextId);
    if (!needed.length) return;
    setCollapsedFolders((prev) => {
      if (!needed.some((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      for (const id of needed) next.delete(id);
      writeIdSet(FOLDER_FOLD_KEY, next);
      return next;
    });
  }, [current?.id, versions, tree]);
  const kids = (id: string) => tree.children.get(id) || [];
  const subtree = (v: WorkVersion) => tree.descendants.get(v.id) || [v];
  const lastInSubtree = (v: WorkVersion) => tree.last.get(v.id) ?? -1;
  const byId = (id: string | null) => tree.byId.get(id || '');
  const busyTree = useMemo(() => {
    const busy = new Set<string>();
    for (const job of jobs) {
      if (!['generating', 'queued'].includes(job.state)) continue;
      for (const start of [job.versionId, job.parentId]) {
        let id: string | null | undefined = start;
        while (id && !busy.has(id)) {
          busy.add(id);
          id = tree.byId.get(id)?.parentId;
        }
      }
    }
    return busy;
  }, [tree, jobs]);
  // 原图移入回收站或从作品里去掉以后，第一行是"起点"（1.5.1）；分支首个固定底图是"分支底图"
  const name = (v: WorkVersion) =>
    v.isStart || originGone(v)
      ? v.isBranchBase
        ? '分支起点'
        : '起点'
      : v.isBranchBase
        ? '分支底图'
        : v.parentId
          ? `第 ${v.number} 版`
          : '原图';
  // 局部重绘那一版和上一版比的是这次重绘用的提示词（promptOf）
  const differences = useMemo(() => differencesFor(loaded.tab, versions), [loaded.tab, versions]);
  const leaving = useRef(new WeakMap<WorkVersion, ReturnType<typeof versionDiff>>());
  const delta = (v: WorkVersion) => {
    const result =
      differences.get(v.id) ||
      leaving.current.get(v) ||
      versionDiff(byId(v.parentId)?.project || v.project, promptOf(v));
    leaving.current.set(v, result);
    return result;
  };
  const go = async (v: WorkVersion, imageId?: string) => {
    try {
      await before?.();
      await invokeUI('version.open', { tabId: tab.id, versionId: v.id, imageId });
    } catch (e) {
      notify({ text: (e as Error).message, tone: 'error' });
    }
  };
  const expandBranchPath = (targetVersionId?: string) => {
    const needed = ancestorFolderIds(versions, tree, targetVersionId);
    if (!needed.length) return;
    setCollapsedFolders((prev) => {
      if (!needed.some((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      for (const id of needed) next.delete(id);
      writeIdSet(FOLDER_FOLD_KEY, next);
      return next;
    });
  };
  const switchBranch = async (branchId: string) => {
    const target = branches.find((b) => b.branchId === branchId);
    try {
      await before?.();
      await invokeUI('branch.switch', { tabId: tab.id, branchId });
      if (target) expandBranchPath(target.versions[0]?.id);
      if (target && target.branchId !== activeBranch?.branchId) {
        notify({ text: `已切换到分支「${target.branchName}」`, tone: 'success' });
      }
    } catch (e) {
      notify({ text: (e as Error).message, tone: 'error' });
    }
  };
  const resolveImageForBranch = (v: WorkVersion, explicitImageId?: string) => {
    if (explicitImageId) return explicitImageId;
    if (v.id === current?.id && tab.versionImageId) {
      const live =
        v.images.some((i) => i.projectId === tab.versionImageId && !i.deleted) ||
        ((!v.parentId || v.isBranchBase) && v.project.id === tab.versionImageId && !originGone(v));
      if (live) return tab.versionImageId;
    }
    return (
      v.images.find((i) => !i.deleted)?.projectId ||
      ((!v.parentId || v.isBranchBase) && !v.isStart && !originGone(v) ? v.project.id : undefined)
    );
  };
  const openCreateBranch = (v: WorkVersion, imageId?: string) => {
    setBranchCreate({
      version: v,
      imageId: resolveImageForBranch(v, imageId),
      name: '',
    });
  };
  const submitCreateBranch = async () => {
    if (!branchCreate) return;
    const { version, imageId, name: branchName } = branchCreate;
    setBranchCreate(null);
    try {
      await before?.();
      const result = await invokeUI('branch.create', {
        tabId: tab.id,
        versionId: version.id,
        ...(imageId ? { imageId } : {}),
        ...(branchName.trim() ? { name: branchName.trim() } : {}),
      });
      setRefresh((n) => n + 1);
      notify({
        text: `已创建并切换到分支「${result.branch.name}」`,
        tone: 'success',
      });
    } catch (e) {
      notify({ text: (e as Error).message, tone: 'error' });
    }
  };
  useEffect(() => {
    const onCreateEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tabId?: string; versionId?: string; imageId?: string }>)
        .detail;
      if (!detail || detail.tabId !== tab.id) return;
      const target = (detail.versionId ? tree.byId.get(detail.versionId) : null) || current;
      if (target) openCreateBranch(target, detail.imageId);
    };
    window.addEventListener('nps:create-branch', onCreateEvent);
    return () => window.removeEventListener('nps:create-branch', onCreateEvent);
  }, [tab.id, tree, current, tab.versionImageId]);
  const hover = (key: string, v: WorkVersion, title: string) => {
    clearTimeout(peekTimer.current);
    const against = byId(v.parentId) ? name(byId(v.parentId)!) : name(v);
    if (peekStore.get()) return peekStore.set({ key, v, title, against });
    peekTimer.current = window.setTimeout(() => peekStore.set({ key, v, title, against }), 400);
  };
  /** 停在缩略图上：看大图。比版本对比快一点；已经有卡片开着时立刻换 */
  const hoverImg = (key: string, v: WorkVersion, img: PeekImage) => {
    clearTimeout(peekTimer.current);
    const against = byId(v.parentId) ? name(byId(v.parentId)!) : name(v);
    const next = { key, v, title: img.label, against, img };
    if (peekStore.get()) return peekStore.set(next);
    peekTimer.current = window.setTimeout(() => peekStore.set(next), 250);
  };
  const unhover = () => {
    clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => peekStore.set(null), 120);
  };
  const peekProps = (key: string, v: WorkVersion | null, title: string) =>
    v?.parentId
      ? {
          'data-peek': key,
          onPointerEnter: () => hover(key, v, title),
          onPointerLeave: unhover,
          onFocus: () => hover(key, v, title),
          onBlur: unhover,
        }
      : {};
  // 删除分支（2.23）：从这条分支分出来的那一版起整棵子树，图进回收站；下面还有分支时先确认，通知里可以撤销
  const branchTree = (v: WorkVersion) => {
    const first = versions.find(
      (x) => x.branchId === v.branchId && byId(x.parentId)?.branchId !== v.branchId,
    );
    return new Set(first ? subtree(first).map((x) => x.id) : []);
  };
  const branchBusy = (v: WorkVersion) => {
    const branchSet = branchTree(v);
    return jobs.some(
      (j) =>
        ['generating', 'queued'].includes(j.state) &&
        (branchSet.has(j.versionId || '') || branchSet.has(j.parentId || '')),
    );
  };
  // 删除分支 / 删除这一版（2.23）：都是删掉一棵子树，图进回收站；不止一版时先确认，通知里可以撤销。
  // 只删这一版（1.5.2）：后面的版本接到它的上一版下面，只删一版所以不确认
  const remove = async (kind: 'branch' | 'version' | 'only', v: WorkVersion) => {
    const label = kind === 'branch' ? v.branchName || `分支 ${v.branchNumber}` : name(v);
    // 名字以数字或英文结尾时和后面的汉字隔一个空格（"分支 2 下面"）
    const sp = /[!-~]$/.test(label) ? ' ' : '';
    const run = (confirmed?: boolean) =>
      kind === 'branch'
        ? invokeUI('branch.delete', { branchId: v.branchId, ...(confirmed ? { confirmed } : {}) })
        : invokeUI('version.delete', {
            versionId: v.id,
            ...(kind === 'only' ? { only: true } : {}),
            ...(confirmed ? { confirmed } : {}),
          });
    let r: Awaited<ReturnType<typeof run>>;
    try {
      await before?.();
      try {
        r = await run();
      } catch (e) {
        if (errorCode(e) !== 'needs_confirm') throw e;
        const d = errorDetails<{ branches: number; versions: number; images: number }>(e);
        const body = !d
          ? `${label}${sp}之后还有其他版本，将一并删除`
          : kind === 'branch'
            ? `${label}${sp}下还有 ${Math.max(1, d.branches - 1)} 个分支，将一并删除。共 ${d.versions} 版，${d.images} 张图片将移入回收站`
            : `${label}${sp}之后还有 ${d.versions - 1} 版${d.branches ? `（含 ${d.branches} 个分支）` : ''}，将一并删除。共 ${d.versions} 版，${d.images} 张图片将移入回收站`;
        if (!(await ask({ title: `删除${label}？`, body, ok: '删除', danger: true }))) return;
        r = await run(true);
      }
    } catch (e) {
      notify({
        text:
          errorCode(e) === 'branch_generating'
            ? kind === 'branch'
              ? '此分支正在生成'
              : '此版本或之后的版本正在生成'
            : `删除失败：${(e as Error).message}`,
        tone: 'error',
      });
      return;
    }
    const { undo } = r;
    const what =
      kind === 'branch'
        ? `${label}：${r.versions} 版`
        : kind === 'only'
          ? label
          : `${label}${r.versions > 1 ? `及之后的 ${r.versions - 1} 版` : ''}`;
    notify({
      text: `已删除${what}${r.images ? `，${r.images} 张图片已移入回收站` : ''}${kind === 'only' && byId(v.parentId) ? `，之后的版本已接到${name(byId(v.parentId)!)}之下` : ''}${r.cancelledJobs ? `，已取消 ${r.cancelledJobs} 个待确认的 Agent 生成` : ''}`,
      action: {
        label: '撤销',
        onClick: () =>
          void invokeUI('branch.restore', { undo }).catch((e) =>
            notify({ text: `撤销失败：${(e as Error).message}`, tone: 'error' }),
          ),
      },
    });
  };
  const treeBusy = (v: WorkVersion) => busyTree.has(v.id);
  const ownBusy = (v: WorkVersion) =>
    jobs.some(
      (j) =>
        ['generating', 'queued'].includes(j.state) && (j.versionId === v.id || j.parentId === v.id),
    );
  // row：版本行上的菜单多一项"从此版本新建分支"和"删除这一版"（原图、起点和分支底图不可单删）；分叉行和分支名提供切换与删除分支
  const renameMenu = (
    v: WorkVersion,
    anchor: string,
    fork?: boolean,
    row?: boolean,
  ): MenuEntry[] => [
    ...(fork || v.branchId !== activeBranch?.branchId
      ? [
          {
            label: '切换到此分支',
            icon: 'git-branch-line',
            onSelect: () => void switchBranch(v.branchId),
          },
          'sep' as const,
        ]
      : []),
    ...(row
      ? [
          {
            label: '从此版本新建分支…',
            icon: 'git-branch-line',
            onSelect: () => openCreateBranch(v),
          },
          'sep' as const,
        ]
      : []),
    // 挑图（1.8.6，2.47）：一版有 2 张以上时
    ...(row && v.parentId && !v.isBranchBase && v.images.filter((i) => !i.deleted).length > 1
      ? [
          {
            label: '挑图…',
            icon: 'checkbox-multiple-line',
            onSelect: () => openPick(tab.id, v.id),
          },
          'sep' as const,
        ]
      : []),
    // 局部重绘那一版：把这次重绘用的提示词放回草稿，在它的基础上再重绘
    ...(row && isRedraw(v)
      ? [
          {
            label: '使用此次重绘的提示词',
            onSelect: () => void applyRedrawPrompt({ tabId: tab.id, version: v, before, notify }),
          },
          'sep' as const,
        ]
      : []),
    { label: '重命名分支…', onSelect: () => setRename({ v, anchor, text: v.branchName }) },
    ...(row && v.parentId && !v.isBranchBase
      ? [
          'sep' as const,
          // 后面还有版本时：只删这一版，后面的接到上一版下面
          ...(subtree(v).length > 1
            ? [
                {
                  label: '仅删除此版本',
                  danger: true,
                  disabled: ownBusy(v) ? '此版本正在生成' : false,
                  onSelect: () => void remove('only', v),
                },
              ]
            : []),
          {
            label:
              subtree(v).length > 1
                ? `删除此版本及之后的 ${subtree(v).length - 1} 版`
                : '删除此版本',
            danger: true,
            disabled: treeBusy(v) ? '此版本或之后的版本正在生成' : false,
            onSelect: () => void remove('version', v),
          },
        ]
      : []),
    ...(v.branchNumber
      ? [
          ...(row && v.parentId && !v.isBranchBase ? [] : ['sep' as const]),
          {
            label: '删除分支',
            danger: true,
            disabled: branchBusy(v) ? '此分支正在生成' : false,
            onSelect: () => void remove('branch', v),
          },
        ]
      : []),
  ];
  const ctx = (items: () => MenuEntry[]) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    clearTimeout(peekTimer.current);
    peekStore.set(null);
    setMenu({ at: [e.clientX, e.clientY], items: items() });
  };
  // 舞台上现在这张：右键别的缩略图可以和它对比（1.8.1）
  const stageImage = tab.versionImageId || current?.project.id;
  const thumbMenu = (v: WorkVersion, imageId: string, trash = true): MenuEntry[] => [
    // 最上面是和舞台、图片库一样的复制图片、另存为、在文件夹中显示；这一版自己的图（原图可能不在图片库里）按路径
    ...imageFileMenu(
      imageId === v.project.id
        ? { path: v.project.image_path, name: v.project.name }
        : { id: imageId },
      notify,
    ),
    'sep' as const,
    ...(current && stageImage && imageId !== stageImage
      ? [
          {
            label: '与当前图片对比',
            icon: 'contrast-2-line',
            onSelect: () =>
              openCompare(
                tab.id,
                { versionId: current.id, imageId: stageImage },
                { versionId: v.id, imageId },
              ),
          },
          'sep' as const,
        ]
      : []),
    // 图片模糊（1.8.3，2.37）：版本里的图只有 ID，不知道现在的状态时三项都给
    ...nsfwMenu([imageId], imageId === v.project.id ? v.project.nsfw : undefined, (text) =>
      notify({ text, tone: 'error' }),
    ),
    'sep' as const,
    // 随机块（2.44）：草稿里的随机块换成这张图实际抽到的文字和权重，接着细调
    ...(v.images.find((i) => i.projectId === imageId)?.random?.blocks.length
      ? [
          {
            label: '使用此图的抽取结果',
            icon: 'dice-line',
            onSelect: () =>
              void applyRandom({ tabId: tab.id, versionId: v.id, imageId, before, notify }),
          },
        ]
      : []),
    {
      label: '从这张图创建分支…',
      icon: 'git-branch-line',
      onSelect: () => openCreateBranch(v, imageId),
    },
    {
      label: '作为新作品打开',
      onSelect: () =>
        void invokeUI('work.open-from-image', { tabId: tab.id, versionId: v.id, imageId }).then(
          () => notify({ text: '已作为新作品打开' }),
        ),
    },
    ...(trash
      ? [
          'sep' as const,
          {
            label: '移入回收站',
            danger: true,
            onSelect: () =>
              void trashImage(imageId, tab.workId, {
                notify,
                refresh: () => setRefresh((n) => n + 1),
                ask: askShared,
              }),
          },
        ]
      : v.parentId
        ? []
        : [
            'sep' as const,
            originMenu(v, tab.id, {
              before,
              notify,
              refresh: () => setRefresh((n) => n + 1),
              ask: askShared,
              workId: tab.workId,
            }),
          ]),
  ];
  // 生成中：一版一张张出来，正在生成的格子是实底加墨色细条，排队的是虚线框；失败的格子是绛红色的叉
  // 1.8.6 起同一个标签页能排好几份（2.46）：每份各自显示，排在它基于的那一版下面或另起一行
  const live = useMemo(
    () => jobs.filter((j) => ['queued', 'generating'].includes(j.state)),
    [jobs],
  );
  const active = useMemo(
    () =>
      (live.length ? live : jobs.at(-1)?.state === 'failed' ? [jobs.at(-1)!] : []).map((j) => {
        const targetBranchId = j.branchId || activeBranch?.branchId;
        const key = opMergeKey(j.operationDetails);
        const mergeMatch = key
          ? versions.find((v) => v.branchId === targetBranchId && opMergeKey(v.operation) === key)
          : undefined;
        const parentVer = tree.byId.get(j.parentId || '');
        const samePrompt =
          !j.operation &&
          !!parentVer &&
          !parentVer.isStart &&
          !parentVer.isBranchBase &&
          parentVer.branchId === targetBranchId &&
          versionDiff(parentVer.project, j.project).empty;
        const targetVersionId =
          j.versionId || mergeMatch?.id || (samePrompt ? j.parentId : undefined);
        return {
          job: j,
          appending: !!mergeMatch || samePrompt,
          targetVersionId,
          targetBranchId,
        };
      }),
    [live, jobs, activeBranch?.branchId, versions, tree],
  );
  const job = active[0]?.job;
  const appending = active[0]?.appending;
  // 草稿已经排进队列（和某一份一样）时不再显示"未生成"那一行
  const draftQueued = useMemo(
    () =>
      !!tab.project && live.some((j) => !j.operation && versionDiff(j.project, tab.project!).empty),
    [tab.project, live],
  );
  const pending = useMemo(() => jobs.filter((j) => j.state === 'pending'), [jobs]);
  const draft = useMemo(
    () => (!stale && current && tab.project ? versionDiff(current.project, tab.project) : null),
    [stale, current, tab.project],
  );
  const rowW = (rz.width || ms('--versions-w')) - 32;
  const ratioMin = ms('--thumb-ratio-min') || 0.5;
  const ratioMax = ms('--thumb-ratio-max') || 2.5;
  const ratio = (v: WorkVersion) =>
    Math.max(
      ratioMin,
      Math.min(ratioMax, (v.project.metadata.width || 832) / (v.project.metadata.height || 1216)),
    );
  return {
    ratio,
    go,
    switchBranch,
    branches,
    activeBranch,
    activeBranchId,
    nextBranchNumber,
    branchCreate,
    setBranchCreate,
    openCreateBranch,
    submitCreateBranch,
    ctx,
    thumbMenu,
    job,
    appending,
    active,
    draftQueued,
    rowW,
    open,
    setOpen,
    current,
    kids,
    byId,
    renameMenu,
    derived,
    /** 现在显示的是哪个标签页的版本（还没读到新标签页时是上一个） */
    shownTab: loaded.tab,
    peekProps,
    hover,
    hoverImg,
    folded,
    toggleFold,
    saveFolded,
    collapsedFolders,
    toggleFolder,
    saveCollapsedFolders,
    filterMode,
    setFilterMode,
    tree,
    name,
    delta,
    origin,
    draft,
    versions,
    pending,
    subtree,
    lastInSubtree,
    col,
    rz,
    scroll,
    peekTimer,
    peekStore,
    menu,
    unhover,
    setMenu,
    dialog,
    sharedDialog,
    rename,
    setRename,
    setRefresh,
  };
}
