import { useEffect, useState } from 'react';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function readSystemReducedMotion() {
  return Boolean(globalThis.window?.matchMedia?.(REDUCED_MOTION_QUERY)?.matches);
}

function useSystemReducedMotion() {
  const [reduced, setReduced] = useState(readSystemReducedMotion);
  useEffect(() => {
    const media = globalThis.window?.matchMedia?.(REDUCED_MOTION_QUERY);
    if (!media) return undefined;
    const onChange = () => setReduced(Boolean(media.matches));
    setReduced(Boolean(media.matches));
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    }
    media.addListener?.(onChange);
    return () => media.removeListener?.(onChange);
  }, []);
  return reduced;
}

export const MOTION_EASE_OUT = [0.16, 1, 0.3, 1];
export const MOTION_EASE_IN_OUT = [0.77, 0, 0.175, 1];
export const MOTION_EASE_SMOOTH_OUT = [0.22, 1, 0.36, 1];
export const MOTION_DURATION_FAST_SECONDS = 0.25;
export const MOTION_DISTANCE_BASE_PX = 8;
export const MOTION_BLUR_MEDIUM_PX = 3;

export function studioMotionMode(root = globalThis.document?.documentElement) {
  return root?.dataset?.motion || 'full';
}

export function shouldReduceStudioMotion(mode, systemReducedMotion = false) {
  return mode === 'off' || (mode === 'reduced' && Boolean(systemReducedMotion));
}

export function useStudioReducedMotion(mode = studioMotionMode()) {
  return shouldReduceStudioMotion(mode, useSystemReducedMotion());
}
