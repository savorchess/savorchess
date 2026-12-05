import type { Language } from '../i18n/index';

/** Each language's PGN is loaded on demand when tutorials are opened. */
const tutorials: Record<Language, () => Promise<{ default: string }>> = {
  pt: () => import('../data/tutorials-pt.pgn?raw'),
  en: () => import('../data/tutorials-en.pgn?raw'),
};

export async function loadTutorialsPgn(language: Language): Promise<string> {
  return (await tutorials[language]()).default;
}
