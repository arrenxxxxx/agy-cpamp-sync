// Only presentation is localized. State and diagnostic codes stay stable.
export function language(env = process.env) {
  const locale = env.AGY_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
  return /^zh(?:[-_.@]|$)/i.test(locale || '') ? 'zh' : 'en';
}
export const tr = (zh, en) => language() === 'zh' ? zh : en;
