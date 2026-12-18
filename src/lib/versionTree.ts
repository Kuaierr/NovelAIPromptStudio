import type { WorkVersion } from '../shared/generation';

export type VersionTree = ReturnType<typeof createVersionTree>;
export type VersionFilterMode = 'all' | 'active-path';

export interface BranchGroup {
  branchId: string;
  branchNumber: number;
  branchName: string;
  tone: number;
  isMain: boolean;
  isHead: boolean;
  anchorParentId: string | null;
  parentBranchId: string | null;
  versions: WorkVersion[];
  versionCount: number;
  imageCount: number;
}

export interface BranchRail {
  branchId: string;
  tone: number;
  isHead: boolean;
  /**
   * - pass: 纵向虚线贯穿整行，表示该分支向下继续延伸
   * - end: 纵向虚线止于本行中点并向右折出短横虚线，表示该分支到达末尾
   * - elbow: 父分支纵向虚线贯穿，同时向右伸出子分支颜色的横向虚线接头
   * - elbow-last: 父分支纵向虚线止于此处，同时向右伸出子分支颜色的横向虚线接头
   * - none: 占位空白列（外层祖先分支已结束）
   */
  kind: 'pass' | 'end' | 'elbow' | 'elbow-last' | 'none';
  childTone?: number;
  childIsHead?: boolean;
}

export type DirectoryItem =
  | {
      kind: 'trunk-header';
      key: string;
      version: WorkVersion;
      branch: BranchGroup;
      tone: number;
      isHead: boolean;
      versionCount: number;
      imageCount: number;
      onActivePath: boolean;
      rails: BranchRail[];
    }
  | {
      kind: 'folder';
      key: string;
      folderId: string;
      version: WorkVersion;
      branch: BranchGroup;
      depth: number;
      tone: number;
      isMain: boolean;
      isHead: boolean;
      isContinuation: boolean;
      collapsed: boolean;
      onActivePath: boolean;
      versionCount: number;
      imageCount: number;
      previewVersions: WorkVersion[];
      sourceVersion?: WorkVersion;
      rails: BranchRail[];
    }
  | {
      kind: 'version';
      key: string;
      version: WorkVersion;
      branch: BranchGroup;
      depth: number;
      tone: number;
      inFolder: boolean;
      isRoot: boolean;
      isBranchBase: boolean;
      isMain: boolean;
      isHead: boolean;
      onActivePath: boolean;
      isForkPoint: boolean;
      forkCount: number;
      sourceVersion?: WorkVersion;
      rails: BranchRail[];
    };

/** 为每个分支分配稳定、区分度高的色板编号：0=主线(朱砂)，1..8=子分支彩色序列。 */
export function branchTone(branchNumber: number): number {
  if (!branchNumber) return 0;
  return ((branchNumber - 1) % 8) + 1;
}

/** Build once per list; preserve the original sibling and depth-first ordering. */
export function createVersionTree(versions: WorkVersion[]) {
  const byId = new Map(versions.map((v) => [v.id, v]));
  const children = new Map<string, WorkVersion[]>();
  const descendants = new Map<string, WorkVersion[]>();
  const last = new Map<string, number>();
  const positions = new Map(versions.map((v, i) => [v.id, i]));
  for (const v of versions) {
    if (!v.parentId) continue;
    const siblings = children.get(v.parentId) || [];
    siblings.push(v);
    children.set(v.parentId, siblings);
  }
  // Iterative postorder avoids overflowing the stack on long version chains.
  const pending = versions.map((v) => ({ v, exit: false }));
  const visiting = new Set<string>();
  while (pending.length) {
    const { v, exit } = pending.pop()!;
    if (descendants.has(v.id)) continue;
    if (!exit) {
      if (visiting.has(v.id)) continue;
      visiting.add(v.id);
      pending.push({ v, exit: true });
      for (const child of children.get(v.id) || []) pending.push({ v: child, exit: false });
    } else {
      const kids = children.get(v.id) || [];
      descendants.set(v.id, [v, ...kids.flatMap((c) => descendants.get(c.id) || [])]);
      last.set(v.id, Math.max(positions.get(v.id)!, ...kids.map((c) => last.get(c.id) ?? -1)));
    }
  }
  return { byId, children, descendants, last };
}

/**
 * 固定分叉顺序：同一分支（主线优先）排在最前，其余子分支按创建编号升序固定排列，
 * 切换选中版本时绝不重排位置。
 */
export function sortOutgoingVersions(
  siblings: WorkVersion[],
  parentBranchId: string,
): WorkVersion[] {
  return [...siblings].sort((a, b) => {
    const aSame = a.branchId === parentBranchId || a.branchNumber === 0 ? 0 : 1;
    const bSame = b.branchId === parentBranchId || b.branchNumber === 0 ? 0 : 1;
    return aSame - bSame || a.branchNumber - b.branchNumber || a.number - b.number;
  });
}

function liveImageCount(list: WorkVersion[]): number {
  return list.reduce((sum, v) => sum + v.images.filter((img) => !img.deleted).length, 0);
}

/** 将版本列表按显式分支分组，并按主线优先、子分支编号升序排列。 */
export function listBranches(
  versions: WorkVersion[],
  tree: VersionTree,
  activeBranchId?: string,
): BranchGroup[] {
  const byBranch = new Map<string, WorkVersion[]>();
  for (const v of versions) {
    const list = byBranch.get(v.branchId) || [];
    list.push(v);
    byBranch.set(v.branchId, list);
  }
  const groups: BranchGroup[] = [];
  for (const [branchId, list] of byBranch) {
    const sorted = [...list].sort((a, b) => a.number - b.number);
    const first = sorted[0];
    const anchorParentId = first.parentId;
    const parentVersion = anchorParentId ? tree.byId.get(anchorParentId) : undefined;
    groups.push({
      branchId,
      branchNumber: first.branchNumber,
      branchName: first.branchName || (first.branchNumber ? `分支 ${first.branchNumber}` : '主线'),
      tone: branchTone(first.branchNumber),
      isMain: first.branchNumber === 0,
      isHead: false,
      anchorParentId,
      parentBranchId:
        parentVersion && parentVersion.branchId !== branchId ? parentVersion.branchId : null,
      versions: sorted,
      versionCount: sorted.filter((v) => !v.isStart).length,
      imageCount: liveImageCount(sorted),
    });
  }
  groups.sort(
    (a, b) => a.branchNumber - b.branchNumber || a.versions[0].number - b.versions[0].number,
  );
  const resolvedHead =
    (activeBranchId && groups.find((g) => g.branchId === activeBranchId)?.branchId) ||
    groups[0]?.branchId;
  for (const g of groups) g.isHead = g.branchId === resolvedHead;
  return groups;
}

/** 当前选中版本对应的“当前路径”集合：从根到当前版本的祖先 + 当前版本沿自身分支的后续版本。 */
export function activePathIds(tree: VersionTree, currentId?: string): Set<string> {
  const path = new Set<string>();
  if (!currentId) return path;
  let cur = tree.byId.get(currentId);
  const branchId = cur?.branchId;
  while (cur && !path.has(cur.id)) {
    path.add(cur.id);
    cur = cur.parentId ? tree.byId.get(cur.parentId) : undefined;
  }
  let down = tree.byId.get(currentId);
  while (down) {
    const next = (tree.children.get(down.id) || []).find((c) => c.branchId === branchId);
    if (!next || path.has(next.id)) break;
    path.add(next.id);
    down = next;
  }
  return path;
}

/** 列出全部可折叠的非主线分支目录 ID。 */
export function allCollapsibleFolderIds(versions: WorkVersion[], tree: VersionTree): string[] {
  return listBranches(versions, tree)
    .filter((b) => !b.isMain)
    .map((b) => b.branchId);
}

/** 返回包含指定版本的全部外层可折叠分支目录 ID（用于外部跳转或新建/切换分支时自动展开）。 */
export function ancestorFolderIds(
  versions: WorkVersion[],
  tree: VersionTree,
  targetId?: string,
): string[] {
  if (!targetId) return [];
  const target = tree.byId.get(targetId);
  if (!target) return [];
  const branchById = new Map(listBranches(versions, tree).map((b) => [b.branchId, b]));
  const result: string[] = [];
  const seen = new Set<string>();
  let b = branchById.get(target.branchId);
  while (b && !seen.has(b.branchId)) {
    seen.add(b.branchId);
    if (!b.isMain) result.push(b.branchId);
    b = b.parentBranchId ? branchById.get(b.parentBranchId) : undefined;
  }
  return result;
}

/**
 * 显式分支目录树（类 Git 手动分支 + 彩色虚线纵向标注线）：
 * - 每个分支独立成组，顺序按分支编号与版本号严格固定，切换版本/分支绝不跳动。
 * - 非主线分支挂接在分出它的父版本之下，并由左侧多列彩色虚线标注线清晰标明归属与嵌套关系。
 * - 同一分支内所有版本顺序排列；若某版本基于非紧邻的前序版本（例如对底图做多种不同操作），
 *   标记 sourceVersion 供界面显示「基于底图 / 基于第 N 版」。
 */
export function buildVersionDirectory(
  versions: WorkVersion[],
  tree: VersionTree,
  options: {
    currentId?: string;
    activeBranchId?: string;
    collapsedFolders?: ReadonlySet<string>;
    filterMode?: VersionFilterMode;
  } = {},
): DirectoryItem[] {
  if (!versions.length) return [];
  const collapsedFolders = options.collapsedFolders || new Set<string>();
  const filterMode = options.filterMode || 'all';
  const branches = listBranches(versions, tree, options.activeBranchId);
  const branchById = new Map(branches.map((b) => [b.branchId, b]));
  const mainBranch = branches.find((b) => b.isMain) || branches[0];
  if (!mainBranch) return [];
  const headBranch = branches.find((b) => b.isHead) || mainBranch;
  const activePath = activePathIds(tree, options.currentId);
  const currentBranchId = options.currentId
    ? tree.byId.get(options.currentId)?.branchId
    : undefined;

  // 在「仅当前分支/路径」筛选下保留：HEAD 及其祖先链，以及当前正在浏览的分支（防止选中行消失）
  const allowedBranches = new Set<string>();
  if (filterMode === 'active-path') {
    for (const startId of [headBranch.branchId, currentBranchId]) {
      let cur = startId ? branchById.get(startId) : undefined;
      while (cur && !allowedBranches.has(cur.branchId)) {
        allowedBranches.add(cur.branchId);
        cur = cur.parentBranchId ? branchById.get(cur.parentBranchId) : undefined;
      }
    }
  }

  // 把每个非主线分支挂到对应的父版本（anchorParentId）下面；兜底挂到主线根版本
  const rootVersion = mainBranch.versions[0];
  const childBranchesByParent = new Map<string, BranchGroup[]>();
  const branchIdsInTree = new Set<string>([mainBranch.branchId]);
  for (const b of branches) {
    if (b.branchId === mainBranch.branchId) continue;
    if (filterMode === 'active-path' && !allowedBranches.has(b.branchId)) continue;
    const anchor =
      b.anchorParentId && tree.byId.has(b.anchorParentId) ? b.anchorParentId : rootVersion.id;
    const list = childBranchesByParent.get(anchor) || [];
    list.push(b);
    childBranchesByParent.set(anchor, list);
  }

  const hasAnyBranch = branches.length > 1;
  const showMainRail = hasAnyBranch || mainBranch.versions.length > 1;
  const items: DirectoryItem[] = [];

  if (hasAnyBranch || mainBranch.versions.length > 1) {
    const mainRootImages =
      mainBranch.versions[0] &&
      !mainBranch.versions[0].isStart &&
      !['trashed', 'removed'].includes(mainBranch.versions[0].originState || '')
        ? 1
        : 0;
    items.push({
      kind: 'trunk-header',
      key: `trunk-${mainBranch.branchId}`,
      version: mainBranch.versions[0],
      branch: mainBranch,
      tone: mainBranch.tone,
      isHead: mainBranch.isHead,
      versionCount: mainBranch.versionCount,
      imageCount: mainBranch.imageCount + mainRootImages,
      onActivePath: mainBranch.isHead || currentBranchId === mainBranch.branchId,
      rails: [],
    });
  }

  const markSubtreeVisited = (branch: BranchGroup) => {
    branchIdsInTree.add(branch.branchId);
    for (const v of branch.versions) {
      for (const cb of childBranchesByParent.get(v.id) || []) {
        if (!branchIdsInTree.has(cb.branchId)) markSubtreeVisited(cb);
      }
    }
  };
  const walkBranch = (
    branch: BranchGroup,
    depth: number,
    ancestorRails: BranchRail[],
    parentContinuesAfterBranch: boolean,
  ) => {
    branchIdsInTree.add(branch.branchId);
    const isCollapsed = !branch.isMain && collapsedFolders.has(branch.branchId);
    const onBranchActive =
      branch.isHead ||
      currentBranchId === branch.branchId ||
      branch.versions.some((v) => activePath.has(v.id));

    if (!branch.isMain) {
      const folderRails: BranchRail[] = ancestorRails.map((r, idx) =>
        idx === ancestorRails.length - 1
          ? {
              ...r,
              kind: parentContinuesAfterBranch ? 'elbow' : 'elbow-last',
              childTone: branch.tone,
              childIsHead: branch.isHead,
            }
          : r,
      );
      const sourceVersion = branch.anchorParentId
        ? tree.byId.get(branch.anchorParentId)
        : undefined;
      items.push({
        kind: 'folder',
        key: `dir-${branch.branchId}`,
        folderId: branch.branchId,
        version: branch.versions[0],
        branch,
        depth,
        tone: branch.tone,
        isMain: false,
        isHead: branch.isHead,
        isContinuation: false,
        collapsed: isCollapsed,
        onActivePath: onBranchActive,
        versionCount: branch.versionCount,
        imageCount: branch.imageCount,
        previewVersions: branch.versions,
        sourceVersion,
        rails: folderRails,
      });
      if (isCollapsed) {
        markSubtreeVisited(branch);
        return;
      }
    }

    const baseAncestorRails: BranchRail[] = !branch.isMain
      ? ancestorRails.map((r, idx) =>
          idx === ancestorRails.length - 1
            ? { ...r, kind: parentContinuesAfterBranch ? 'pass' : 'none' }
            : r,
        )
      : ancestorRails;

    const vers = branch.versions;
    for (let i = 0; i < vers.length; i++) {
      const v = vers[i];
      const prev = i > 0 ? vers[i - 1] : null;
      const nested = (childBranchesByParent.get(v.id) || []).filter(
        (cb) => cb.branchId !== branch.branchId,
      );
      const hasMoreVersions = i < vers.length - 1;
      const hasMoreAfterThisVersion = hasMoreVersions || nested.length > 0;

      const isRoot = !v.parentId;
      const isBranchBase = !!v.isBranchBase;
      const sourceVersion = isBranchBase
        ? tree.byId.get(v.branchBase?.sourceVersionId || v.parentId || '')
        : !isRoot && v.parentId && (!prev || v.parentId !== prev.id)
          ? tree.byId.get(v.parentId)
          : undefined;

      const showOwnRail = !branch.isMain || showMainRail;
      const ownRail: BranchRail[] = showOwnRail
        ? [
            {
              branchId: branch.branchId,
              tone: branch.tone,
              isHead: branch.isHead,
              kind: hasMoreAfterThisVersion ? 'pass' : 'end',
            },
          ]
        : [];

      items.push({
        kind: 'version',
        key: `ver-${v.id}`,
        version: v,
        branch,
        depth,
        tone: branch.tone,
        inFolder: !branch.isMain,
        isRoot,
        isBranchBase,
        isMain: branch.isMain,
        isHead: branch.isHead,
        onActivePath: activePath.has(v.id) || branch.isHead,
        isForkPoint: nested.length > 0,
        forkCount: nested.length + (hasMoreVersions ? 1 : 0),
        sourceVersion,
        rails: [...baseAncestorRails, ...ownRail],
      });

      for (let j = 0; j < nested.length; j++) {
        const child = nested[j];
        const parentContinues = hasMoreVersions || j < nested.length - 1;
        const childAncestors: BranchRail[] = [
          ...baseAncestorRails,
          {
            branchId: branch.branchId,
            tone: branch.tone,
            isHead: branch.isHead,
            kind: parentContinues ? 'pass' : 'end',
          },
        ];
        walkBranch(child, depth + 1, childAncestors, parentContinues);
      }
    }
  };

  walkBranch(mainBranch, 0, [], false);

  // 安全兜底：防止任何极端异常数据导致孤立分支丢失
  for (const b of branches) {
    if (branchIdsInTree.has(b.branchId)) continue;
    if (filterMode === 'active-path' && !allowedBranches.has(b.branchId)) continue;
    walkBranch(b, 1, [], false);
  }

  return items;
}
