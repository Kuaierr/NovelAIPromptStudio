import { expect, it } from 'vitest';
import {
  allCollapsibleFolderIds,
  ancestorFolderIds,
  branchTone,
  buildVersionDirectory,
  createVersionTree,
  listBranches,
} from './versionTree';
import type { WorkVersion } from '../shared/generation';

const makeVersion = (
  id: string,
  parentId: string | null,
  number: number,
  branchId: string,
  branchNumber: number,
  branchName: string,
  imageCount = 1,
  extra: Partial<WorkVersion> = {},
): WorkVersion =>
  ({
    id,
    parentId,
    number,
    branchId,
    branchNumber,
    branchName,
    images: Array.from({ length: imageCount }, (_, i) => ({
      id: `${id}-img-${i}`,
      projectId: `${id}-proj-${i}`,
      deleted: false,
    })),
    project: { id: `${id}-root-proj` },
    ...extra,
  }) as unknown as WorkVersion;

it('preserves depth-first sibling order and last positions after reparenting', () => {
  const rows = [
    { id: 'a', parentId: null },
    { id: 'b', parentId: 'a' },
    { id: 'c', parentId: 'a' },
    { id: 'd', parentId: 'b' },
  ] as WorkVersion[];
  const tree = createVersionTree(rows);
  expect(tree.children.get('a')?.map((v) => v.id)).toEqual(['b', 'c']);
  expect(tree.descendants.get('a')?.map((v) => v.id)).toEqual(['a', 'b', 'd', 'c']);
  expect(tree.last.get('b')).toBe(3);
  expect(tree.last.get('c')).toBe(2);
  const next = createVersionTree(
    rows.filter((v) => v.id !== 'b').map((v) => (v.id === 'd' ? { ...v, parentId: 'a' } : v)),
  );
  expect(next.descendants.get('a')?.map((v) => v.id)).toEqual(['a', 'c', 'd']);
});

it('builds a stable explicit-branch directory tree with colored dashed rails and provenance tags', () => {
  const versions = [
    makeVersion('v1', null, 1, 'v1', 0, '主线', 0),
    makeVersion('v2', 'v1', 2, 'v1', 0, '主线', 2),
    makeVersion('v3', 'v1', 3, 'v1', 0, '主线', 2), // 留在主线，基于底图的不同操作
    makeVersion('v6', 'v2', 4, 'v6', 1, '夜景光影', 0, {
      isBranchBase: true,
      branchBase: { sourceVersionId: 'v2', sourceImageId: 'v2-proj-0' },
    }),
    makeVersion('v7', 'v6', 5, 'v6', 1, '夜景光影', 1),
    makeVersion('v8', 'v6', 6, 'v8', 3, '赛博霓虹', 0, {
      isBranchBase: true,
      branchBase: { sourceVersionId: 'v6', sourceImageId: 'v2-proj-0' },
    }),
    makeVersion('v9', 'v2', 7, 'v9', 2, '雨天换装', 0, {
      isBranchBase: true,
      branchBase: { sourceVersionId: 'v2', sourceImageId: 'v2-proj-1' },
    }),
  ];
  const tree = createVersionTree(versions);
  const keysFor = (currentId: string, activeBranchId?: string) =>
    buildVersionDirectory(versions, tree, { currentId, activeBranchId }).map((item) => item.key);

  // Branch order is pinned by branchNumber ascending (主线 -> 分支 1 -> 嵌套分支 3 -> 分支 2 -> 主线后续 v3)
  const expectedOrder = [
    'trunk-v1',
    'ver-v1',
    'ver-v2',
    'dir-v6',
    'ver-v6',
    'dir-v8',
    'ver-v8',
    'ver-v7',
    'dir-v9',
    'ver-v9',
    'ver-v3',
  ];
  for (const selected of ['v1', 'v2', 'v3', 'v6', 'v7', 'v8', 'v9']) {
    expect(keysFor(selected, 'v1')).toEqual(expectedOrder);
    expect(keysFor(selected, 'v6')).toEqual(expectedOrder);
    expect(keysFor(selected, 'v8')).toEqual(expectedOrder);
  }

  expect(branchTone(0)).toBe(0);
  expect(branchTone(1)).toBe(1);
  expect(branchTone(2)).toBe(2);
  expect(branchTone(9)).toBe(1);
  expect(allCollapsibleFolderIds(versions, tree)).toEqual(['v6', 'v9', 'v8']);
  expect(ancestorFolderIds(versions, tree, 'v8')).toEqual(['v8', 'v6']);
  expect(ancestorFolderIds(versions, tree, 'v3')).toEqual([]);

  const dir = buildVersionDirectory(versions, tree, { currentId: 'v3', activeBranchId: 'v6' });
  // v3 stays in 主线 and records sourceVersion = v1 ("基于 原图/底图")
  const v3Item = dir.find((i) => i.key === 'ver-v3');
  expect(v3Item?.kind === 'version' && v3Item.sourceVersion?.id).toBe('v1');
  expect(v3Item?.kind === 'version' && v3Item.rails).toEqual([
    { branchId: 'v1', tone: 0, isHead: false, kind: 'end' },
  ]);

  // Nested branch v8 under v6 has 2 ancestor rails (v1 pass + v6 pass) + own rail (v8 end, tone 3)
  const v8Folder = dir.find((i) => i.key === 'dir-v8');
  expect(v8Folder?.kind === 'folder' && v8Folder.rails).toEqual([
    { branchId: 'v1', tone: 0, isHead: false, kind: 'pass' },
    {
      branchId: 'v6',
      tone: 1,
      isHead: true,
      kind: 'elbow',
      childTone: 3,
      childIsHead: false,
    },
  ]);
  const v8Ver = dir.find((i) => i.key === 'ver-v8');
  expect(v8Ver?.kind === 'version' && v8Ver.isBranchBase).toBe(true);
  expect(v8Ver?.kind === 'version' && v8Ver.rails).toEqual([
    { branchId: 'v1', tone: 0, isHead: false, kind: 'pass' },
    { branchId: 'v6', tone: 1, isHead: true, kind: 'pass' },
    { branchId: 'v8', tone: 3, isHead: false, kind: 'end' },
  ]);

  // Collapsing folder dir-v6 hides v6, v8, v7 while keeping v9 and v3 intact.
  const collapsed = buildVersionDirectory(versions, tree, {
    currentId: 'v3',
    activeBranchId: 'v1',
    collapsedFolders: new Set(['v6']),
  });
  expect(collapsed.map((i) => i.key)).toEqual([
    'trunk-v1',
    'ver-v1',
    'ver-v2',
    'dir-v6',
    'dir-v9',
    'ver-v9',
    'ver-v3',
  ]);

  // Active-path filter keeps HEAD branch (v6) and its ancestors (主线), hiding unrelated sibling v9 and nested v8.
  const filtered = buildVersionDirectory(versions, tree, {
    currentId: 'v7',
    activeBranchId: 'v6',
    filterMode: 'active-path',
  });
  expect(filtered.map((i) => i.key)).toEqual([
    'trunk-v1',
    'ver-v1',
    'ver-v2',
    'dir-v6',
    'ver-v6',
    'ver-v7',
    'ver-v3',
  ]);
});

it('handles single root, linear main line, and explicit branch list HEAD resolution', () => {
  const rootOnly = [makeVersion('r', null, 1, 'r', 0, '主线', 0)];
  expect(buildVersionDirectory(rootOnly, createVersionTree(rootOnly)).map((i) => i.key)).toEqual([
    'ver-r',
  ]);

  const linear = [
    makeVersion('r', null, 1, 'r', 0, '主线', 0),
    makeVersion('a', 'r', 2, 'r', 0, '主线', 1),
    makeVersion('b', 'a', 3, 'r', 0, '主线', 1),
  ];
  const linearDir = buildVersionDirectory(linear, createVersionTree(linear), { currentId: 'b' });
  expect(linearDir.map((i) => i.key)).toEqual(['trunk-r', 'ver-r', 'ver-a', 'ver-b']);

  const rootFork = [
    makeVersion('r', null, 1, 'r', 0, '主线', 0),
    makeVersion('b1', 'r', 2, 'b1', 1, '分支 1', 0, { isBranchBase: true }),
    makeVersion('m1', 'r', 3, 'r', 0, '主线', 1),
  ];
  const branches = listBranches(rootFork, createVersionTree(rootFork), 'b1');
  expect(branches.map((b) => [b.branchId, b.isHead, b.tone])).toEqual([
    ['r', false, 0],
    ['b1', true, 1],
  ]);
  const rootForkDir = buildVersionDirectory(rootFork, createVersionTree(rootFork), {
    currentId: 'b1',
    activeBranchId: 'b1',
  });
  expect(rootForkDir.map((i) => i.key)).toEqual(['trunk-r', 'ver-r', 'dir-b1', 'ver-b1', 'ver-m1']);
});
