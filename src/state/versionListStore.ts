import type { CommandEvent, CommandOutput, CommandTab } from '../shared/commands';
import type { GenerationJob } from '../shared/generation';

export type VersionList = CommandOutput<'version.list'>;
type Tab = Pick<CommandTab, 'id' | 'revision' | 'versionId' | 'workId'>;
type Entry = {
  tab?: Tab;
  key?: string;
  data: VersionList | null;
  dirty: boolean;
  epoch: number;
  due: number;
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  listeners: Set<() => void>;
  waiters: { resolve: (data: VersionList) => void; reject: (error: unknown) => void }[];
};

function sameImages(
  a: VersionList['versions'][number]['images'],
  b: VersionList['versions'][number]['images'],
) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i],
      y = b[i];
    if (
      x.id !== y.id ||
      x.projectId !== y.projectId ||
      x.seed !== y.seed ||
      x.deleted !== y.deleted ||
      x.variant !== y.variant ||
      x.createdAt !== y.createdAt ||
      x.imagePath !== y.imagePath ||
      x.thumbnailPath !== y.thumbnailPath ||
      x.width !== y.width ||
      x.height !== y.height ||
      x.nsfw?.value !== y.nsfw?.value ||
      x.nsfw?.source !== y.nsfw?.source ||
      x.nsfw?.tag !== y.nsfw?.tag ||
      (x.operation !== y.operation &&
        JSON.stringify(x.operation) !== JSON.stringify(y.operation)) ||
      (x.random !== y.random && JSON.stringify(x.random) !== JSON.stringify(y.random))
    )
      return false;
  }
  return true;
}
function sameVersion(
  a: VersionList['versions'][number] | undefined,
  b: VersionList['versions'][number],
) {
  if (!a) return false;
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.workId !== b.workId ||
    a.parentId !== b.parentId ||
    a.number !== b.number ||
    a.branchId !== b.branchId ||
    a.branchNumber !== b.branchNumber ||
    a.branchName !== b.branchName ||
    a.originState !== b.originState ||
    a.isStart !== b.isStart ||
    a.isBranchBase !== b.isBranchBase ||
    a.source !== b.source ||
    a.createdAt !== b.createdAt ||
    (a as { summary?: string }).summary !== (b as { summary?: string }).summary ||
    a.branchBase?.sourceVersionId !== b.branchBase?.sourceVersionId ||
    a.branchBase?.sourceImageId !== b.branchBase?.sourceImageId ||
    !sameImages(a.images, b.images)
  )
    return false;
  const ap = a.project,
    bp = b.project;
  if (ap === bp) return true;
  if (!ap || !bp) return false;
  return (
    ap.id === bp.id &&
    ap.name === bp.name &&
    ap.image_path === bp.image_path &&
    ap.thumbnail_path === bp.thumbnail_path &&
    ap.blank === bp.blank &&
    (ap as { autoSaveOriginal?: boolean }).autoSaveOriginal ===
      (bp as { autoSaveOriginal?: boolean }).autoSaveOriginal &&
    (ap as { savedFromId?: string }).savedFromId === (bp as { savedFromId?: string }).savedFromId &&
    ap.updated_at === bp.updated_at &&
    ap.nsfw?.value === bp.nsfw?.value &&
    ap.nsfw?.source === bp.nsfw?.source &&
    ap.nsfw?.tag === bp.nsfw?.tag &&
    ap.metadata?.prompt_raw === bp.metadata?.prompt_raw &&
    ap.metadata?.negative_prompt === bp.metadata?.negative_prompt &&
    ap.metadata?.seed === bp.metadata?.seed &&
    ap.metadata?.width === bp.metadata?.width &&
    ap.metadata?.height === bp.metadata?.height &&
    ap.metadata?.model === bp.metadata?.model &&
    (ap.tags?.length ?? 0) === (bp.tags?.length ?? 0)
  );
}

export function generationVersionKeys(jobs: readonly GenerationJob[]) {
  const keys = new Map<string, string>();
  for (const job of jobs)
    keys.set(
      job.tabId,
      (keys.get(job.tabId) || '') + `${job.id}:${job.state}:${job.images.length}|`,
    );
  return keys;
}

/** One request per tab, including invalidations arriving while that request runs. */
export class VersionListStore {
  private entries = new Map<string, Entry>();
  private jobKeys = new Map<string, string>();
  constructor(
    private load: (tabId: string) => Promise<VersionList>,
    private delay = 150,
  ) {}

  private entry(id: string) {
    let e = this.entries.get(id);
    if (!e) {
      e = {
        data: null,
        dirty: true,
        epoch: 0,
        due: 0,
        running: false,
        listeners: new Set(),
        waiters: [],
      };
      this.entries.set(id, e);
    }
    return e;
  }
  snapshot = (id: string) => this.entries.get(id)?.data || null;
  subscribe(id: string, listener: () => void) {
    const e = this.entry(id);
    e.listeners.add(listener);
    return () => {
      e.listeners.delete(listener);
    };
  }
  observe(tab: Tab) {
    const e = this.entry(tab.id),
      key = `${tab.revision || 0}:${tab.versionId || ''}`;
    e.tab = tab;
    if (e.key !== undefined && e.key !== key) this.invalidate(tab.id);
    e.key = key;
  }
  read(id: string): Promise<VersionList> {
    const e = this.entry(id);
    if (!e.dirty && e.data) return Promise.resolve(e.data);
    const result = new Promise<VersionList>((resolve, reject) =>
      e.waiters.push({ resolve, reject }),
    );
    this.schedule(id, e);
    return result;
  }
  invalidate(id: string, lazy = false) {
    const e = this.entries.get(id);
    if (!e) return;
    e.epoch++;
    e.dirty = true;
    e.due = Date.now() + this.delay;
    clearTimeout(e.timer);
    e.timer = undefined;
    if (!lazy || e.listeners.size || e.waiters.length) this.schedule(id, e);
  }
  private schedule(id: string, e: Entry) {
    if (e.running || e.timer) return;
    const wait = e.due - Date.now();
    if (wait > 0)
      e.timer = setTimeout(() => {
        e.timer = undefined;
        void this.fetch(id, e);
      }, wait);
    else void this.fetch(id, e);
  }
  private async fetch(id: string, e: Entry) {
    if (this.entries.get(id) !== e || e.running) return;
    e.running = true;
    const epoch = e.epoch;
    try {
      const incoming = await this.load(id);
      if (this.entries.get(id) !== e || epoch !== e.epoch) return;
      // Keep unchanged version/project references stable for image and diff consumers.
      const old = new Map(e.data?.versions.map((v) => [v.id, v]));
      const versions = incoming.versions.map((v) => {
        const previous = old.get(v.id);
        return sameVersion(previous, v) ? previous! : v;
      });
      e.data = { ...incoming, versions };
      e.dirty = false;
      for (const listener of e.listeners) listener();
      for (const waiter of e.waiters.splice(0)) waiter.resolve(e.data);
    } catch (error) {
      if (epoch === e.epoch) for (const waiter of e.waiters.splice(0)) waiter.reject(error);
    } finally {
      e.running = false;
      if (this.entries.get(id) === e && epoch !== e.epoch) this.schedule(id, e);
    }
  }
  remove(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    clearTimeout(e.timer);
    this.entries.delete(id);
    for (const waiter of e.waiters) waiter.reject(Error('Tab closed'));
  }
  receive(event: CommandEvent) {
    if (event.type === 'generation') {
      const keys = generationVersionKeys(event.data.jobs);
      for (const id of this.entries.keys())
        if ((keys.get(id) || '') !== (this.jobKeys.get(id) || '')) this.invalidate(id);
      this.jobKeys = keys;
    }
    if (event.type === 'workbench') {
      const tabs = new Map(event.session.tabs.map((t) => [t.id, t]));
      const live = new Set(event.session.order || tabs.keys());
      for (const [id, e] of this.entries) {
        const tab = tabs.get(id);
        if (!live.has(id)) {
          this.remove(id);
          continue;
        }
        if (tab) this.observe(tab);
        if (
          event.libraryChanged &&
          (!event.tabId ||
            event.tabId === id ||
            (e.tab?.workId &&
              e.tab.workId ===
                (tabs.get(event.tabId)?.workId || this.entries.get(event.tabId)?.tab?.workId)))
        )
          this.invalidate(id, !event.tabId);
      }
    }
  }
}
