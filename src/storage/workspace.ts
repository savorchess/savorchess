let prefix = '';
let filePrefix = '';

export function useLichessWorkspace(accountId: string): void {
  prefix = `savorchess:lichess:${accountId}:`;
  filePrefix = prefix;
}

export function workspaceKey(key: string): string {
  return prefix + key;
}

type StudyStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;
let remoteStorage: StudyStorage | undefined;

export function usePortalWorkspace(accountId: string, storage: StudyStorage): void {
  prefix = '';
  filePrefix = `savorchess:portal:${accountId}:`;
  remoteStorage = storage;
}

export function workspaceFileKey(key: string): string {
  return filePrefix + key;
}

export function isPortalWorkspace(): boolean {
  return remoteStorage !== undefined;
}

export function studyStorage(): StudyStorage {
  return remoteStorage ?? localStorage;
}
