import {
  createContext,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  translateFromCatalog,
  type DesignLabLocale,
  type TranslateParams,
} from "./core.mjs";
import { messages, type MessageKey } from "./messages";
import { applyLocale, readLocale } from "../labPreferences";

export interface I18nContextValue {
  locale: DesignLabLocale;
  setLocale: (locale: DesignLabLocale) => void;
  t: (key: MessageKey, params?: TranslateParams) => string;
}

export const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<DesignLabLocale>(readLocale);

  useLayoutEffect(() => {
    applyLocale(locale);
  }, [locale]);

  const setLocale = useCallback((nextLocale: DesignLabLocale) => {
    setLocaleState(nextLocale);
  }, []);

  const value = useMemo<I18nContextValue>(() => ({
    locale,
    setLocale,
    t: (key, params) => translateFromCatalog(messages, locale, key, params),
  }), [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
