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
      conflict: (other) => `Já existe uma conta SavorChess com este acesso do ${other}. Não foi possível mostrar a opção de unir as contas agora: recarregue esta página (Ctrl+Shift+R) ou comece de novo pelo botão ao lado do seu nome. Se preferir, continue com contas separadas.`,
      cancelled: 'A vinculação foi cancelada. Você pode tentar de novo ou continuar sem vincular.',
      invalid: 'Não foi possível concluir a vinculação. Tente novamente ou continue sem vincular.',
      unavailable: 'Não foi possível vincular agora. Tente novamente em instantes ou continue sem vincular.',
      'same-provider': 'Não é possível unir: as duas contas já têm acessos diferentes do mesmo tipo. Continue com contas separadas.',
      'too-large': 'Não é possível unir: as duas bibliotecas juntas passariam do limite do SavorChess. Continue com contas separadas.',
      gone: 'O pedido de união expirou. Comece de novo pelo botão ao lado do seu nome, ou continue com contas separadas.',
    },
    merge: {
      title: 'Unir as duas contas?',
      intro: (other) => `Você já usa o SavorChess com este acesso do ${other}, em outra conta. Compare as duas:`,
      account: (label, a) => `${label}: ${a.name} (${a.providers.join(' + ')}), ${a.studies} ${a.studies === 1 ? 'estudo' : 'estudos'} e ${a.chapters} ${a.chapters === 1 ? 'capítulo' : 'capítulos'}`,
      current: 'Conta em que você está',
      found: 'Conta encontrada',
      result: (name) => `Ao unir, os estudos das duas ficam juntos em uma só conta chamada «${name}», e você entra pelos dois acessos.`,
      warning: 'Nenhum estudo é apagado, mas a união não pode ser desfeita.',
      confirm: 'Unir as contas',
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
      conflict: (other) => `A SavorChess account already exists with this ${other} sign-in. The option to merge the accounts could not be shown right now: reload this page (Ctrl+Shift+R) or start again from the button next to your name. If you prefer, continue with separate accounts.`,
      cancelled: 'Linking was cancelled. You can try again or continue without linking.',
      invalid: 'Linking could not be completed. Try again or continue without linking.',
      unavailable: 'Linking is unavailable right now. Try again shortly or continue without linking.',
      'same-provider': 'These accounts cannot be merged: both already have different sign-ins of the same kind. Continue with separate accounts.',
      'too-large': 'These accounts cannot be merged: the two libraries together would exceed the SavorChess limit. Continue with separate accounts.',
      gone: 'The merge request expired. Start again from the button next to your name, or continue with separate accounts.',
    },
    merge: {
      title: 'Merge the two accounts?',
      intro: (other) => `You already use SavorChess with this ${other} sign-in, in another account. Compare the two:`,
      account: (label, a) => `${label}: ${a.name} (${a.providers.join(' + ')}), ${a.studies} ${a.studies === 1 ? 'study' : 'studies'} and ${a.chapters} ${a.chapters === 1 ? 'chapter' : 'chapters'}`,
      current: 'The account you are in',
      found: 'The account found',
      result: (name) => `Merging puts the studies of both together in a single account named «${name}», and you sign in with both methods.`,
      warning: 'No study is deleted, but merging cannot be undone.',
      confirm: 'Merge the accounts',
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
if (status === 'conflict' || status === 'same-provider' || status === 'too-large' || status === 'gone') {
  $('link-start').hidden = true;
  $('link-intro').hidden = true;
  $('link-benefits').hidden = true;
  if (status !== 'conflict') {
    $('link-title').textContent = text.conflictTitle;
    $('link-skip-label').textContent = text.skipSeparate;
  }
}
if (status === 'conflict') {
  // Offer the merge only when the server still remembers that this person proved control of both sign-ins.
  fetch('/auth/link/preview', { headers: { Accept: 'application/json' } })
    .then((response) => (response.ok ? response.json() : null))
    .then((preview) => {
      if (!preview) return;
      const t = text.merge;
      $('link-title').textContent = t.title;
      $('link-note').hidden = true;
      $('link-merge-intro').textContent = t.intro(NAMES[other]);
      $('link-merge-accounts').replaceChildren(...[[t.current, preview.mine], [t.found, preview.other]].map(([label, account]) =>
        Object.assign(document.createElement('li'), { textContent: t.account(label, { ...account, providers: account.providers.map((p) => NAMES[p] ?? p) }) })));
      if (preview.blocked) {
        $('link-merge-result').hidden = true;
        $('link-merge-warning').textContent = text.notes[preview.blocked];
      } else {
        $('link-merge-result').textContent = t.result(preview.name);
        $('link-merge-warning').textContent = t.warning;
        $('link-merge').action = `/auth/link/merge?to=${to}`;
        $('link-merge-label').textContent = t.confirm;
        $('link-merge').hidden = false;
      }
      $('link-merge-box').hidden = false;
    })
    .catch(() => {});
}
