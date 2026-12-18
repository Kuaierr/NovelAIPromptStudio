import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { GenerationStatus } from '../shared/generation';
import { invokeUI } from '../lib/commands';
let state: GenerationStatus = {
  jobs: [],
  paused: false,
  settings: {
    connection: 'official',
    officialToken: false,
    relay: { baseUrl: '', hasKey: false, models: null, slot: 'custom', slots: [], lastQuota: null },
    dailyImageLimit: 200,
    hasToken: false,
    continuous: false,
    agentMode: 'confirm',
    agentQueueControl: false,
    limitEnabled: false,
    dailyLimit: 100,
  },
  subscription: null,
  balance: 0,
  accountError: '',
};
const listeners = new Set<() => void>();
let connected = false;
function publish(value: GenerationStatus) {
  state = value;
  for (const fn of listeners) fn();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function useConnectGeneration() {
  useEffect(() => {
    if (connected || !window.studio) return;
    connected = true;
    window.studio.onCommandEvent((event) => {
      if (event.type === 'generation') publish(event.data);
    });
    const refreshOnReturn = () => {
      if (
        document.visibilityState === 'visible' &&
        navigator.onLine &&
        state.settings.connection === 'official' &&
        state.settings.hasToken
      )
        void invokeUI('account.refresh', { ifStale: true }).catch(() => {});
    };
    window.addEventListener('focus', refreshOnReturn);
    window.addEventListener('online', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    const initial = state;
    void invokeUI('account.get', {})
      .then((value) => {
        if (state === initial) publish(value);
        // A reopened window may already have focus before the account snapshot arrives.
        refreshOnReturn();
      })
      .catch(() => {});
  }, []);
}
export function getGenerationState(): GenerationStatus {
  return state;
}
export function useGeneration() {
  useConnectGeneration();
  return useSyncExternalStore(subscribe, () => state);
}
export function useGenerationSelector<T>(
  selector: (status: GenerationStatus) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  useConnectGeneration();
  const cache = useRef<{ has: boolean; state: GenerationStatus; value: T }>({
    has: false,
    state,
    value: undefined as T,
  });
  return useSyncExternalStore(subscribe, () => {
    if (cache.current.has && cache.current.state === state) return cache.current.value;
    const next = selector(state);
    if (cache.current.has && isEqual(cache.current.value, next)) {
      cache.current.state = state;
      return cache.current.value;
    }
    cache.current = { has: true, state, value: next };
    return next;
  });
}
