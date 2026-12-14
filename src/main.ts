import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import './styles/main.css';
import './styles/appearance.css';
import { startApp } from './ui/app';
import { initLanguage, isLanguage, language, LANGUAGES, msg, onLanguageChange, setLanguage } from './i18n/index';
import { useLichessWorkspace, usePortalWorkspace } from './storage/workspace';
import { PortalLibrary } from './storage/portal-library';

type Account = { id: string; username: string; library: boolean; providers?: string[] };

async function readAccount(): Promise<Account | null> {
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

async function showLinkOption(account: Account): Promise<void> {
  const link = document.getElementById('portal-link-account') as HTMLAnchorElement;
  const owned = account.providers ?? [];
  if (owned.length !== 1) return;
  const target = owned[0] === 'lichess' ? 'google' : 'lichess';
  if (target === 'google') {
    const available = await fetch('/auth/providers').then((response) => response.json()).catch(() => ({}));
    if (!available.google) return;
  }
  link.href = `/auth/link/${target}?to=portal`;
  const label = () => { link.textContent = target === 'google' ? msg.session.linkGoogle : msg.session.linkLichess; };
  onLanguageChange(label);
  label();
  link.hidden = false;
}

function showDeleteOption(account: Account): void {
  if (!account.library) return;
  const open = document.getElementById('portal-delete-account') as HTMLButtonElement;
  const dialog = document.getElementById('portal-delete-dialog') as HTMLDialogElement;
  const input = document.getElementById('portal-delete-input') as HTMLInputElement;
  const confirm = document.getElementById('portal-delete-confirm') as HTMLButtonElement;
  const cancel = document.getElementById('portal-delete-cancel') as HTMLButtonElement;
  const error = document.getElementById('portal-delete-error')!;
  const label = () => {
    const text = msg.session.deleteAccount;
    open.textContent = text.open;
    document.getElementById('portal-delete-title')!.textContent = text.title;
    document.getElementById('portal-delete-warning')!.textContent = text.warning;
    document.getElementById('portal-delete-prompt')!.textContent = text.prompt;
    cancel.textContent = text.cancel;
    confirm.textContent = text.confirm;
  };
  onLanguageChange(label);
  label();
  open.hidden = false;
  open.onclick = () => {
    input.value = '';
    confirm.disabled = true;
    error.textContent = '';
    dialog.showModal();
    input.focus();
  };
  cancel.onclick = () => dialog.close();
  input.oninput = () => { confirm.disabled = input.value.trim() !== account.username; };
  document.getElementById('portal-delete-form')!.addEventListener('submit', (event) => {
    event.preventDefault();
    if (input.value.trim() !== account.username) return;
    confirm.disabled = true;
    fetch('/auth/delete', { method: 'POST', cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error('Delete failed.');
        // The library lives on the server; leave nothing of it in this browser.
        location.replace('/landing/?auth=deleted');
      })
      .catch(() => { error.textContent = msg.session.deleteAccount.failed; confirm.disabled = false; });
  });
}

type InboxMessage = { id: string; title: string; body: string; created_at: string; read: boolean };

/** Bell with the unread count; opening the list shows the administrator's messages and marks them read. */
function showMessages(account: Account): void {
  if (!account.library) return;
  const open = document.getElementById('portal-messages') as HTMLButtonElement;
  const label = document.getElementById('portal-messages-label')!;
  const badge = document.getElementById('portal-messages-count')!;
  const dialog = document.getElementById('portal-messages-dialog') as HTMLDialogElement;
  const list = document.getElementById('portal-messages-list')!;
  const empty = document.getElementById('portal-messages-empty')!;
  let unread = 0;
  let items: InboxMessage[] = [];
  const draw = () => {
    const text = msg.session.messages;
    label.textContent = text.open;
    open.setAttribute('aria-label', text.openWithUnread(unread));
    badge.hidden = unread === 0;
    badge.textContent = String(unread);
    document.getElementById('portal-messages-title')!.textContent = text.title;
    document.getElementById('portal-messages-close')!.textContent = text.close;
    empty.hidden = items.length > 0;
    empty.textContent = text.empty;
    list.replaceChildren(...items.map((item) => {
      const entry = document.createElement('li');
      entry.className = item.read ? '' : 'unread';
      const heading = document.createElement('strong');
      heading.textContent = item.title;
      const date = document.createElement('time');
      date.dateTime = item.created_at;
      date.textContent = new Date(item.created_at).toLocaleDateString(msg.locale);
      const body = document.createElement('p');
      body.textContent = item.body;
      entry.append(heading, ' ', date, body);
      return entry;
    }));
  };
  const refresh = async () => {
    try {
      const response = await fetch('/api/messages', { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json() as { unread: number; items: InboxMessage[] };
      unread = data.unread;
      items = data.items;
      draw();
    } catch { /* The inbox is optional; try again on the next visit to the tab. */ }
  };
  onLanguageChange(draw);
  open.hidden = false;
  draw();
  open.onclick = () => {
    draw();
    dialog.showModal();
    if (unread > 0) {
      fetch('/api/messages/read', { method: 'POST', cache: 'no-store' })
        .then((response) => { if (response.ok) { unread = 0; badge.hidden = true; open.setAttribute('aria-label', msg.session.messages.openWithUnread(0)); } })
        .catch(() => {});
    }
  };
  document.getElementById('portal-messages-close')!.onclick = () => dialog.close();
  dialog.addEventListener('close', () => { items = items.map((item) => ({ ...item, read: true })); draw(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !dialog.open) void refresh(); });
  void refresh();
}

function showLinkStatus(): void {
  const entry = new URL(location.href);
  const status = entry.searchParams.get('link');
  if (!status) return;
  entry.searchParams.delete('link');
  history.replaceState(history.state, '', entry);
  if (!Object.hasOwn(msg.session.linkStatus, status)) return;
  const note = document.getElementById('portal-link-status')!;
  const show = () => { note.textContent = msg.session.linkStatus[status as keyof typeof msg.session.linkStatus]; };
  onLanguageChange(show);
  show();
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
    const methods = (account.providers ?? []).map((provider) => (provider === 'google' ? 'Google' : provider === 'lichess' ? 'Lichess' : provider));
    document.getElementById('portal-account')!.textContent = methods.length ? `${account.username} · ${methods.join(' + ')}` : account.username;
    showLinkStatus();
    void showLinkOption(account);
    showDeleteOption(account);
    showMessages(account);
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
