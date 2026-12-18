import './fixtures/databaseTestBudget.js';
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RETIRED_TABLES, migrateGenerationVersions, createVersionStore } from './versions.js';

function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-versions-'));
  const file = path.join(directory, 'studio.sqlite');
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  try {
    return run(db, file);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
describe('version migration', () => {
  it('backs up all retired rows, removes only named tables, and runs once', () =>
    fixture((db, file) => {
      // Commit the synthetic legacy fixture before testing the on-disk backup.
      db.exec('BEGIN');
      for (const table of RETIRED_TABLES)
        db.exec(`CREATE TABLE ${table}(value TEXT); INSERT INTO ${table} VALUES ('synthetic')`);
      db.exec(
        "CREATE TABLE unrelated (id INTEGER, value TEXT); INSERT INTO unrelated VALUES (1,'keep'),(2,'unchanged')",
      );
      db.exec('COMMIT');
      const before = db.prepare('SELECT * FROM unrelated').all();
      expect(migrateGenerationVersions(db, file)).toBe(true);
      const names = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name);
      for (const table of RETIRED_TABLES) expect(names).not.toContain(table);
      expect(db.prepare('SELECT * FROM unrelated').all()).toEqual(before);
      const backup = new DatabaseSync(
        path.join(path.dirname(file), 'studio.pre-generation-versions.sqlite'),
        { readOnly: true },
      );
      try {
        for (const table of RETIRED_TABLES)
          expect(backup.prepare(`SELECT value FROM ${table}`).get().value).toBe('synthetic');
      } finally {
        backup.close();
      }
      expect(
        migrateGenerationVersions(db, file, {
          copy: () => {
            throw new Error('must not copy twice');
          },
        }),
      ).toBe(false);
    }));
  it('does not drop anything when backup fails', () =>
    fixture((db, file) => {
      for (const table of RETIRED_TABLES) db.exec(`CREATE TABLE ${table}(value TEXT)`);
      expect(() =>
        migrateGenerationVersions(db, file, {
          copy: () => {
            throw new Error('disk full');
          },
        }),
      ).toThrow('disk full');
      for (const table of RETIRED_TABLES)
        expect(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table)).toBeTruthy();
    }));
});
describe('version persistence', () => {
  it('reuses seed-only versions, records ordering, branches, names and trashed images', () =>
    fixture((db, file) => {
      migrateGenerationVersions(db, file);
      db.exec(
        "CREATE TABLE projects(id TEXT PRIMARY KEY, deleted_at TEXT, image_path TEXT DEFAULT ''); INSERT INTO projects(id,deleted_at) VALUES ('image','')",
      );
      const store = createVersionStore(db);
      const p = {
        metadata: {
          prompt_raw: 'rain, cloud',
          negative_prompt: '',
          width: 832,
          height: 1216,
          seed: '1',
        },
        prompt_structure: { characters: [] },
      };
      const root = store.ensure('work', p);
      const one = store.append({
        workId: 'work',
        parentId: root.id,
        project: { ...p, metadata: { ...p.metadata, seed: '2' } },
        source: 'user',
        image: { id: 'image' },
        seed: 2,
      });
      expect(one.id).toBe(root.id);
      const changed = { ...p, metadata: { ...p.metadata, prompt_raw: 'cloud, rain' } };
      const next = store.append({
        workId: 'work',
        parentId: root.id,
        project: changed,
        source: 'user',
        image: { id: 'image' },
        seed: 3,
      });
      expect(next.number).toBe(2);
      expect(next.branchName).toBe('主线');
      // Re-generating from root without creating a branch stays on 主线 (no auto-fork).
      const stillMain = store.append({
        workId: 'work',
        parentId: root.id,
        project: changed,
        source: 'agent',
        image: { id: 'image' },
        seed: 4,
      });
      expect(stillMain.number).toBe(3);
      expect(stillMain.branchName).toBe('主线');
      expect(stillMain.branchId).toBe(root.branchId);
      // Manual branch creation pins a base image as the branch's first version.
      const branch = store.createBranch({
        workId: 'work',
        parentId: root.id,
        imageId: 'image',
        project: changed,
        name: '',
      });
      expect(branch.number).toBe(4);
      expect(branch.isBranchBase).toBe(true);
      expect(branch.branchBase).toEqual({ sourceVersionId: root.id, sourceImageId: 'image' });
      expect(branch.branchName).toBe('分支 1');
      store.rename(branch.branchId, 'Another');
      expect(store.get(branch.id).branchName).toBe('Another');
      store.rename(branch.branchId, '');
      expect(store.get(branch.id).branchName).toBe('分支 1');
      // Same-source + same-operation merges into one version inside the target branch with per-image op metadata.
      const emo1 = store.append({
        workId: 'work',
        parentId: branch.id,
        branchId: branch.branchId,
        project: changed,
        source: 'user',
        image: { id: 'image' },
        seed: 10,
        operation: {
          kind: 'director',
          tool: 'emotion',
          sourceProjectId: 'image',
          emotion: 'happy',
          defry: 0,
        },
      });
      const emo2 = store.append({
        workId: 'work',
        parentId: branch.id,
        branchId: branch.branchId,
        project: changed,
        source: 'user',
        image: { id: 'image' },
        seed: 10,
        operation: {
          kind: 'director',
          tool: 'emotion',
          sourceProjectId: 'image',
          emotion: 'angry',
          defry: 2,
        },
      });
      expect(emo2.id).toBe(emo1.id);
      expect(emo2.branchId).toBe(branch.branchId);
      expect(emo2.images.map((i) => i.operation?.emotion)).toEqual(['happy', 'angry']);
      expect(emo2.images.map((i) => i.operation?.defry)).toEqual([0, 2]);
      // Different director tool creates a separate version in the same branch (no auto-fork).
      const lineart = store.append({
        workId: 'work',
        parentId: branch.id,
        branchId: branch.branchId,
        project: changed,
        source: 'user',
        image: { id: 'image' },
        seed: 10,
        operation: { kind: 'director', tool: 'lineart', sourceProjectId: 'image' },
      });
      expect(lineart.id).not.toBe(emo1.id);
      expect(lineart.branchId).toBe(branch.branchId);
      // Inpaint stays an independent version inside the same branch.
      const paint1 = store.append({
        workId: 'work',
        parentId: branch.id,
        branchId: branch.branchId,
        project: changed,
        source: 'user',
        image: { id: 'image' },
        seed: 11,
        operation: { kind: 'inpaint', sourceProjectId: 'image' },
      });
      const paint2 = store.append({
        workId: 'work',
        parentId: branch.id,
        branchId: branch.branchId,
        project: changed,
        source: 'user',
        image: { id: 'image' },
        seed: 12,
        operation: { kind: 'inpaint', sourceProjectId: 'image' },
      });
      expect(paint2.id).not.toBe(paint1.id);
      expect(paint2.branchId).toBe(branch.branchId);
      db.exec("UPDATE projects SET deleted_at='now'");
      expect(store.get(next.id).images[0].deleted).toBe(true);
      expect(store.list('work')).toHaveLength(8);
      store.ensure('new-work', changed, { workId: 'work', versionId: next.id, projectId: 'image' });
      expect(store.work('new-work').source.versionId).toBe(next.id);
    }));
});

it('assigns sequential branch numbers only on explicit manual createBranch calls', () =>
  fixture((db, file) => {
    migrateGenerationVersions(db, file);
    db.exec('BEGIN');
    db.exec(
      "CREATE TABLE projects(id TEXT PRIMARY KEY, deleted_at TEXT, image_path TEXT DEFAULT ''); INSERT INTO projects(id,deleted_at) VALUES ('synthetic-image','')",
    );
    const store = createVersionStore(db);
    const project = (i) => ({
      metadata: { prompt_raw: `synthetic_${i}`, negative_prompt: '', width: 832, height: 1216 },
      prompt_structure: { characters: [] },
    });
    const root = store.ensure('prototype-tree', project(0));
    const m1 = store.append({
      workId: 'prototype-tree',
      parentId: root.id,
      project: project(1),
      source: 'user',
      image: { id: 'synthetic-image' },
      seed: 1,
    });
    const m2 = store.append({
      workId: 'prototype-tree',
      parentId: root.id,
      project: project(2),
      source: 'user',
      image: { id: 'synthetic-image' },
      seed: 2,
    });
    expect(m1.branchName).toBe('主线');
    expect(m2.branchName).toBe('主线');
    const b1 = store.createBranch({
      workId: 'prototype-tree',
      parentId: m1.id,
      imageId: 'synthetic-image',
      project: project(3),
    });
    const b1Child = store.append({
      workId: 'prototype-tree',
      parentId: b1.id,
      branchId: b1.branchId,
      project: project(4),
      source: 'user',
      image: { id: 'synthetic-image' },
      seed: 4,
    });
    const b2 = store.createBranch({
      workId: 'prototype-tree',
      parentId: b1Child.id,
      imageId: 'synthetic-image',
      project: project(5),
      name: '深色实验',
    });
    expect(b1.branchName).toBe('分支 1');
    expect(b1Child.branchId).toBe(b1.branchId);
    expect(b1Child.branchName).toBe('分支 1');
    expect(b2.branchNumber).toBe(2);
    expect(b2.branchName).toBe('深色实验');
    db.exec('COMMIT');
  }));
