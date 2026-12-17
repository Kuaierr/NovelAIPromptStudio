import type { WorkVersion } from '../shared/generation';

export type VersionTree = ReturnType<typeof createVersionTree>;
export type VersionFilterMode = 'all' | 'active-path';

export type DirectoryItem =
  | {
      kind: 'trunk-header';
      key: string;
      version: WorkVersion;
      versionCount: number;
      imageCount: number;
      onActivePath: boolean;
    }
  | {
      kind: 'folder';
      key: string;
      folderId: string;
      version: WorkVersion;
      depth: number;
      isMain: boolean;
      isContinuation: boolean;
      collapsed: boolean;
      onActivePath: boolean;
      versionCount: number;
      imageCount: number;
      previewVersions: WorkVersion[];
    }
  | {
      kind: 'version';
      key: string;
      version: WorkVersion;
      depth: number;
      inFolder: boolean;
      isRoot: boolean;
      isMain: boolean;
      onActivePath: boolean;
      isForkPoint: boolean;
      forkCount: number;
    };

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
 * 固定分叉顺序：同一分支的延续（主线优先）排在最前，其余子分支按创建编号升序固定排列，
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

/** 当前选中版本对应的“当前路径”集合：从根到当前版本的祖先 + 当前版本沿自身分支的延续。 */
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

/** 列出在方案 A 目录树中所有可折叠的分支/延续目录 ID。 */
export function allCollapsibleFolderIds(versions: WorkVersion[], tree: VersionTree): string[] {
  const root = versions.find((v) => !v.parentId) || versions[0];
  if (!root) return [];
  const ids: string[] = [];
  const walk = (start: WorkVersion, hasFolder: boolean) => {
    if (hasFolder) ids.push(start.id);
    let tail = start;
    while (true) {
      const next = tree.children.get(tail.id) || [];
      if (next.length !== 1 || next[0].branchId !== start.branchId) break;
      tail = next[0];
    }
    const outgoing = sortOutgoingVersions(tree.children.get(tail.id) || [], start.branchId);
    for (const child of outgoing) walk(child, true);
  };
  const rootKids = sortOutgoingVersions(tree.children.get(root.id) || [], root.branchId);
  if (rootKids.length === 1 && rootKids[0].branchNumber === 0) {
    walk(rootKids[0], false);
  } else {
    for (const child of rootKids) walk(child, true);
  }
  return ids;
}

/** 返回包含指定版本的全部外层目录 ID（用于在外部跳转或新生成版本时自动展开路径）。 */
export function ancestorFolderIds(
  versions: WorkVersion[],
  tree: VersionTree,
  targetId?: string,
): string[] {
  if (!targetId) return [];
  const collapsible = new Set(allCollapsibleFolderIds(versions, tree));
  const result: string[] = [];
  let cur = tree.byId.get(targetId);
  while (cur) {
    if (collapsible.has(cur.id)) result.push(cur.id);
    cur = cur.parentId ? tree.byId.get(cur.parentId) : undefined;
  }
  return result;
}

/**
 * 方案 A（父子目录树 · 分叉处主线置顶）：
 * - 根节点（底图/原图）置顶于 depth 0。
 * - 连续无分叉的同分支版本不缩进；当某版本派生出多条路径（或切换分支）时，
 *   全部子路径在该节点下方按「主线/同分支延续置顶 → 子分支按编号递增」渲染为可折叠目录夹。
 */
export function buildVersionDirectory(
  versions: WorkVersion[],
  tree: VersionTree,
  options: {
    currentId?: string;
    collapsedFolders?: ReadonlySet<string>;
    filterMode?: VersionFilterMode;
  } = {},
): DirectoryItem[] {
  const root = versions.find((v) => !v.parentId) || versions[0];
  if (!root) return [];
  const collapsedFolders = options.collapsedFolders || new Set<string>();
  const filterMode = options.filterMode || 'all';
  const activePath = activePathIds(tree, options.currentId);
  const items: DirectoryItem[] = [];

  const rootKids = sortOutgoingVersions(tree.children.get(root.id) || [], root.branchId);
  const rootIsFork = rootKids.length > 1;
  items.push({
    kind: 'version',
    key: `ver-${root.id}`,
    version: root,
    depth: 0,
    inFolder: false,
    isRoot: true,
    isMain: true,
    onActivePath: activePath.has(root.id),
    isForkPoint: rootIsFork,
    forkCount: rootKids.length,
  });

  if (!rootKids.length) return items;

  const walkSegment = (
    startNode: WorkVersion,
    depth: number,
    showFolderHeader: boolean,
    isContinuation: boolean,
  ) => {
    const subtree = tree.descendants.get(startNode.id) || [startNode];
    const containsActive = subtree.some((v) => activePath.has(v.id));
    if (filterMode === 'active-path' && !containsActive) return;

    const segment: WorkVersion[] = [startNode];
    let tail = startNode;
    while (true) {
      const next = tree.children.get(tail.id) || [];
      if (next.length !== 1 || next[0].branchId !== startNode.branchId) break;
      segment.push(next[0]);
      tail = next[0];
    }

    const tailKids = sortOutgoingVersions(tree.children.get(tail.id) || [], startNode.branchId);
    const isMain = startNode.branchNumber === 0;
    const isCollapsed = showFolderHeader && collapsedFolders.has(startNode.id);

    if (showFolderHeader) {
      items.push({
        kind: 'folder',
        key: `dir-${startNode.id}`,
        folderId: startNode.id,
        version: startNode,
        depth,
        isMain,
        isContinuation,
        collapsed: isCollapsed,
        onActivePath: containsActive,
        versionCount: subtree.length,
        imageCount: liveImageCount(subtree),
        previewVersions: segment,
      });
      if (isCollapsed) return;
    }

    for (let i = 0; i < segment.length; i++) {
      const v = segment[i];
      const isTailFork = i === segment.length - 1 && tailKids.length > 1;
      items.push({
        kind: 'version',
        key: `ver-${v.id}`,
        version: v,
        depth,
        inFolder: showFolderHeader,
        isRoot: false,
        isMain,
        onActivePath: activePath.has(v.id),
        isForkPoint: isTailFork,
        forkCount: isTailFork ? tailKids.length : 0,
      });
    }

    for (const child of tailKids) {
      walkSegment(child, depth + 1, true, child.branchId === startNode.branchId);
    }
  };

  if (rootKids.length === 1 && rootKids[0].branchNumber === 0) {
    const mainStart = rootKids[0];
    const mainSubtree = tree.descendants.get(mainStart.id) || [mainStart];
    items.push({
      kind: 'trunk-header',
      key: `trunk-${mainStart.id}`,
      version: mainStart,
      versionCount: mainSubtree.length,
      imageCount: liveImageCount(mainSubtree),
      onActivePath: mainSubtree.some((v) => activePath.has(v.id)),
    });
    walkSegment(mainStart, 0, false, false);
  } else {
    for (const child of rootKids) {
      walkSegment(child, 1, true, child.branchId === root.branchId);
    }
  }

  return items;
}
