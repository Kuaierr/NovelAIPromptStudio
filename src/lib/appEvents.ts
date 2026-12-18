// 轻量级窗口事件总线：让顶层 App 与懒加载的设置页/引导弹窗解耦，避免把它们拉进主包。
export const OPEN_CHANGELOG = 'studio:open-changelog';
let wantChangelog = false;

export const openChangelog = () => {
  wantChangelog = true;
  dispatchEvent(new Event(OPEN_CHANGELOG));
};

export const consumeChangelog = () => {
  if (!wantChangelog) return false;
  wantChangelog = false;
  return true;
};

/** "重新查看引导"发这个窗口事件，App 收到后打开卡片 */
export const ONBOARDING_REPLAY = 'studio:onboarding-replay';
export const replayOnboarding = () => dispatchEvent(new Event(ONBOARDING_REPLAY));

export const AFTER_RESTORE = 'nps.after-restore';
