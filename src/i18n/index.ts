import { pt } from './locales/pt';

/** Portuguese is the reference catalog. Other locales must have the same keys. */
export type Catalog = typeof pt;

/** To add a language, create a file under locales/ and register it here. */
const languages = {
  pt: { name: 'Português', load: async (): Promise<Catalog> => pt },
  en: { name: 'English', load: async (): Promise<Catalog> => (await import('./locales/en')).en },
};

export type Language = keyof typeof languages;
export const LANGUAGES = (Object.keys(languages) as Language[]).map((code) => ({ code, name: languages[code].name }));

const STORAGE_KEY = 'savorchess.lang'; // The landing page uses the same key.
const FALLBACK: Language = 'en';

/** Read the current catalog when rendering or formatting text. */
export let msg: Catalog = pt;
export let language: Language = 'pt';

const listeners = new Set<() => void>();
let requested = 0;

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && Object.hasOwn(languages, value);
}

export function detectLanguage(saved: unknown, preferred: readonly string[]): Language {
  if (isLanguage(saved)) return saved;
  for (const tag of preferred) {
    const base = tag.toLowerCase().split('-')[0];
    if (isLanguage(base)) return base;
  }
  return FALLBACK;
}

export function onLanguageChange(listener: () => void): void {
  listeners.add(listener);
}

/** Keep the current language if the requested catalog fails to load. */
export async function setLanguage(next: Language, { remember = true } = {}): Promise<void> {
  const request = ++requested;
  let catalog: Catalog;
  try {
    catalog = await languages[next].load();
  } catch {
    return;
  }
  if (request !== requested) return;
  msg = catalog;
  language = next;
  if (remember) {
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* The preference lasts for this page session. */ }
  }
  for (const listener of listeners) listener();
}

export function initLanguage(): Promise<void> {
  let saved: string | null = null;
  try { saved = localStorage.getItem(STORAGE_KEY); } catch { /* Use the browser's preferred languages. */ }
  return setLanguage(detectLanguage(saved, navigator.languages), { remember: false });
}

export function formatPercent(value: number): string {
  return value.toLocaleString(msg.locale, { style: 'percent', maximumFractionDigits: 1 });
}

/** Inserts elements into named placeholders so each locale can choose their order. */
export function fillSlots<T>(template: string, slots: Record<string, T>): (T | string)[] {
  return template.split(/(\{\w+\})/).filter(Boolean).map((part) => slots[part.slice(1, -1)] ?? part);
}
