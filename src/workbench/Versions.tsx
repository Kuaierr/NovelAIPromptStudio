import {
  Fragment,
  lazy,
  Suspense,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Icon, Kbd, Seg, isMod, modKey } from '../kit/controls';
import { Dialog } from '../kit/dialog';
import { Pop, useLeave } from '../kit/layer';
import { ContextMenu } from '../kit/menu';
import { FlipScope, SnapshotSwap, useExitList } from '../kit/motion';
import { invokeUI } from '../lib/commands';
import { versionDiff } from '../lib/versionDiff';
import {
  allCollapsibleFolderIds,
  buildVersionDirectory,
  type BranchRail,
} from '../lib/versionTree';
import type { CommandTab } from '../shared/commands';
import type { ImageOperation, WorkVersion } from '../shared/generation';
import { originGone } from './original';
import { useVersionState, type PeekImage, type PeekStore } from './useVersionState';
const BranchMap = lazy(() => import('./BranchMap').then((m) => ({ default: m.BranchMap })));
import { openCompare, type CompareSide } from './Compare';
import { VersionDifference, VersionSummary } from './VersionDifference';
import {
  DIRECTOR_TOOL,
  OpSize,
  Row,
  TH_H,
  TH_MORE,
  PeekPicture,
  Thumb,
  isRedraw,
  opPlan,
  rowsOf,
} from './versionHelpers';
import { BlurImg } from '../kit/blur';
import { openPick } from './Pick';
import { randomSummary } from './RandomBlock';
/** 一版超过这么多张时，"+N"打开挑图而不是展开 */
const PICK_AT = 24;
// 放大、增强、图生图出来的那一版（1.8，doc/design.md 2.34）：标题旁边挂一个和 Agent 一样的小标签
const OP_NAME: Record<ImageOperation['kind'], string> = {
  upscale: '放大',
  enhance: '增强',
  img2img: '图生图',
  inpaint: '局部重绘',
  outpaint: '扩图',
  director: '导演工具',
  variations: '变体',
};
/** 去背景一版三张（2.49）：按返回顺序是抠图、补全、混合 */
const VARIANT: Record<string, string> = {
  masked: '抠图：移除原图背景',
  generated: '补全：同时画出被遮挡的部分',
  blend: '混合：抠图与补全的混合结果',
};
const EMOTION_NAME: Record<string, string> = {
  neutral: '平静',
  happy: '开心',
  sad: '难过',
  angry: '生气',
  scared: '害怕',
  surprised: '惊讶',
  tired: '疲惫',
  excited: '兴奋',
  nervous: '紧张',
  thinking: '思考',
  confused: '困惑',
  shy: '害羞',
  disgusted: '嫌弃',
  smug: '得意',
  bored: '无聊',
  laughing: '大笑',
  irritated: '烦躁',
  aroused: '动情',
  embarrassed: '尴尬',
  worried: '担心',
  love: '喜爱',
  determined: '坚定',
  hurt: '受伤',
  playful: '调皮',
};
const imageOpTip = (o?: ImageOperation) => {
  if (!o) return '';
  if (o.kind === 'director') {
    const tool = DIRECTOR_TOOL[o.tool || ''] || '导演工具';
    const parts = [tool];
    if (o.tool === 'emotion' && o.emotion) parts.push(EMOTION_NAME[o.emotion] || o.emotion);
    if (o.defry != null && ['emotion', 'colorize'].includes(o.tool || ''))
      parts.push(`强度 ${o.defry}`);
    if (o.toolPrompt?.trim()) parts.push(o.toolPrompt.trim());
    return parts.join(' · ');
  }
  if (o.kind === 'enhance') {
    const scale = o.scale === 'max' ? 'Max' : `${o.scale ?? 1}x`;
    return `增强 · 幅度 ${o.magnitude ?? 2} · ${scale}${o.steps ? ` · ${o.steps} 步` : ''}`;
  }
  if (o.kind === 'upscale') return '放大 2 倍';
  if (o.kind === 'variations') return `变体 · 强度 ${n2(o.strength ?? 0.8)}`;
  return '';
};
function BranchRails({ rails }: { rails: BranchRail[] }) {
  if (!rails.length) return null;
  return (
    <span className="ver-rails" aria-hidden="true">
      {rails.map((r, idx) => (
        <span
          key={`${r.branchId}-${idx}`}
          className={`ver-rail is-${r.kind} ${r.isHead ? 'is-head' : ''} ${r.childIsHead ? 'is-child-head' : ''}`}
          data-branch-tone={r.tone}
          data-child-tone={r.childTone}
        />
      ))}
    </span>
  );
}
const SIDE: Record<string, string> = { left: '左', right: '右', top: '上', bottom: '下' };
/** 扩图那一版的悬停：右 +256、下 +128 · 一次画完；分块失败时写只扩了哪几边 */
const outpaintTip = (o: ImageOperation) => {
  const e = o.edges || { top: 0, right: 0, bottom: 0, left: 0 };
  const failed = o.failedEdges || [];
  const done = (['left', 'right', 'top', 'bottom'] as const).filter(
    (k) => e[k] && !failed.includes(k),
  );
  const head = done.map((k) => `${SIDE[k]} +${e[k]}`).join('、');
  const how = o.mode === 'edges' ? `按边分块 ${o.blocks?.length ?? done.length} 次` : '一次画完';
  return failed.length
    ? `仅扩展了${done.map((k) => SIDE[k]).join('、')}边（${head}），${failed.map((k) => SIDE[k]).join('、')}边生成失败${o.failure ? `：${o.failure}` : ''}`
    : `向外扩图 · ${head} · ${how}`;
};
const n2 = (v?: number) => (v == null ? '' : v.toFixed(2));
const opTip = (o: ImageOperation) =>
  o.kind === 'upscale'
    ? '将上一版的图片宽高各放大 2 倍'
    : o.kind === 'enhance'
      ? `将上一版的图片重新细化 · 幅度 ${o.magnitude ?? ''} · 放大 ${o.scale === 'max' ? 'Max' : `${o.scale ?? 1}x`}`
      : o.kind === 'inpaint'
        ? `重绘上一版图片的局部区域${o.rect ? ` · 框 ${o.rect.width} × ${o.rect.height}，位于 ${o.rect.x}, ${o.rect.y}` : ''} · 重绘强度 ${n2(o.strength)}`
        : o.kind === 'outpaint'
          ? outpaintTip(o)
          : o.kind === 'director'
            ? `导演工具 · ${DIRECTOR_TOOL[o.tool || ''] || ''}${o.sent ? ` · 发送尺寸 ${o.sent.width} × ${o.sent.height}` : ''}`
            : o.kind === 'variations'
              ? `以上一版的一张图为底图生成的相似图 · 强度 ${n2(o.strength ?? 0.8)} · 噪声 ${n2(o.noise ?? 0.1)}`
              : `按底图生成 · 强度 ${n2(o.strength)} · 噪声 ${n2(o.noise)}`;

function VersionPeekPop({
  peekStore,
  menuOpen,
  tabId,
  peekTimer,
  leavePeek,
  delta,
}: {
  peekStore: PeekStore;
  menuOpen: boolean;
  tabId: string;
  peekTimer: React.RefObject<number>;
  leavePeek: (e: ReactPointerEvent) => void;
  delta: (v: WorkVersion) => ReturnType<typeof versionDiff>;
}) {
  const peek = useSyncExternalStore(peekStore.subscribe, peekStore.get);
  return (
    <Pop
      open={!!peek && !menuOpen}
      onClose={() => peekStore.set(null)}
      anchor={peek && !peek.img ? `[data-peek="${peek.key}"]` : undefined}
      point={peek?.img?.at}
      place="right-top"
      className={`popover ver-peek scroll ${peek?.img ? 'img' : ''}`}
      passive
      deps={[peek?.key]}
    >
      {peek && (
        <div
          className="vp-in"
          onPointerEnter={() => clearTimeout(peekTimer.current)}
          onPointerLeave={leavePeek}
        >
          {peek.img ? (
            <PeekPicture img={peek.img} tab={tabId} />
          ) : (
            <VersionDifference
              diff={delta(peek.v)}
              title={peek.title}
              against={peek.against}
              redraw={isRedraw(peek.v)}
            />
          )}
        </div>
      )}
    </Pop>
  );
}

export function Versions({ tab, before }: { tab: CommandTab; before?: () => Promise<void> }) {
  const {
    ratio,
    go,
    switchBranch,
    branches,
    activeBranch,
    nextBranchNumber,
    branchCreate,
    setBranchCreate,
    openCreateBranch,
    submitCreateBranch,
    ctx,
    thumbMenu,
    job,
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
    shownTab,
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
  } = useVersionState({ tab, before });
  // Ctrl（macOS 是 Command）点两张缩略图：两张对比（1.8.1）；先点的那张虚线框标着
  const [pick, setPick] = useState<CompareSide | null>(null);
  const [map, setMap] = useState(false);
  const mapEverOpened = useRef(false);
  if (map) mapEverOpened.current = true;
  const [branchMenu, setBranchMenu] = useState(false);
  // 换标签页、切到别的页面就关，不变成另一张图的总览（doc/design.md 2.11）
  useLeave(map, () => setMap(false), tab.id);
  useLeave(branchMenu, () => setBranchMenu(false), tab.id);
  /** 停在缩略图上看大图：卡片贴在版本栏右边，顶边对齐这张图（11-01） */
  const imgPeek = (e: ReactPointerEvent<HTMLElement>, v: WorkVersion, img: Omit<PeekImage, 'at'>) =>
    hoverImg(`img-${img.id}`, v, {
      ...img,
      at: [
        (col.current?.getBoundingClientRect().right ?? 0) + 6,
        e.currentTarget.getBoundingClientRect().top,
      ],
    });
  /** 离开一排缩略图、还在这一行里：换回版本对比。缩略图之间的缝隙算在图上，扫过时不闪。
   * 离开这一行就关：原图那一行没有版本对比，行上不管关，以前大图一直留着关不掉（用户 11-03） */
  const backToRow =
    (key: string, v: WorkVersion, title: string) => (e: ReactPointerEvent<HTMLElement>) => {
      const row = e.currentTarget.closest('[data-peek]');
      if (v.parentId && row && e.relatedTarget instanceof Node && row.contains(e.relatedTarget))
        hover(key, v, title);
      else unhover();
    };
  /** 一版的第 k 张：大图卡片下面写的那行 */
  const imgLabel = (v: WorkVersion, projectId: string, prefix = '') => {
    const list = v.images.filter((i) => !i.deleted);
    const k = list.findIndex((i) => i.projectId === projectId);
    const img = list[k];
    const tips = [
      img?.variant ? VARIANT[img.variant] : '',
      imageOpTip(img?.operation),
      randomSummary(img?.random) || '',
    ].filter(Boolean);
    return {
      label: `${prefix}${name(v)} · 第 ${k + 1} 张${img?.seed ? ` · Seed ${img.seed}` : ''}`,
      tip: tips.length ? tips.join(' · ') : undefined,
    };
  };
  /** 一版拿哪张出来代表：第一张没进回收站的；原图与分支底图是自身快照图 */
  const firstImage = (x: WorkVersion) =>
    x.images.find((i) => !i.deleted)?.projectId ||
    ((!x.parentId || x.isBranchBase) && !x.isStart && !originGone(x) ? x.project.id : '');
  const pickOr = (e: React.MouseEvent, v: WorkVersion, imageId: string) => {
    if (!isMod(e)) return false;
    if (pick && pick.imageId !== imageId) {
      openCompare(tab.id, pick, { versionId: v.id, imageId });
      setPick(null);
    } else setPick(pick?.imageId === imageId ? null : { versionId: v.id, imageId });
    return true;
  };
  const thumbs = (v: WorkVersion, on: boolean, railCount = 0) => {
    const availW = Math.max(96, rowW - railCount * 14);
    const w = Math.round(TH_H * ratio(v));
    type Cell = { key: string; pin: boolean; node: React.ReactNode };
    const cells: Cell[] = [];
    const cur = (id: string) =>
      on && (tab.versionImageId ? tab.versionImageId === id : id === v.project.id);
    if ((!v.parentId || v.isBranchBase) && !v.isStart && !originGone(v))
      cells.push({
        key: 'orig',
        pin: cur(v.project.id),
        node: (
          <span
            key="orig"
            className={`${cur(v.project.id) ? 'is-cur' : ''} ${pick?.imageId === v.project.id ? 'is-pick' : ''}`}
            style={{ '--w': `${w}px` } as React.CSSProperties}
            onPointerEnter={(e) =>
              imgPeek(e, v, {
                id: v.project.id,
                path: v.project.image_path,
                image: v.project,
                label: v.isBranchBase ? '分支底图' : '原图',
              })
            }
            onClick={(e) => {
              e.stopPropagation();
              if (pickOr(e, v, v.project.id)) return;
              void go(v, v.project.id);
            }}
            onContextMenu={ctx(() => thumbMenu(v, v.project.id, false))}
          >
            <Thumb
              id={v.project.id}
              path={v.project.thumbnail_path || v.project.image_path}
              image={v.project}
              tab={tab.id}
            />
          </span>
        ),
      });
    for (const img of v.images.filter((i) => !i.deleted))
      cells.push({
        key: img.id,
        pin: cur(img.projectId),
        node: (
          <span
            key={img.id}
            className={`${cur(img.projectId) ? 'is-cur' : ''} ${pick?.imageId === img.projectId ? 'is-pick' : ''}`}
            style={{ '--w': `${w}px` } as React.CSSProperties}
            data-enter="fade"
            data-tip={
              pick && pick.imageId !== img.projectId
                ? `按住 ${modKey()} 点击，与已标记的图片对比`
                : undefined
            }
            onPointerEnter={(e) =>
              imgPeek(e, v, {
                id: img.projectId,
                ...(img.imagePath
                  ? { path: img.imagePath, image: { id: img.projectId, nsfw: img.nsfw } }
                  : {}),
                ...imgLabel(v, img.projectId),
              })
            }
            onClick={(e) => {
              e.stopPropagation();
              if (pickOr(e, v, img.projectId)) return;
              void go(v, img.projectId);
            }}
            onContextMenu={ctx(() => thumbMenu(v, img.projectId))}
          >
            <Thumb
              id={img.projectId}
              path={img.thumbnailPath || img.imagePath}
              image={
                img.thumbnailPath || img.imagePath
                  ? { id: img.projectId, nsfw: img.nsfw }
                  : undefined
              }
              tab={tab.id}
            />
          </span>
        ),
      });
    // 排在这一版下面的每一份（同一标签页可以排好几份，2.46；同类操作归并时也会直接挂到目标版本下）
    active.forEach(({ job, targetVersionId }) => {
      if (targetVersionId !== v.id) return;
      const n = job.continuous ? 1 : Math.max(1, job.count - job.completed);
      for (let i = 0; i < n; i++) {
        const run = i === 0 && job.state === 'generating',
          fail = i === 0 && job.state === 'failed';
        cells.push({
          key: `slot-${job.id}-${i}`,
          pin: run || fail,
          node: (
            <span
              key={`slot-${job.id}-${i}`}
              className={`slot ${run ? 'run' : ''} ${fail ? 'fail' : ''} ${job.deferred ? 'deferred' : ''}`}
              data-enter="fade"
              style={
                {
                  '--w': `${w}px`,
                  '--p': `${Math.round((job.progress ?? 0.5) * 100)}%`,
                } as React.CSSProperties
              }
              data-tip={fail ? '生成失败' : run ? '生成中' : job.deferred ? '已暂缓' : '排队中'}
            >
              {fail && <Icon name="close-line" />}
            </span>
          ),
        });
      }
    });
    if (!cells.length)
      return v.parentId ? <span className="ths-empty">图片均在回收站中</span> : null;
    const over =
      rowsOf(
        cells.map(() => w),
        availW,
      ) > 2;
    const unfolded = open.includes(v.id);
    if (!over) return cells.map((c) => c.node);
    if (unfolded)
      return [
        ...cells.map((c) => c.node),
        <span
          key="more"
          className="more"
          data-tip="收起"
          onClick={(e) => (e.stopPropagation(), setOpen(open.filter((x) => x !== v.id)))}
        >
          <Icon name="arrow-up-s-line" />
        </span>,
      ];
    // 先留下要钉住的（当前这张、正在生成的），再按顺序补，直到连同"+N"那格排不下两行
    const keep = new Set(cells.filter((c) => c.pin).map((c) => c.key));
    const fits = (k: Set<string>) =>
      rowsOf([...cells.filter((c) => k.has(c.key)).map(() => w), TH_MORE], availW) <= 2;
    for (const c of cells) {
      if (keep.has(c.key)) continue;
      keep.add(c.key);
      if (!fits(keep)) {
        keep.delete(c.key);
        break;
      }
    }
    const shown = cells.filter((c) => keep.has(c.key));
    return [
      ...shown.map((c) => c.node),
      <span
        key="more"
        className="more mono"
        data-tip={
          cells.length > PICK_AT
            ? `挑图：平铺此版本的 ${cells.length} 张图片`
            : `显示此版本的全部 ${cells.length} 张`
        }
        // 图很多时（批量生成、随机块）展开会把版本栏撑得很长，直接打开挑图（2.47）
        onClick={(e) => (
          e.stopPropagation(),
          cells.length > PICK_AT ? openPick(tab.id, v.id) : setOpen([...open, v.id])
        )}
      >
        +{cells.length - shown.length}
      </span>,
    ];
  };
  const collapsibleFolders = useMemo(
    () => allCollapsibleFolderIds(versions, tree),
    [versions, tree],
  );
  const derivedByVersion = useMemo(() => {
    const map = new Map<string, typeof derived>();
    for (const d of derived) {
      const id = d.source.versionId;
      if (!id) continue;
      const arr = map.get(id);
      if (arr) arr.push(d);
      else map.set(id, [d]);
    }
    return map;
  }, [derived]);
  const directory = useMemo(
    () =>
      current
        ? buildVersionDirectory(versions, tree, {
            currentId: current.id,
            activeBranchId: activeBranch?.branchId,
            collapsedFolders,
            filterMode,
          })
        : [],
    [versions, tree, current?.id, activeBranch?.branchId, collapsedFolders, filterMode],
  );
  const hasBranches = collapsibleFolders.length > 0;
  const allFoldersCollapsed =
    hasBranches && collapsibleFolders.every((id) => collapsedFolders.has(id));
  const activeNewJobs = active.filter(
    ({ job, targetVersionId }) => !targetVersionId && job.state !== 'failed',
  );
  const placedNewJobs = new Set<string>();
  const pushActiveJobRow = (
    item: (typeof activeNewJobs)[number],
    k: number,
    rails: BranchRail[],
    tone: number,
  ) => {
    const { job } = item;
    placedNewJobs.add(job.id);
    const run = job.state === 'generating';
    const n = run || job.continuous ? 1 : Math.min(job.count, 8);
    rows.push({
      key: `new-${job.id}`,
      render: (gone) => (
        <div
          key={`new-${job.id}`}
          data-flip={`new-${job.id}`}
          data-exit="lift"
          data-enter="fade"
          className={`ver-row ${gone ? 'leaving' : ''}`}
        >
          <BranchRails rails={rails} />
          <div
            data-key={`new-${job.id}`}
            data-branch-tone={tone}
            className={`ver ${run ? '' : 'queued'} ${job.deferred ? 'deferred' : ''}`}
          >
            <span className="vh">
              <span className="vn">第 {versions.length + 1 + k} 版</span>
              {job.source === 'agent' && <span className="src">Agent</span>}
              {job.operation && <span className="src">{OP_NAME[job.operation]}</span>}
              {!run && <span className="src">{job.deferred ? '已暂缓' : '排队中'}</span>}
            </span>
            {job.summary && <span className="what">{job.summary}</span>}
            <div className="ths">
              {Array.from({ length: n }, (_, i) => (
                <span
                  key={i}
                  className={`slot ${run ? 'run' : ''}`}
                  data-enter="fade"
                  style={
                    {
                      '--w': `${Math.round(TH_H * ratio(current!))}px`,
                      '--p': `${Math.round((job.progress ?? 0.5) * 100)}%`,
                    } as React.CSSProperties
                  }
                  data-tip={run ? '生成中' : job.deferred ? '已暂缓' : '排队中'}
                />
              ))}
              {!run && job.count > n && <span className="more mono">+{job.count - n}</span>}
            </div>
          </div>
        </div>
      ),
    });
  };
  // 显式类 Git 分支目录树（固定顺序不跳动，彩色虚线纵向标注线，双击分支切换 HEAD）
  const rows: Row[] = [];
  if (current) {
    const draftAnchorId =
      activeBranch && current.branchId !== activeBranch.branchId
        ? activeBranch.versions.at(-1)?.id || current.id
        : current.id;
    for (const entry of directory) {
      if (entry.kind === 'trunk-header') {
        const v = entry.version;
        const customMain = v.branchName && v.branchName !== '主线';
        rows.push({
          key: entry.key,
          render: (gone) => (
            <div
              key={entry.key}
              data-flip={entry.key}
              data-exit="lift"
              data-enter="fade"
              className={`ver-row ${gone ? 'leaving' : ''}`}
            >
              <div
                data-key={entry.key}
                data-branch-id={v.branchId}
                data-branch-tone={entry.tone}
                className={`ver ver-trunk ${entry.isHead ? 'is-head' : ''} ${entry.onActivePath ? 'is-path' : ''}`}
                data-tip="双击切换 HEAD 到主线，右键可重命名"
                onDoubleClick={() => void switchBranch(v.branchId)}
                onContextMenu={ctx(() =>
                  renameMenu(v, `[data-key="${entry.key}"]`, !entry.isHead, false),
                )}
              >
                <span className="ver-branch-dot" data-branch-tone={entry.tone} />
                <span className="ver-role is-main">主线</span>
                {customMain && <span className="t">{v.branchName}</span>}
                {entry.isHead && (
                  <span className="ver-role is-head" data-tip="当前工作分支（HEAD）">
                    当前
                  </span>
                )}
                <span className="ver-count mono">
                  {entry.versionCount} 版 · {entry.imageCount} 张
                </span>
              </div>
            </div>
          ),
        });
        continue;
      }
      if (entry.kind === 'folder') {
        const v = entry.version;
        const defaultBranchName = v.branchNumber ? `分支 ${v.branchNumber}` : '主线';
        const hasCustomName = !!v.branchName && v.branchName !== defaultBranchName;
        const strip = entry.previewVersions.filter((x) => firstImage(x)).slice(-4);
        const peekTitle = `${v.branchName} · ${entry.versionCount} 版 · ${entry.imageCount} 张`;
        rows.push({
          key: entry.key,
          render: (gone) => (
            <div
              key={entry.key}
              data-flip={entry.key}
              data-exit="lift"
              data-enter="fade"
              className={`ver-row ${gone ? 'leaving' : ''}`}
            >
              <BranchRails rails={entry.rails} />
              <div
                data-key={entry.key}
                data-branch-folder={entry.folderId}
                data-branch-id={v.branchId}
                data-branch-tone={entry.tone}
                data-depth={Math.min(entry.depth, 4)}
                className={`ver ver-dir is-branch ${entry.isHead ? 'is-head' : ''} ${entry.onActivePath ? 'is-path' : ''} ${entry.collapsed ? 'is-collapsed' : ''}`}
                tabIndex={0}
                role="button"
                aria-expanded={!entry.collapsed}
                data-tip="单击折叠/展开，双击切换到此分支，右键可重命名或删除"
                onClick={() => toggleFolder(entry.folderId)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  void switchBranch(v.branchId);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleFolder(entry.folderId);
                  }
                }}
                onContextMenu={ctx(() =>
                  renameMenu(v, `[data-key="${entry.key}"]`, !entry.isHead, false),
                )}
                {...peekProps(entry.key, v, peekTitle)}
              >
                <span className="ver-dir-h">
                  <Icon
                    name={entry.collapsed ? 'arrow-right-s-line' : 'arrow-down-s-line'}
                    className="ver-chev"
                  />
                  <span className="ver-branch-dot" data-branch-tone={entry.tone} />
                  <span className="ver-role is-branch" data-branch-tone={entry.tone}>
                    分支 {v.branchNumber}
                  </span>
                  {hasCustomName && <span className="t">{v.branchName}</span>}
                  {entry.isHead && (
                    <span className="ver-role is-head" data-tip="当前工作分支（HEAD）">
                      当前
                    </span>
                  )}
                  <span className="ver-count mono">
                    {entry.versionCount} 版{entry.imageCount > 0 ? ` · ${entry.imageCount} 张` : ''}
                  </span>
                </span>
                {entry.collapsed && strip.length > 0 && (
                  <div
                    className="ths ver-dir-ths"
                    onPointerLeave={backToRow(entry.key, v, peekTitle)}
                  >
                    {strip.map((x) => {
                      const id = firstImage(x);
                      return (
                        <span
                          key={x.id}
                          style={
                            { '--w': `${Math.round(TH_H * ratio(x))}px` } as React.CSSProperties
                          }
                          onPointerEnter={(e) =>
                            imgPeek(e, x, {
                              id,
                              ...(id === x.project.id
                                ? {
                                    path: x.project.image_path,
                                    image: x.project,
                                    label: x.isBranchBase ? '分支底图' : '原图',
                                  }
                                : imgLabel(x, id, `${v.branchName} · `)),
                            })
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            void go(x, id);
                          }}
                        >
                          {id === x.project.id ? (
                            <Thumb
                              id={id}
                              path={x.project.thumbnail_path || x.project.image_path}
                              image={x.project}
                              tab={tab.id}
                            />
                          ) : (
                            <Thumb id={id} tab={tab.id} />
                          )}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ),
        });
        continue;
      }

      const v = entry.version;
      const on = v.id === current.id;
      const spawned = derivedByVersion.get(v.id) || [];
      const count =
        v.images.filter((i) => !i.deleted).length + (firstImage(v) === v.project.id ? 1 : 0);
      const busy = active.some(({ targetVersionId }) => targetVersionId === v.id);
      const fold = folded.has(v.id) && !busy && count > 0;
      const clampedDepth = Math.min(entry.depth, 4);
      const rootRole = entry.isRoot
        ? v.isStart || originGone(v)
          ? '起点'
          : '底图'
        : entry.isBranchBase
          ? v.isStart || originGone(v)
            ? '分支起点'
            : '分支底图'
          : '';
      const continueRails: BranchRail[] = entry.rails.map((r, idx) =>
        idx === entry.rails.length - 1 ? { ...r, kind: 'end' } : r,
      );
      rows.push({
        key: entry.key,
        render: (gone) => (
          <div
            key={entry.key}
            data-flip={entry.key}
            data-exit="lift"
            data-enter="fade"
            className={`ver-row ${gone ? 'leaving' : ''}`}
          >
            <BranchRails rails={entry.rails} />
            <div
              data-key={entry.key}
              data-depth={clampedDepth}
              data-branch-tone={entry.tone}
              className={`ver ${entry.isRoot ? 'ver-root' : entry.isBranchBase ? 'ver-branch-base' : entry.inFolder ? 'in-dir' : 'in-trunk'} ${entry.isMain ? 'is-main' : 'is-branch'} ${entry.isHead ? 'is-head' : ''} ${entry.onActivePath ? 'is-path' : ''} ${on ? 'on' : ''}`}
              tabIndex={0}
              role="button"
              aria-current={on || undefined}
              onClick={() => void go(v)}
              onKeyDown={(e) => e.key === 'Enter' && void go(v)}
              onContextMenu={ctx(() => renameMenu(v, `[data-key="${entry.key}"]`, false, true))}
              {...peekProps(entry.key, v, name(v))}
            >
              <span className="vh">
                {entry.isRoot ? (
                  <span className={`ver-role ${rootRole === '底图' ? 'is-root' : 'is-start'}`}>
                    {rootRole}
                  </span>
                ) : entry.isBranchBase ? (
                  <span className="ver-role is-branch-base" data-branch-tone={entry.tone}>
                    {rootRole}
                  </span>
                ) : (
                  <span
                    className={`ver-node-dot ${on ? 'on' : ''}`}
                    data-branch-tone={entry.tone}
                    aria-hidden="true"
                  />
                )}
                <span className="vn">{name(v)}</span>
                {v.source === 'agent' && <span className="src">Agent</span>}
                {v.operation && (
                  <span className="src" data-tip={opTip(v.operation)}>
                    {v.operation.kind === 'director'
                      ? DIRECTOR_TOOL[v.operation.tool || ''] || OP_NAME.director
                      : OP_NAME[v.operation.kind]}
                  </span>
                )}
                {entry.sourceVersion && (
                  <span
                    className="ver-origin"
                    data-tip={
                      entry.isBranchBase
                        ? `固定自 ${name(entry.sourceVersion)}`
                        : `此版本操作基于 ${name(entry.sourceVersion)}`
                    }
                  >
                    {entry.isBranchBase ? '来自 ' : '基于 '}
                    {name(entry.sourceVersion)}
                  </span>
                )}
                {spawned.length > 0 && (
                  <span
                    className="src link"
                    data-tip="打开从此版本另起的作品"
                    onClick={(e) => {
                      e.stopPropagation();
                      void invokeUI('work.open', { workId: spawned[spawned.length - 1].workId });
                    }}
                  >
                    新作品
                  </span>
                )}
                {entry.isForkPoint && (
                  <span className="ver-fork-tag" data-tip="此版本下方存在手动创建的分支">
                    {entry.forkCount} 路
                  </span>
                )}
                {fold && <span className="ver-n">{count} 张</span>}
                {count > 0 && !busy && (
                  <button
                    className={`btn quiet sm icon ver-fold ${fold ? 'on' : ''}`}
                    aria-label={fold ? '展开缩略图' : '收起缩略图'}
                    data-tip={fold ? '展开缩略图' : '收起缩略图，仅保留标题和改动'}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFold(v.id);
                    }}
                  >
                    <Icon name={fold ? 'arrow-down-s-line' : 'arrow-up-s-line'} />
                  </button>
                )}
              </span>
              {entry.isBranchBase ? (
                originGone(v) ? (
                  <span className="what">
                    {v.originState === 'trashed' ? '分支底图已移入回收站' : '分支底图已移除'}
                  </span>
                ) : (
                  <span className="what">
                    分支固定底图
                    {entry.sourceVersion ? ` · 源自${name(entry.sourceVersion)}` : ''}
                  </span>
                )
              ) : v.parentId ? (
                isRedraw(v) ? (
                  delta(v).empty ? (
                    <span className="what">
                      提示词未修改
                      {v.operation?.rect
                        ? ` · 区域 ${v.operation.rect.width} × ${v.operation.rect.height}`
                        : ''}
                    </span>
                  ) : (
                    <VersionSummary diff={delta(v)} lead="重绘提示词 " />
                  )
                ) : v.operation?.kind === 'variations' && delta(v).empty ? (
                  <span className="what">提示词和参数与上一版相同</span>
                ) : v.operation?.kind === 'upscale' ||
                  v.operation?.kind === 'enhance' ||
                  v.operation?.kind === 'director' ? (
                  <OpSize
                    from={v.operation.sourceProjectId}
                    to={v.images.find((i) => !i.deleted)?.projectId}
                  />
                ) : (
                  <VersionSummary diff={delta(v)} />
                )
              ) : originGone(v) ? (
                <span className="what">
                  {v.originState === 'trashed' ? '原图已移入回收站' : '已移除原图'}
                </span>
              ) : origin?.deleted ? (
                <span className="what">来源作品已删除</span>
              ) : origin ? (
                <span
                  className="what from"
                  data-tip="返回原作品"
                  onClick={(e) => {
                    e.stopPropagation();
                    void invokeUI('work.open', {
                      workId: origin.workId,
                      versionId: origin.versionId,
                      imageId: origin.projectId,
                    });
                  }}
                >
                  来自 {origin.name || '原作品'} · 第 {origin.number} 版
                </span>
              ) : null}
              {!fold && (
                <div
                  className="ths"
                  data-key={`ths-${v.id}`}
                  data-grow=""
                  onPointerLeave={backToRow(entry.key, v, name(v))}
                >
                  {thumbs(v, on, entry.rails.length)}
                </div>
              )}
            </div>
          </div>
        ),
      });

      if (v.id === draftAnchorId && draft && !draft.empty && !draftQueued) {
        const fail = job?.state === 'failed' && !job.versionId;
        const fake = {
          ...current,
          id: 'draft',
          parentId: current.id,
          project: tab.project!,
          number: versions.length + 1,
        } as WorkVersion;
        const targetName = activeBranch?.branchName || v.branchName;
        rows.push({
          key: 'draft',
          render: (gone) => (
            <div
              key="draft"
              data-flip="draft"
              data-exit="lift"
              data-enter="fade"
              className={`ver-row ${gone ? 'leaving' : ''}`}
            >
              <BranchRails rails={continueRails} />
              <div
                data-key="draft"
                data-depth={clampedDepth}
                data-branch-tone={activeBranch?.tone ?? entry.tone}
                className="ver draft"
                tabIndex={0}
                {...peekProps('draft', fake, '未生成')}
              >
                <span className="vh">
                  <span className="vn">未生成</span>
                  <span className="ver-role is-cont">归入 {targetName}</span>
                </span>
                <VersionSummary diff={draft} />
                <div className="ths">
                  {fail ? (
                    <span className="slot fail" data-tip="生成失败">
                      <Icon name="close-line" />
                    </span>
                  ) : (
                    <span
                      className="slot"
                      style={
                        { '--w': `${Math.round(TH_H * ratio(current))}px` } as React.CSSProperties
                      }
                    />
                  )}
                </div>
              </div>
            </div>
          ),
        });
      }
      for (const j of pending.filter((x) => x.parentId === v.id))
        rows.push({
          key: `q-${j.id}`,
          render: (gone) => (
            <div
              key={`q-${j.id}`}
              data-flip={`q-${j.id}`}
              data-exit="lift"
              data-enter="fade"
              className={`ver-row ${gone ? 'leaving' : ''}`}
            >
              <BranchRails rails={continueRails} />
              <div data-key={`q-${j.id}`} data-depth={clampedDepth} className="ver draft">
                <span className="vh">
                  <span className="vn">待确认</span>
                  <span className="src">Agent</span>
                  {j.operation && <span className="src">{opPlan(j).name}</span>}
                </span>
                {j.operation ? (
                  <span className="what">{opPlan(j).text}</span>
                ) : (
                  <VersionSummary diff={versionDiff(v.project, j.project)} />
                )}
                <div className="ths">
                  {j.operation && j.previewPath ? (
                    <span className="op-prev">
                      <BlurImg
                        image={j.project}
                        path={j.previewPath}
                        eye={false}
                        className="alpha-bg"
                        alt=""
                        draggable={false}
                      />
                    </span>
                  ) : (
                    Array.from({ length: j.operation ? 1 : Math.min(6, j.count) }, (_, i) => (
                      <span
                        key={i}
                        className="slot"
                        style={{ '--w': `${Math.round(TH_H * ratio(v))}px` } as React.CSSProperties}
                      />
                    ))
                  )}
                  {!j.operation && j.count > 6 && <span className="more mono">+{j.count - 6}</span>}
                </div>
              </div>
            </div>
          ),
        });
      const isLastOfBranch = entry.branch.versions.at(-1)?.id === v.id;
      activeNewJobs.forEach((item, k) => {
        if (
          (item.targetBranchId &&
            isLastOfBranch &&
            item.targetBranchId === entry.branch.branchId) ||
          (!item.targetBranchId && item.job.parentId === v.id)
        )
          pushActiveJobRow(item, k, continueRails, entry.tone);
      });
    }
    // 兜底：若某个排队/生成中的任务其目标分支被折叠或筛选隐藏，仍显示在列表底部以免丢失可见性
    activeNewJobs.forEach((item, k) => {
      if (!placedNewJobs.has(item.job.id)) pushActiveJobRow(item, k, [], 0);
    });
  }
  // 浮层的滚动条画在浮层外面（ScrollLayer）：指针移到它上面、拖动它都还算在浮层里，离开滚动条、松手时再看指针在哪
  const inPeek = (t: EventTarget | null) =>
    t instanceof Element && !!t.closest('.ver-peek, .sb-layer .sb');
  const leavePeek = (e: ReactPointerEvent) => {
    const bar =
      e.relatedTarget instanceof Element ? e.relatedTarget.closest<HTMLElement>('.sb') : null;
    if (!bar) return unhover();
    const settle = (ev: PointerEvent) => {
      if (document.documentElement.classList.contains('is-dragging')) {
        bar.removeEventListener('pointerleave', settle);
        window.addEventListener(
          'pointerup',
          (up) => {
            if (!inPeek(document.elementFromPoint(up.clientX, up.clientY))) unhover();
          },
          { once: true },
        );
        return;
      }
      bar.removeEventListener('pointerleave', settle);
      if (!inPeek(ev.relatedTarget)) unhover();
    };
    bar.addEventListener('pointerleave', settle);
  };
  // key 带上标签页：两个标签页里同 key 的行（草稿、同一作品的版本）切换时会被当成同一行、原地直接换内容（用户 10-25）
  // 切到别的标签页时上一个标签页的行不逐行淡出：整列由 SnapshotSwap 交叉淡化
  // 跟着"显示的是哪个标签页的版本"走，不跟着标签页切换走：新标签页的版本读到时才整列换过去
  const shown = useExitList(rows, (r) => `${shownTab}:${r.key}`).filter(
    (r) => !r.leaving || r.key.startsWith(`${shownTab}:`),
  );
  const allFolded = versions.length > 0 && versions.every((v) => folded.has(v.id));
  // 原图算一张；空白作品的起点没有图
  const images = versions.reduce(
    (n, v) => n + v.images.filter((i) => !i.deleted).length,
    versions.length && !versions[0].isStart && !originGone(versions[0]) ? 1 : 0,
  );
  return (
    <div
      className="col versions"
      ref={col}
      data-feature="versions"
      // 大图卡片不接指针：离开版本栏一定关掉，哪一行漏了也不会一直留着
      onPointerLeave={() => peekStore.get()?.img && unhover()}
    >
      {rz.handle}
      <div className="col-h">
        <span className="label">版本</span>
        {activeBranch && (
          <button
            type="button"
            className={`btn quiet sm br-head br-switch ${branchMenu ? 'is-hover' : ''}`}
            data-key="br-head"
            data-branch-tone={activeBranch.tone}
            data-tip="当前工作分支（HEAD），点击切换分支，右键可重命名"
            aria-expanded={branchMenu}
            onClick={() => setBranchMenu((o) => !o)}
            onContextMenu={ctx(() => renameMenu(activeBranch.versions[0], '[data-key="br-head"]'))}
          >
            <span className="ver-branch-dot" data-branch-tone={activeBranch.tone} />
            <span className="t">{activeBranch.branchName}</span>
            <Icon name="arrow-down-s-line" />
          </button>
        )}
        <span className="sp" />
        <span className="muted">
          {versions.filter((v) => !v.isStart).length} 版 · {images} 张
        </span>
        {current && (
          <button
            className="btn quiet sm icon"
            aria-label="新建分支"
            data-tip="从当前选中图片手动新建分支"
            data-key="br-create-btn"
            onClick={() => openCreateBranch(current)}
          >
            <Icon name="git-branch-line" />
          </button>
        )}
        {versions.length > 1 && (
          <>
            {hasBranches && (
              <button
                className="btn quiet sm icon"
                aria-label={allFoldersCollapsed ? '展开全部分支目录' : '折叠全部分支目录'}
                data-tip={allFoldersCollapsed ? '展开全部分支目录' : '折叠全部分支目录'}
                onClick={() =>
                  saveCollapsedFolders(
                    allFoldersCollapsed
                      ? new Set(
                          [...collapsedFolders].filter((id) => !collapsibleFolders.includes(id)),
                        )
                      : new Set([...collapsedFolders, ...collapsibleFolders]),
                  )
                }
              >
                <Icon name={allFoldersCollapsed ? 'folder-open-line' : 'folder-line'} />
              </button>
            )}
            <button
              className="btn quiet sm icon"
              aria-label={allFolded ? '展开全部缩略图' : '收起全部缩略图'}
              data-tip={allFolded ? '展开全部缩略图' : '收起全部缩略图，仅保留标题和改动'}
              onClick={() =>
                saveFolded(
                  allFolded
                    ? new Set([...folded].filter((id) => !tree.byId.has(id)))
                    : new Set([...folded, ...versions.map((v) => v.id)]),
                )
              }
            >
              <Icon name={allFolded ? 'expand-up-down-line' : 'contract-up-down-line'} />
            </button>
            <button
              className={`btn quiet sm icon ${map ? 'is-hover' : ''}`}
              aria-label="分支总览"
              data-tip="分支总览：一次查看所有分支的图片"
              data-feature="branch-map"
              onClick={() => setMap(true)}
            >
              <Icon name="node-tree" />
            </button>
          </>
        )}
      </div>
      {current && activeBranch && current.branchId !== activeBranch.branchId && (
        <div className="ver-head-note">
          <span className="t">
            当前分支 <b>{activeBranch.branchName}</b> · 正在浏览「{current.branchName}」
          </span>
          <button
            type="button"
            className="btn quiet sm"
            onClick={() => void switchBranch(current.branchId)}
          >
            切换过去
          </button>
        </div>
      )}
      {hasBranches && (
        <div className="ver-bar">
          <Seg
            className="ver-filter"
            label="目录筛选"
            value={filterMode}
            onChange={setFilterMode}
            items={
              [
                ['all', '全部目录'],
                ['active-path', '仅当前分支'],
              ] as const
            }
          />
          {activeBranch && (
            <span
              className={`ver-role ${activeBranch.isMain ? 'is-main' : 'is-branch'}`}
              data-branch-tone={activeBranch.tone}
            >
              {activeBranch.isMain ? '主线' : `分支 ${activeBranch.branchNumber}`}
            </span>
          )}
        </div>
      )}
      <SnapshotSwap swapKey={shownTab} root={scroll} />
      <FlipScope
        root={scroll}
        watchKey={`${shownTab}|${shown.map((r) => `${r.key}:${r.leaving ? 1 : 0}`).join('|')}|${folded.size}|${open.join(',')}`}
      >
        <div
          className="scroll"
          ref={scroll}
          onScroll={() => {
            clearTimeout(peekTimer.current);
            peekStore.set(null);
          }}
        >
          {/* 外面再包一层带标签页的 key：行自己的 key（ver-版本号）在两个标签页里会重复 */}
          {shown.map(({ key, item, leaving }) => (
            <Fragment key={key}>{item.render(leaving)}</Fragment>
          ))}
        </div>
      </FlipScope>
      <VersionPeekPop
        peekStore={peekStore}
        menuOpen={!!menu}
        tabId={tab.id}
        peekTimer={peekTimer}
        leavePeek={leavePeek}
        delta={delta}
      />
      {mapEverOpened.current && (
        <Suspense fallback={null}>
          <BranchMap
            open={map}
            onClose={() => setMap(false)}
            tab={tab.id}
            versions={versions}
            current={current}
            tree={tree}
            name={name}
            firstImage={firstImage}
            delta={delta}
            // 右键菜单和版本行一样；改名就地弹在卡片旁边，其余的（删除、挑图……）先关掉总览再做
            menuFor={(v) =>
              renameMenu(v, `[data-map="${v.id}"]`, false, true).map((e) =>
                typeof e === 'object' &&
                'onSelect' in e &&
                e.onSelect &&
                !String(e.label).startsWith('重命名')
                  ? {
                      ...e,
                      onSelect: () => {
                        setMap(false);
                        e.onSelect?.();
                      },
                    }
                  : e,
              )
            }
            onGo={(v, imageId) => {
              setMap(false);
              void go(v, imageId);
            }}
            // 对比开在总览上面，关掉对比回到总览接着看（用户 11-01）
            onCompare={(a, b) => {
              openCompare(
                tab.id,
                { versionId: a.v.id, imageId: a.imageId },
                { versionId: b.v.id, imageId: b.imageId },
              );
            }}
            onPick={(v) => {
              setMap(false);
              openPick(tab.id, v.id);
            }}
          />
        </Suspense>
      )}
      <ContextMenu at={menu?.at || null} onClose={() => setMenu(null)} items={menu?.items || []} />
      {dialog}
      {sharedDialog}
      <Pop
        open={branchMenu}
        onClose={() => setBranchMenu(false)}
        anchor='[data-key="br-head"]'
        className="popover br-list-pop"
        label="切换分支"
      >
        <div className="br-list-head">
          <span>切换工作分支（HEAD）</span>
          <span className="mono">{branches.length} 支</span>
        </div>
        <div className="br-list-items scroll">
          {branches.map((b) => (
            <button
              key={b.branchId}
              type="button"
              className={`br-list-item ${b.isHead ? 'on' : ''}`}
              onClick={() => {
                setBranchMenu(false);
                void switchBranch(b.branchId);
              }}
            >
              <span className="ver-branch-dot" data-branch-tone={b.tone} />
              <span className="t">{b.branchName}</span>
              {b.isHead && <span className="ver-role is-head">当前</span>}
              <span className="mono br-list-count">
                {b.versionCount} 版{b.imageCount > 0 ? ` · ${b.imageCount} 张` : ''}
              </span>
            </button>
          ))}
        </div>
        {current && (
          <div className="br-list-foot">
            <button
              type="button"
              className="btn ink sm"
              onClick={() => {
                setBranchMenu(false);
                openCreateBranch(current);
              }}
            >
              <Icon name="git-branch-line" />
              从当前图新建分支…
            </button>
          </div>
        )}
      </Pop>
      <Dialog open={!!branchCreate} onClose={() => setBranchCreate(null)} label="新建分支">
        {branchCreate && (
          <>
            <h3>新建分支</h3>
            <div className="br-create-preview">
              {branchCreate.imageId && (
                <span className="br-create-thumb">
                  {branchCreate.imageId === branchCreate.version.project.id ? (
                    <Thumb
                      id={branchCreate.imageId}
                      path={
                        branchCreate.version.project.thumbnail_path ||
                        branchCreate.version.project.image_path
                      }
                      image={branchCreate.version.project}
                      tab={tab.id}
                    />
                  ) : (
                    <Thumb id={branchCreate.imageId} tab={tab.id} />
                  )}
                </span>
              )}
              <span className="help">
                {branchCreate.imageId
                  ? `将固定此图（来自 ${name(branchCreate.version)}）作为新分支的第一个「分支底图」版本，并立即切换 HEAD 到该分支。`
                  : `将从「${name(branchCreate.version)}」创建新分支并立即切换 HEAD 到该分支。`}
              </span>
            </div>
            <label className="field sm">
              <input
                autoFocus
                value={branchCreate.name}
                placeholder={`分支 ${nextBranchNumber}`}
                aria-label="新分支名称"
                onChange={(e) => setBranchCreate({ ...branchCreate, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.key !== 'Enter') return;
                  e.preventDefault();
                  void submitCreateBranch();
                }}
              />
            </label>
            <div className="acts">
              <button className="btn quiet" onClick={() => setBranchCreate(null)}>
                取消
              </button>
              <button className="btn ink" onClick={() => void submitCreateBranch()}>
                创建并切换
              </button>
            </div>
          </>
        )}
      </Dialog>
      <Pop
        open={!!rename}
        onClose={() => setRename(null)}
        anchor={rename?.anchor}
        className="popover br-pop"
        label="重命名分支"
      >
        {rename && (
          <>
            <label className="field sm">
              <input
                autoFocus
                ref={(n) => {
                  if (n && !n.dataset.sel) {
                    n.dataset.sel = '1';
                    n.select();
                  }
                }}
                value={rename.text}
                placeholder={rename.v.branchNumber ? `分支 ${rename.v.branchNumber}` : '主线'}
                aria-label="分支名称"
                onChange={(e) => setRename({ ...rename, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.key !== 'Enter') return;
                  e.preventDefault();
                  void invokeUI('branch.rename', {
                    branchId: rename.v.branchId,
                    name: rename.text,
                  }).then(() => setRefresh((n) => n + 1));
                  setRename(null);
                }}
              />
            </label>
            <span className="help">
              留空则恢复为「{rename.v.branchNumber ? `分支 ${rename.v.branchNumber}` : '主线'}」
            </span>
            <div className="row">
              <span className="help key-hint">
                <Kbd keys="Enter" />
                <span>确定</span>
                <Kbd keys="Esc" />
                <span>取消</span>
              </span>
              <span className="sp" />
              <button className="btn quiet sm" onClick={() => setRename(null)}>
                取消
              </button>
              <button
                className="btn ink sm"
                onClick={() => {
                  void invokeUI('branch.rename', {
                    branchId: rename.v.branchId,
                    name: rename.text,
                  }).then(() => setRefresh((n) => n + 1));
                  setRename(null);
                }}
              >
                确定
              </button>
            </div>
          </>
        )}
      </Pop>
    </div>
  );
}
