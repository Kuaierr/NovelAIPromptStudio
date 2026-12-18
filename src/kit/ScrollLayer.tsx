// 自绘滚动条（doc/design.md 2.11）：全软件统一，一条浮在内容上的细条（--sb-*）。平时看不见，
// 滚动或指针在区域里移动时出现，停下 --sb-idle 后淡出；悬停变粗、可以拖动；避开停在顶部的页头和底部的页脚。
// 用法：滚动的区域带 .scroll 类（或 data-scroll）；要避开的页头、页脚写 data-sb-top / data-sb-bottom="选择器"。
// 整个窗口共用一条，放在 .sb-layer 里（src/styles/01-base.css）。
import { useEffect, useRef } from 'react';
import { ms } from './motion';

const SCROLLER = '.scroll, [data-scroll]';
// 跟着的区域没了或正在淡出（浮层关掉时先加 .leaving 再拿掉）：滚动条要和它一起走，不能多停一会儿（用户 10-27）
const gone = (el: HTMLElement | null) => !el || !el.isConnected || !!el.closest('.leaving');
export function thumbGeometry(
  viewport: number,
  content: number,
  scroll: number,
  inset: number,
  minimum: number,
  top = 0,
  bottom = 0,
) {
  const track = Math.max(0, viewport - top - bottom - inset * 2);
  const range = Math.max(0, content - viewport);
  const size = Math.min(track, Math.max(minimum, (track * viewport) / Math.max(1, content)));
  const travel = track - size;
  return {
    visible: range > 1 && track > 0,
    range,
    travel,
    size,
    offset: top + inset + (range ? (Math.min(range, Math.max(0, scroll)) / range) * travel : 0),
  };
}
const edge = (el: HTMLElement, attr: 'sbTop' | 'sbBottom') => {
  const sel = el.dataset[attr];
  const n = sel ? el.querySelector<HTMLElement>(sel) : null;
  return n ? n.offsetHeight : 0;
};

export function ScrollLayer() {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sb = bar.current!;
    let active: HTMLElement | null = null,
      idle = 0,
      over = false,
      drag: { y: number; top: number; k: number } | null = null,
      raf = 0,
      watchingAncestors = false;
    // 只盯活动滚动容器及其祖先链上的 .leaving / 卸载，避免在整棵 document.body 上挂 subtree 观察器
    const watcher = new MutationObserver(() => {
      if (gone(active)) hideNow();
    });
    const observeAncestors = (el: HTMLElement | null) => {
      watcher.disconnect();
      watchingAncestors = false;
      if (!el || !el.isConnected) return;
      watchingAncestors = true;
      for (
        let node: HTMLElement | null = el;
        node && node !== document.documentElement;
        node = node.parentElement
      ) {
        watcher.observe(node, { attributes: true, attributeFilter: ['class'] });
        if (node.parentElement) watcher.observe(node.parentElement, { childList: true });
      }
    };
    const show = () => {
      sb.classList.remove('quick');
      if (!sb.classList.contains('show') || !watchingAncestors) observeAncestors(active);
      sb.classList.add('show');
    };
    const hide = () => {
      sb.classList.remove('show');
      watcher.disconnect();
      watchingAncestors = false;
    };
    const hideNow = () => {
      clearTimeout(idle);
      cancelAnimationFrame(raf);
      raf = 0;
      sb.classList.add('quick');
      hide();
    };
    const place = () => {
      const el = active;
      if (!el || gone(el)) {
        hide();
        return false;
      }
      const top = edge(el, 'sbTop'),
        bottom = edge(el, 'sbBottom');
      const inset = ms('--sb-inset');
      const g = thumbGeometry(
        el.clientHeight,
        el.scrollHeight,
        el.scrollTop,
        inset,
        ms('--sb-min'),
        top,
        bottom,
      );
      if (!g.visible) {
        hide();
        return false;
      }
      const r = el.getBoundingClientRect();
      // 平时在内容之上、浮层之下；滚的是对话框或浮层里面的内容时，放到它们上面
      sb.parentElement?.classList.toggle('over', !!el.closest('.backdrop, .float'));
      sb.style.height = `${g.size}px`;
      sb.style.transform = `translate(${r.left + el.clientWidth - inset - ms('--sb-w')}px, ${r.top + g.offset}px)`;
      return g;
    };
    const schedulePlace = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (sb.classList.contains('show')) place();
      });
    };
    const resetIdle = () => {
      clearTimeout(idle);
      idle = window.setTimeout(function idleHide() {
        // 跟着的区域已经没了（例如悬停浮层关掉了）：指针停在滚动条上也要藏起来
        if (gone(active)) return hideNow();
        if (over || drag) {
          idle = window.setTimeout(idleHide, ms('--sb-idle'));
          return;
        }
        hide();
      }, ms('--sb-idle'));
    };
    // 正在显示的那块区域变大变小、或里面换了内容（例如更新日志切到短的一版、对话框跟着变矮）时在下一帧合并重算，
    // 不让滚动条停在旧的位置和长度上，也不在布局变动瞬间同步反复回流
    const sizes = new ResizeObserver(schedulePlace);
    const kids = new MutationObserver(() => {
      if (watched && watched.children.length <= 4) watchKids(watched);
      schedulePlace();
    });
    let watched: HTMLElement | null = null;
    const watchKids = (el: HTMLElement) => {
      sizes.disconnect();
      sizes.observe(el);
      // 仅对少量包装子容器挂载 ResizeObserver，避免版本栏等 200+ 平铺列表逐行挂载观察器
      if (el.children.length <= 4) {
        for (const c of el.children) sizes.observe(c);
      }
    };
    const watch = (el: HTMLElement) => {
      if (watched === el) return;
      watched = el;
      kids.disconnect();
      kids.observe(el, { childList: true });
      watchKids(el);
    };
    const wake = (el: HTMLElement, fromScroll = false) => {
      // 正在淡出的浮层里滚动、指针划过：不再把滚动条叫出来
      if (gone(el)) return;
      const sameShown = active === el && sb.classList.contains('show');
      if (sameShown && !fromScroll) {
        // 同一容器上划鼠标：无需每像素量布局，只续期隐藏计时器
        resetIdle();
        return;
      }
      if (active !== el) {
        active = el;
        watch(el);
        if (sb.classList.contains('show')) observeAncestors(el);
      } else {
        watch(el);
      }
      if (fromScroll && sameShown) {
        schedulePlace();
        resetIdle();
        return;
      }
      if (!place()) return;
      show();
      resetIdle();
    };
    const onScroll = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLElement && t.matches(SCROLLER)) wake(t, true);
    };
    const onMove = (e: PointerEvent) => {
      if (drag) {
        if (!active) return;
        active.scrollTop = drag.top + (e.clientY - drag.y) * drag.k;
        return;
      }
      if (e.target === sb) {
        if (gone(active)) hideNow();
        return;
      }
      const el =
        e.target instanceof Element ? (e.target.closest(SCROLLER) as HTMLElement | null) : null;
      if (!el) return;
      if (el === active && sb.classList.contains('show')) {
        resetIdle();
        return;
      }
      if (el.scrollHeight > el.clientHeight + 1) wake(el, false);
    };
    const onDown = (e: PointerEvent) => {
      if (e.target !== sb || e.button !== 0 || !active) return;
      e.preventDefault();
      e.stopPropagation();
      const g = place();
      if (!g) return;
      drag = { y: e.clientY, top: active.scrollTop, k: g.range / Math.max(1, g.travel) };
      sb.classList.add('drag');
      document.documentElement.classList.add('is-dragging');
    };
    const onUp = () => {
      if (!drag) return;
      drag = null;
      sb.classList.remove('drag');
      document.documentElement.classList.remove('is-dragging');
      if (active) wake(active, false);
    };
    const onResize = () => {
      if (active && sb.classList.contains('show')) schedulePlace();
    };
    const enter = () => (over = true);
    const leave = () => (over = false);
    addEventListener('scroll', onScroll, true);
    addEventListener('pointermove', onMove, true);
    addEventListener('pointerdown', onDown, true);
    addEventListener('pointerup', onUp, true);
    addEventListener('resize', onResize);
    sb.addEventListener('pointerenter', enter);
    sb.addEventListener('pointerleave', leave);
    return () => {
      clearTimeout(idle);
      cancelAnimationFrame(raf);
      watcher.disconnect();
      sizes.disconnect();
      kids.disconnect();
      removeEventListener('scroll', onScroll, true);
      removeEventListener('pointermove', onMove, true);
      removeEventListener('pointerdown', onDown, true);
      removeEventListener('pointerup', onUp, true);
      removeEventListener('resize', onResize);
      sb.removeEventListener('pointerenter', enter);
      sb.removeEventListener('pointerleave', leave);
    };
  }, []);
  return (
    <div className="sb-layer" aria-hidden="true">
      <div className="sb" ref={bar} />
    </div>
  );
}
