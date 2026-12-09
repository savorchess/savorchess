export interface LichessStudyLink {
  studyId: string;
  chapterId?: string;
}

const LINK = /^(?:https?:\/\/)?(?:www\.)?lichess\.org\/study\/([A-Za-z0-9]{8})(?:\/([A-Za-z0-9]{8}))?(?:[/?#].*)?$/;

export const MAX_LICHESS_PGN_CHARS = 16 * 1024 * 1024;

/** Reads a public Lichess study (or chapter) link. Returns null for anything else. */
export function parseLichessStudyLink(text: string): LichessStudyLink | null {
  const match = LINK.exec(text.trim());
  if (!match) return null;
  return match[2] ? { studyId: match[1], chapterId: match[2] } : { studyId: match[1] };
}

/** The Lichess API address that returns the study (or one chapter) as PGN. */
export function lichessPgnUrl({ studyId, chapterId }: LichessStudyLink): string {
  return `https://lichess.org/api/study/${studyId}${chapterId ? `/${chapterId}` : ''}.pgn`;
}
