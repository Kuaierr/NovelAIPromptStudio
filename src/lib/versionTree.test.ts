import { expect, it } from 'vitest';
import {
  allCollapsibleFolderIds,
  ancestorFolderIds,
  buildVersionDirectory,
  createVersionTree,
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

it('builds a stable Scheme A directory tree without jumping selected branches to the bottom', () => {
  const versions = [
    makeVersion('v1', null, 1, 'v1', 0, '主线', 0),
    makeVersion('v2', 'v1', 2, 'v1', 0, '主线', 2),
    makeVersion('v3', 'v2', 3, 'v1', 0, '主线', 2),
    makeVersion('v4', 'v3', 4, 'v1', 0, '主线', 2),
    makeVersion('v5', 'v4', 5, 'v1', 0, '主线', 1),
    makeVersion('v6', 'v3', 6, 'v6', 1, '夜景光影', 2),
    makeVersion('v7', 'v6', 7, 'v6', 1, '夜景光影', 1),
    makeVersion('v8', 'v6', 8, 'v8', 3, '赛博霓虹', 1),
    makeVersion('v9', 'v3', 9, 'v9', 2, '雨天换装', 3),
  ];
  const tree = createVersionTree(versions);
  const keysFor = (currentId: string) =>
    buildVersionDirectory(versions, tree, { currentId }).map((item) => item.key);

  const expectedOrder = [
    'ver-v1',
    'trunk-v2',
    'ver-v2',
    'ver-v3',
    'dir-v4',
    'ver-v4',
    'ver-v5',
    'dir-v6',
    'ver-v6',
    'dir-v7',
    'ver-v7',
    'dir-v8',
    'ver-v8',
    'dir-v9',
    'ver-v9',
  ];
  // Switching between main, branch 1, nested sub-branch 3, and branch 2 keeps exact DOM order!
  for (const selected of ['v4', 'v6', 'v8', 'v9']) {
    expect(keysFor(selected)).toEqual(expectedOrder);
  }

  expect(allCollapsibleFolderIds(versions, tree)).toEqual(['v4', 'v6', 'v7', 'v8', 'v9']);
  expect(ancestorFolderIds(versions, tree, 'v8')).toEqual(['v8', 'v6']);
  expect(ancestorFolderIds(versions, tree, 'v5')).toEqual(['v4']);

  // Collapsing folder dir-v6 hides v6, v7, v8 while keeping v4/v5 and v9 untouched.
  const collapsed = buildVersionDirectory(versions, tree, {
    currentId: 'v4',
    collapsedFolders: new Set(['v6']),
  });
  expect(collapsed.map((item) => item.key)).toEqual([
    'ver-v1',
    'trunk-v2',
    'ver-v2',
    'ver-v3',
    'dir-v4',
    'ver-v4',
    'ver-v5',
    'dir-v6',
    'dir-v9',
    'ver-v9',
  ]);
  const collapsedDir = collapsed.find((item) => item.key === 'dir-v6');
  expect(collapsedDir?.kind === 'folder' && collapsedDir.collapsed).toBe(true);
  expect(collapsedDir?.kind === 'folder' && collapsedDir.versionCount).toBe(3);

  // Active-path filter keeps ancestors and active continuation, hiding sibling branches.
  const filtered = buildVersionDirectory(versions, tree, {
    currentId: 'v6',
    filterMode: 'active-path',
  });
  expect(filtered.map((item) => item.key)).toEqual([
    'ver-v1',
    'trunk-v2',
    'ver-v2',
    'ver-v3',
    'dir-v6',
    'ver-v6',
    'dir-v7',
    'ver-v7',
  ]);
});

it('handles single root, linear main line, and forks directly on root', () => {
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
  expect(linearDir.map((i) => i.key)).toEqual(['ver-r', 'trunk-a', 'ver-a', 'ver-b']);

  const rootFork = [
    makeVersion('r', null, 1, 'r', 0, '主线', 0),
    makeVersion('b1', 'r', 2, 'b1', 1, '分支 1', 1),
    makeVersion('m1', 'r', 3, 'r', 0, '主线', 1),
  ];
  // Main line is ALWAYS sorted before Branch 1 even if created later in the array.
  const rootForkDir = buildVersionDirectory(rootFork, createVersionTree(rootFork), {
    currentId: 'b1',
  });
  expect(rootForkDir.map((i) => i.key)).toEqual(['ver-r', 'dir-m1', 'ver-m1', 'dir-b1', 'ver-b1']);
});
