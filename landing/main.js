const I18N = {
  en: {
    "eyebrow": "Open source · Study tool for chess players",
    "headline.1": "Study chess the way a Grandmaster",
    "headline.2": "savors a game.",
    "lede": "Replay complete games with pleasure and rigor. Think on a frozen board with zero spoilers, train with classic Grandmaster methods, and let the engine be your evaluator — never your crutch.",
    "feat1.title": "Frozen board",
    "feat1.body": "Write pure coordinates without hints. Validation comes later — and reveals your visualization blind spots.",
    "feat2.title": "Grandmaster methods",
    "feat2.body": "Guess the Move scoring and the Sorcerer's Moves method: film, memory, second pass.",
    "feat3.title": "Engine as evaluator",
    "feat3.body": "Stockfish scores your choices against the master's — it grades your decisions, it doesn't play for you.",
    "feat4.title": "Take your studies with you",
    "feat4.body": "SavorChess uses PGN. Import and export your games and notes across programs that support the format.",

    "portal.open": "Sign in",
    "portal.title": "Enter SavorChess",
    "portal.close": "Back",
    "portal.oauth": "Continue with Lichess",
    "portal.google": "Continue with Google",
    "portal.foot": "Your password stays with Lichess or Google. SavorChess never sees it.",

    "oss.title": "Open source, standing on the shoulders of Lichess",
    "oss.body": "SavorChess is built with open-source libraries created by the Lichess project — chessground (the board) and chessops (the rules) — both licensed under GPL-3.0-or-later. In return, SavorChess is — and will always remain — free software under the same license. The source code is public.",
    "oss.badge.open": "Open source",
    "oss.badge.free": "Free forever",
    "oss.link.lichess": "The project we build upon",
    "oss.link.cg": "The board library",
    "oss.link.co": "The rules engine",
    "oss.link.src": "Source code repository",

    "footer.legal": "Not affiliated with, or endorsed by, Lichess. Built with love for the game.",
    "footer.license": "Released under GPL-3.0-or-later.",
    "footer.privacy": "Privacy",

    "auth.cancelled": "Sign-in was cancelled. You can try again.",
    "auth.invalid": "This sign-in link expired or is invalid. Start again from this page.",
    "auth.unavailable": "We couldn't complete the sign-in. Please try again in a moment.",
    "auth.expired": "Your session ended. Sign in again to return to your studies.",
    "auth.deleted": "Your account was deleted.",
  },
  pt: {
    "eyebrow": "Código aberto · Ferramenta de estudo para enxadristas",
    "headline.1": "Estude xadrez como um Grande Mestre",
    "headline.2": "saboreia a partida.",
    "lede": "Reveja partidas completas com prazer e rigor. Pense num tabuleiro congelado, sem spoilers, treine com métodos clássicos de Grandes Mestres e deixe a engine ser seu avaliador — nunca sua muleta.",
    "feat1.title": "Tabuleiro congelado",
    "feat1.body": "Escreva coordenadas puras, sem dicas. A validação vem depois — e revela seus pontos cegos de visualização.",
    "feat2.title": "Métodos de Grandes Mestres",
    "feat2.body": "Pontuação do Lance do Mestre e o método do Lance do Mago: filme, memória, segunda passada.",
    "feat3.title": "Engine como avaliador",
    "feat3.body": "O Stockfish pontua suas escolhas contra as do mestre — avalia suas decisões, não joga por você.",
    "feat4.title": "Seus estudos vão com você",
    "feat4.body": "O SavorChess usa PGN. Traga e leve suas partidas e anotações entre programas compatíveis com o formato.",

    "portal.open": "Entrar",
    "portal.title": "Entrar no SavorChess",
    "portal.close": "Voltar",
    "portal.oauth": "Continuar com Lichess",
    "portal.google": "Continuar com Google",
    "portal.foot": "Sua senha fica com o Lichess ou o Google. O SavorChess nunca a vê.",

    "oss.title": "Código aberto, sobre os ombros do Lichess",
    "oss.body": "O SavorChess é construído com bibliotecas de código aberto criadas pelo projeto Lichess — chessground (o tabuleiro) e chessops (as regras) — ambas sob a licença GPL-3.0-or-later. Em troca, o SavorChess é — e sempre será — software livre sob a mesma licença. O código-fonte é público.",
    "oss.badge.open": "Código aberto",
    "oss.badge.free": "Livre para sempre",
    "oss.link.lichess": "O projeto que nos serve de base",
    "oss.link.cg": "A biblioteca do tabuleiro",
    "oss.link.co": "O motor de regras",
    "oss.link.src": "Repositório do código-fonte",

    "footer.legal": "Sem vínculo oficial ou endosso do Lichess. Feito com amor pelo jogo.",
    "footer.license": "Distribuído sob a licença GPL-3.0-or-later.",
    "footer.privacy": "Privacidade",

    "auth.cancelled": "O login foi cancelado. Você pode tentar de novo.",
    "auth.invalid": "Este link de login expirou ou é inválido. Comece novamente por esta página.",
    "auth.unavailable": "Não foi possível concluir o login. Tente novamente em instantes.",
    "auth.expired": "Sua sessão terminou. Entre novamente para voltar aos estudos.",
    "auth.deleted": "Sua conta foi excluída.",
  },
};

const STORAGE_LANG = "savorchess.lang";

const state = {
  lang: "en",
  authMessage: "",
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const t = (key) => I18N[state.lang][key] ?? I18N.en[key] ?? key;

function applyI18n() {
  document.documentElement.lang = state.lang;
  document.documentElement.dataset.lang = state.lang;

  $$("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });

  const note = $("#form-note");
  note.hidden = !state.authMessage;
  note.textContent = state.authMessage ? t(state.authMessage) : "";

  // Language buttons
  $$("[data-set-lang]").forEach((b) =>
    b.classList.toggle("is-active", b.dataset.setLang === state.lang)
  );

  // title/description
  document.title =
    state.lang === "pt"
      ? "SavorChess — Estude xadrez com prazer e rigor"
      : "SavorChess — Study chess with pleasure and rigor";
  const md = $('meta[name="description"]');
  if (md)
    md.setAttribute(
      "content",
      state.lang === "pt"
        ? "SavorChess: estude partidas completas de xadrez com tabuleiro congelado, sem spoilers, métodos clássicos de Grandes Mestres e uma engine que pontua suas decisões. Livre e de código aberto."
        : I18N.en["oss.body"]
    );
}

function setLang(lang) {
  state.lang = lang === "pt" ? "pt" : "en";
  try {
    localStorage.setItem(STORAGE_LANG, state.lang);
  } catch {}
  applyI18n();
}

function init() {
  // Saved language
  let saved;
  try {
    saved = localStorage.getItem(STORAGE_LANG);
  } catch {}
  if (!saved) {
    saved = (navigator.language || "en").toLowerCase().startsWith("pt") ? "pt" : "en";
  }
  state.lang = saved === "pt" ? "pt" : "en";
  const url = new URL(location.href);
  const login = $("#login-dialog");
  const key = `auth.${url.searchParams.get("auth")}`;
  if (Object.hasOwn(I18N.en, key)) {
    state.authMessage = key;
    url.searchParams.delete("auth");
    history.replaceState(null, "", url);
  }

  // listeners
  $$("[data-set-lang]").forEach((b) =>
    b.addEventListener("click", () => setLang(b.dataset.setLang))
  );
  $("#login-open").addEventListener("click", () => login.showModal());
  $("#login-close").addEventListener("click", () => login.close());

  fetch("/auth/providers", { headers: { Accept: "application/json" } })
    .then((r) => (r.ok ? r.json() : {}))
    .then((p) => { $("#login-google").hidden = !p.google; })
    .catch(() => {});

  $("#year").textContent = new Date().getFullYear();

  applyI18n();
  if (state.authMessage) login.showModal();
}

document.addEventListener("DOMContentLoaded", init);
