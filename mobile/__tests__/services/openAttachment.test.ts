jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-file-system/legacy', () => ({ cacheDirectory: 'file:///cache/', createDownloadResumable: jest.fn(), copyAsync: jest.fn(), deleteAsync: jest.fn() }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));
jest.mock('../../src/config', () => ({ getApiBaseUrl: () => 'https://files.example' }));
jest.mock('../../src/services/auth', () => ({ getAccessToken: jest.fn(), getAccessTokenSync: () => 'token', refreshAccessToken: jest.fn() }));

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { getAccessToken, refreshAccessToken } from '../../src/services/auth';
import { openAttachment } from '../../src/services/openAttachment';
import { clearSession, setSession } from '../../src/services/session';
import { setHistoryPrivacyReady, setHistoryLocked, setHistoryPrivacySuspended } from '../../src/services/historyPrivacy';

const attachment = { uid: 'file', url: 'https://files.example/api/v1/attachments/files/file/preview', type: 'file', originalFilename: '../private.pdf', mimeType: 'application/pdf' };
const download = jest.fn();
const cancel = jest.fn();
beforeEach(() => {
  jest.clearAllMocks(); clearSession(); setSession('https://files.example', 1);
  setHistoryPrivacyReady(true); setHistoryLocked(false);
  (Sharing.isAvailableAsync as jest.Mock).mockResolvedValue(true);
  (Sharing.shareAsync as jest.Mock).mockResolvedValue(undefined);
  (getAccessToken as jest.Mock).mockResolvedValue('secret-token');
  (refreshAccessToken as jest.Mock).mockResolvedValue(true);
  (FileSystem.deleteAsync as jest.Mock).mockResolvedValue(undefined);
  download.mockReset().mockResolvedValue({ status: 200, uri: 'file:///cache/private.pdf' });
  cancel.mockReset().mockResolvedValue(undefined);
  (FileSystem.createDownloadResumable as jest.Mock).mockImplementation(() => ({ downloadAsync: download, cancelAsync: cancel }));
});
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

test('downloads same-server private files with auth headers then opens only the local file', async () => {
  await openAttachment(attachment);
  expect(FileSystem.createDownloadResumable).toHaveBeenCalledWith(attachment.url, expect.stringMatching(/^file:\/\/\/cache\/attachment_.*private\.pdf$/), { headers: { Authorization: 'Bearer secret-token' } });
  expect(Sharing.shareAsync).toHaveBeenCalledWith('file:///cache/private.pdf', { mimeType: 'application/pdf', dialogTitle: '打开附件' });
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(expect.stringMatching(/^file:\/\/\/cache\/attachment_/), { idempotent: true });
  expect((FileSystem.createDownloadResumable as jest.Mock).mock.calls[0][1]).not.toContain('/../');
});

test.each(['https://external.example/download.pdf', 'https://files.example.evil.test/api/file', 'https://files.example:8443/api/file', 'https://files.example/public/file'])('never sends credentials outside the current API: %s', async url => {
  await openAttachment({ ...attachment, url });
  expect(getAccessToken).not.toHaveBeenCalled();
  expect(FileSystem.createDownloadResumable).toHaveBeenCalledWith(url, expect.any(String), {});
});

test('refreshes once on an authenticated download rejection', async () => {
  download.mockResolvedValueOnce({ status: 401 }).mockResolvedValueOnce({ status: 200, uri: 'file:///cache/ready.pdf' });
  await openAttachment(attachment);
  expect(refreshAccessToken).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledTimes(2);
  expect(Sharing.shareAsync).toHaveBeenCalledWith('file:///cache/ready.pdf', expect.anything());
});

test.each(['lock', 'account', 'background'] as const)('cancels a download on %s and never opens a stale file', async reason => {
  let started!: () => void;
  const sending = new Promise<void>(resolve => { started = resolve; });
  download.mockImplementationOnce(() => { started(); return new Promise(() => {}); });
  const pending = openAttachment(attachment);
  const rejected = expect(pending).rejects.toThrow(reason === 'account' ? '已切换' : '已锁定');
  await sending;
  if (reason === 'lock') setHistoryLocked(true);
  else if (reason === 'background') setHistoryPrivacySuspended(true);
  else setSession('https://files.example', 2);
  await rejected;
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).toHaveBeenCalled();
});

test('a stalled native download times out even if the platform ignores cancellation', async () => {
  jest.useFakeTimers();
  download.mockImplementationOnce(() => new Promise(() => {}));
  const pending = openAttachment(attachment);
  const rejected = expect(pending).rejects.toThrow('下载超时');
  await jest.advanceTimersByTimeAsync(30_000);
  await rejected;
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
});

test('failed downloads are not opened and clean up temporary files', async () => {
  download.mockResolvedValueOnce({ status: 403 });
  await expect(openAttachment(attachment)).rejects.toThrow('附件下载失败');
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).toHaveBeenCalled();
});

test('cleans a late download completion after privacy cancellation without opening it', async () => {
  let started!: () => void;
  let finish!: (value: unknown) => void;
  const sending = new Promise<void>(resolve => { started = resolve; });
  download.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; started(); }));
  const pending = openAttachment(attachment);
  const rejected = expect(pending).rejects.toThrow('已锁定');
  await sending;
  setHistoryLocked(true);
  await rejected;
  (FileSystem.deleteAsync as jest.Mock).mockClear();
  finish({ status: 200, uri: 'file:///cache/late.pdf' });
  await new Promise<void>(resolve => { setImmediate(resolve); });
  expect(FileSystem.deleteAsync).toHaveBeenCalled();
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
});

test('local retained files bypass network and are not deleted by temporary cleanup', async () => {
  await openAttachment({ ...attachment, url: 'file:///documents/retained.pdf' });
  expect(FileSystem.createDownloadResumable).not.toHaveBeenCalled();
  expect(Sharing.shareAsync).toHaveBeenCalledWith('file:///documents/retained.pdf', expect.anything());
  expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
});

describe('Android content provider attachments', () => {
  const url = 'content://com.android.providers.downloads.documents/document/42';
  const copy = FileSystem.copyAsync as jest.Mock;
  const originalOS = Platform.OS;
  beforeEach(() => { Platform.OS = 'android'; copy.mockReset().mockResolvedValue(undefined); });
  afterEach(() => { Platform.OS = originalOS; });

  test('shares the private cache copy and deletes only that copy', async () => {
    await openAttachment({ ...attachment, url });
    const { to } = copy.mock.calls[0][0];
    expect(copy).toHaveBeenCalledWith({ from: url, to: expect.stringMatching(/^file:\/\/\/cache\/attachment_[^/]*private\.pdf$/) });
    expect(Sharing.shareAsync).toHaveBeenCalledWith(to, { mimeType: 'application/pdf', dialogTitle: '打开附件' });
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(1);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(to, { idempotent: true });
    expect(FileSystem.createDownloadResumable).not.toHaveBeenCalled();
    expect(getAccessToken).not.toHaveBeenCalled();
  });

  test('cleans up a partial copy after a provider read failure', async () => {
    copy.mockRejectedValueOnce(new Error('provider read failed'));
    await expect(openAttachment({ ...attachment, url })).rejects.toThrow('provider read failed');
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(copy.mock.calls[0][0].to, { idempotent: true });
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
  });

  test.each(['lock', 'background', 'account', 'timeout'])('cleans up even if the copy finishes after %s', async reason => {
    jest.useFakeTimers();
    let finish!: () => void;
    let started!: () => void;
    const copying = new Promise<void>(resolve => { started = resolve; });
    copy.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; started(); }));
    const pending = openAttachment({ ...attachment, url });
    const rejected = expect(pending).rejects.toThrow(reason === 'timeout' ? '读取超时' : reason === 'account' ? '已切换' : '已锁定');
    await copying;
    if (reason === 'timeout') await jest.advanceTimersByTimeAsync(30_000);
    else if (reason === 'lock') setHistoryLocked(true);
    else if (reason === 'background') setHistoryPrivacySuspended(true);
    else setSession('https://files.example', 2);
    await rejected;
    const cleanup = [copy.mock.calls[0][0].to, { idempotent: true }];
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(...cleanup);
    (FileSystem.deleteAsync as jest.Mock).mockClear();
    finish();
    await jest.advanceTimersByTimeAsync(0);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(...cleanup);
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
  });
});
