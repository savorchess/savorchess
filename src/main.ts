import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';
import './styles/main.css';
import { startApp } from './ui/app';
import { initLanguage, isLanguage, language, LANGUAGES, msg, onLanguageChange, setLanguage } from './i18n/index';
import { useLichessWorkspace, usePortalWorkspace } from './storage/workspace';
import { PortalLibrary } from './storage/portal-library';

async function readAccount(): Promise<{ id: string; username: string; library: boolean } | null> {
  const response = await fetch('/auth/session', { cache: 'no-store' });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Session unavailable.');
  return response.json();
}

function showLibraryStatus(library: PortalLibrary, app: HTMLElement): void {
  const status = document.createElement('div');
  status.className = 'gs-library-status';
  const message = document.createElement('span');
  message.setAttribute('role', 'status');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'gs-btn small';
  status.append(message, retry);
  app.before(status);
  let show = () => {};
  library.onStatus((state) => {
    show = () => {
      message.textContent = msg.library.status[state];
      retry.hidden = state !== 'offline' && state !== 'busy' && state !== 'conflict';
      retry.textContent = state === 'conflict' ? msg.library.openServerVersion : msg.library.retry;
      retry.onclick = state === 'conflict' ? () => {
        if (window.confirm(msg.library.confirmDiscardDraft)) library.openServerVersion();
      } : () => library.retry();
    };
    show();
  });
  onLanguageChange(() => show());
}

function showSessionBar(): void {
  const select = document.getElementById('language-select') as HTMLSelectElement;
  select.replaceChildren(...LANGUAGES.map(({ code, name }) => {
    const option = new Option(name, code);
    option.lang = code;
    return option;
  }));
  select.addEventListener('change', () => {
    if (isLanguage(select.value)) void setLanguage(select.value).then(() => { select.value = language; });
    select.blur(); // Return arrow-key control to game navigation.
  });
  const translate = () => {
    document.documentElement.lang = msg.locale;
    document.title = location.pathname === '/portal/' ? 'SavorChess' : msg.session.localTitle;
    select.value = language;
    select.setAttribute('aria-label', msg.session.language);
    document.querySelector('#portal-logout button')!.textContent = msg.session.signOut;
  };
  onLanguageChange(translate);
  translate();
  document.body.classList.add('sv-with-bar');
  document.getElementById('session-bar')!.hidden = false;
}

async function boot(): Promise<void> {
  const appRoot = document.getElementById('app');
  if (!appRoot) return;
  const entry = new URL(location.href);
  const giftLanguage = entry.pathname === '/portal/' && entry.searchParams.get('gift-language');
  const giftStudy = entry.pathname === '/portal/' ? entry.searchParams.get('gift-study') ?? undefined : undefined;
  if (isLanguage(giftLanguage)) {
    await setLanguage(giftLanguage);
    entry.searchParams.delete('gift-language');
    entry.searchParams.delete('gift-study');
    history.replaceState(history.state, '', entry);
  } else await initLanguage();
  if (location.pathname === '/portal/') {
    const account = await readAccount().catch(() => undefined);
    if (account === undefined) { location.replace('/landing/?auth=unavailable'); return; }
    if (!account) { location.replace('/landing/?auth=expired'); return; }
    showSessionBar();

    if (account.library) {
      try {
        const library = await PortalLibrary.open(account.id);
        usePortalWorkspace(account.id, library);
        showLibraryStatus(library, appRoot);
      } catch {
        const failure = () => { appRoot.textContent = msg.library.openFailed; };
        onLanguageChange(failure);
        failure();
        return;
      }
    } else useLichessWorkspace(account.id);
    document.getElementById('portal-account')!.textContent = account.username;
    document.getElementById('portal-logout')!.hidden = false;
    const checkSession = async () => {
      try {
        const current = await readAccount();
        if (!current) location.replace('/landing/?auth=expired');
        else if (current.id !== account.id) location.reload();
      } catch { /* Local study remains available during a network interruption. */ }
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void checkSession(); });
    window.addEventListener('pageshow', (event) => { if (event.persisted) void checkSession(); });
  } else showSessionBar();

  startApp(appRoot, giftStudy);
}

void boot();
