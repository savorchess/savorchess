// Onboarding step: offer to add the other sign-in method (Lichess <-> Google).
const NAMES = { lichess: 'Lichess', google: 'Google' };
const TEXT = {
  pt: {
    title: (other) => `Facilite o seu acesso: vincule o ${other}`,
    intro: {
      lichess: 'Você entrou com o Lichess. Se você tem uma conta Google, vincule-a agora para entrar por qualquer um dos dois.',
      google: 'Você entrou com o Google. Se você joga no Lichess, vincule o seu usuário agora para entrar por qualquer um dos dois.',
    },
    benefits: {
      lichess: [
        'Mais fácil de entrar: use o método que estiver à mão.',
        'Sem contas duplicadas: seus estudos ficam em um só lugar.',
        'Privacidade: não guardamos o seu e-mail e nunca enviaremos e-mail para você. Do Google guardamos só um identificador e o nome, e o nome da conta continua sendo o do Lichess.',
      ],
      google: [
        'Mais fácil de entrar: use o método que estiver à mão.',
        'Sem contas duplicadas: seus estudos ficam em um só lugar.',
        'Privacidade: do Lichess guardamos só o nome de usuário e um identificador. Não pedimos autorização para consultar seus dados no Lichess (partidas, e-mail, preferências). O nome da conta passará a ser o seu usuário do Lichess.',
      ],
    },
    conflictTitle: 'Esta conta já existe',
    start: (other) => `Vincular ${other}`,
    skip: 'Agora não',
    skipSeparate: 'Continuar com contas separadas',
    notes: {
      conflict: (other) => `Já existe uma conta SavorChess com este acesso do ${other}. A união de contas ainda não está disponível: por ora você pode continuar com contas separadas e vincular mais tarde.`,
      cancelled: 'A vinculação foi cancelada. Você pode tentar de novo ou continuar sem vincular.',
      invalid: 'Não foi possível concluir a vinculação. Tente novamente ou continue sem vincular.',
      unavailable: 'Não foi possível vincular agora. Tente novamente em instantes ou continue sem vincular.',
    },
  },
  en: {
    title: (other) => `Make signing in easier: link ${other}`,
    intro: {
      lichess: 'You signed in with Lichess. If you have a Google account, link it now to sign in with either one.',
      google: 'You signed in with Google. If you play on Lichess, link your username now to sign in with either one.',
    },
    benefits: {
      lichess: [
        'Easier sign-in: use whichever method is at hand.',
        'No duplicate accounts: your studies stay in one place.',
        'Privacy: we do not store your e-mail address and will never e-mail you. From Google we keep only an identifier and the name, and the account name stays your Lichess name.',
      ],
      google: [
        'Easier sign-in: use whichever method is at hand.',
        'No duplicate accounts: your studies stay in one place.',
        'Privacy: from Lichess we keep only your username and an identifier. We do not ask permission to read your Lichess data (games, e-mail, preferences). The account name will become your Lichess username.',
      ],
    },
    conflictTitle: 'This account already exists',
    start: (other) => `Link ${other}`,
    skip: 'Not now',
    skipSeparate: 'Continue with separate accounts',
    notes: {
      conflict: (other) => `A SavorChess account already exists with this ${other} sign-in. Merging accounts is not available yet: for now you can continue with separate accounts and link later.`,
      cancelled: 'Linking was cancelled. You can try again or continue without linking.',
      invalid: 'Linking could not be completed. Try again or continue without linking.',
      unavailable: 'Linking is unavailable right now. Try again shortly or continue without linking.',
    },
  },
};

const params = new URLSearchParams(location.search);
const from = params.get('from') === 'google' ? 'google' : 'lichess';
const other = from === 'google' ? 'lichess' : 'google';
const to = params.get('to') === 'portal' ? 'portal' : 'presente';
const status = params.get('status');
let saved;
try { saved = localStorage.getItem('savorchess.lang'); } catch { /* Use the browser language. */ }
const lang = (saved ?? navigator.language ?? 'en').toLowerCase().startsWith('pt') ? 'pt' : 'en';
const text = TEXT[lang];
const $ = (id) => document.getElementById(id);

document.documentElement.lang = lang === 'pt' ? 'pt-BR' : 'en';
$('link-title').textContent = status === 'conflict' ? text.conflictTitle : text.title(NAMES[other]);
$('link-intro').textContent = text.intro[from];
$('link-benefits').replaceChildren(...text.benefits[from].map((line) => Object.assign(document.createElement('li'), { textContent: line })));
$('link-start-label').textContent = text.start(NAMES[other]);
$('link-start').href = `/auth/link/${other}?to=${to}`;
$('link-skip').action = `/auth/link/skip?to=${to}`;
$('link-skip-label').textContent = status === 'conflict' ? text.skipSeparate : text.skip;
if (status && Object.hasOwn(text.notes, status)) {
  $('link-note').textContent = status === 'conflict' ? text.notes.conflict(NAMES[other]) : text.notes[status];
  $('link-note').hidden = false;
}
if (status === 'conflict') {
  $('link-start').hidden = true;
  $('link-intro').hidden = true;
  $('link-benefits').hidden = true;
}
