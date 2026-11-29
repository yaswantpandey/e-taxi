import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, auth } from '../lib/api';
import en from './en';
import hi from './hi';

const DICTS = { en, hi };
const STORAGE_KEY = 'etaxi_lang';
const initial = () => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return DICTS[v] ? v : 'en';
  } catch {
    return 'en';
  }
};

const I18nCtx = createContext(null);

const interpolate = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : s);

// Language lives in localStorage; when a passenger/captain is signed in it is also saved on the server
// (used for push / SMS copy). Missing Hindi keys fall back to English, then to the key itself.
export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(initial);

  useEffect(() => { document.documentElement.lang = lang; }, [lang]);

  const setLang = useCallback((next, role) => {
    if (!DICTS[next]) return;
    setLangState(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* private mode */ }
    if (role && role !== 'admin' && auth.getSession(role)) syncLanguage(role, next);
  }, []);

  const t = useCallback((key, vars) => interpolate(DICTS[lang][key] ?? en[key] ?? key, vars), [lang]);
  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <I18nCtx.Provider value={value}>{children}</I18nCtx.Provider>;
}

export const syncLanguage = (role, lang) => api(role, '/language', { method: 'PUT', body: { lang } }).catch(() => {});
export const hasStoredLanguage = () => { try { return Boolean(localStorage.getItem(STORAGE_KEY)); } catch { return false; } };

export const useI18n = () => useContext(I18nCtx);
export const useT = () => useContext(I18nCtx).t;

export function LangToggle({ role, className = '' }) {
  const { lang, setLang } = useI18n();
  const btn = (l, label) => (
    <button type="button" onClick={() => setLang(l, role)} aria-pressed={lang === l}
      className={`px-2 py-1 ${lang === l ? 'bg-brand-600 font-semibold text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{label}</button>
  );
  return (
    <div role="group" aria-label="Language" className={`inline-flex overflow-hidden rounded-lg border text-xs ${className}`}>
      {btn('en', 'EN')}
      {btn('hi', 'हिं')}
    </div>
  );
}
