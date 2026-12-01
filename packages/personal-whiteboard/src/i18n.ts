import { useMemo, useSyncExternalStore } from 'react';
import en from './locales/en-US.json';
import cn from './locales/zh-CN.json';
import tw from './locales/zh-TW.json';

const locales = { 'en-US': en, 'zh-CN': cn, 'zh-TW': tw };
const listeners = new Set<() => void>();
window.app.onLocaleChange(() => listeners.forEach(listener => listener()));
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useI18n() {
  const currentLanguage = useSyncExternalStore(subscribe, () =>
    Object.hasOwn(locales, window.app.locale) ? window.app.locale as keyof typeof locales : 'en-US');
  return useMemo(() => ({
    currentLanguage, formatNumber: (value: number) => String(value),
    t(key: string, values: Record<string, unknown> = {}) {
      let text: unknown = locales[currentLanguage];
      for (const part of key.split('.')) text = (text as Record<string, unknown> | undefined)?.[part];
      return typeof text === 'string' ? text.replace(/{{(\w+)}}/g, (_, name) => String(values[name] ?? '')) : key;
    },
  }), [currentLanguage]);
}
