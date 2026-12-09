import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  enqueueSubmission,
  listOutbox,
  drainOutbox,
  retrySubmission,
  resolveSubmission,
  cancelSubmission,
  discardSubmission,
  reviseSubmission,
  MAX_AUTO_ATTEMPTS,
} from '../../src/services/outbox';
import { setSession, clearSession, getSession } from '../../src/services/session';
import { bbtalkApi } from '../../src/services/api/bbtalkApi';
import { uploadRetainedMedia } from '../../src/services/pendingMedia';
import { listDrafts, readDraft, restoreOutboxDraft, writeDraft } from '../../src/services/drafts';
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../../src/services/api/bbtalkApi', () => ({ bbtalkApi: { createBBTalk: jest.fn(), updateBBTalk: jest.fn(), getBBTalk: jest.fn(), submissionStatus: jest.fn() } }));
jest.mock('../../src/services/pendingMedia', () => ({ uploadRetainedMedia: jest.fn() }));
const record = { id: 'record', content: '地铁上的记录', visibility: 'private', tags: [], attachments: [], context: {}, updatedAt: 'v2' };
const input = () => ({ payload: { content: '地铁上的记录', visibility: 'private' as const, tags: [], attachments: [] }, pendingMedia: [], sourceDraftKey: `compose_draft:${getSession().scope}` });
beforeEach(async () => {
  jest.clearAllMocks(); Object.values(bbtalkApi).forEach(fn => (fn as jest.Mock).mockReset());
  (uploadRetainedMedia as jest.Mock).mockReset();
  await AsyncStorage.clear(); clearSession(); setSession('https://outbox.example', 'owner');
});

test('persists before sending and reuses the same create identity after a lost response', async () => {
  const entry = await enqueueSubmission(input());
  expect((await listOutbox())[0].state).toBe('queued');
  expect(bbtalkApi.createBBTalk).not.toHaveBeenCalled();
  (bbtalkApi.createBBTalk as jest.Mock).mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce(record);
  await drainOutbox();
  expect((await listOutbox())[0].state).toBe('queued');
  await drainOutbox();
  expect((await listOutbox())[0]).toMatchObject({ state: 'synced', record });
  expect((bbtalkApi.createBBTalk as jest.Mock).mock.calls.map(call => call[0].submissionKey)).toEqual([entry.id, entry.id]);
});

test('single worker persists uploaded attachments and retries without uploading them again', async () => {
  const media = { id: 'photo', uri: 'file:///photo', mime: 'image/jpeg', name: 'photo.jpg' };
  const uploaded = { uid: 'photo', type: 'image', url: '/photo' };
  await enqueueSubmission({ ...input(), pendingMedia: [media] });
  (uploadRetainedMedia as jest.Mock).mockResolvedValue(uploaded);
  (bbtalkApi.createBBTalk as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(record);
  await Promise.all([drainOutbox(), drainOutbox()]);
  expect((await listOutbox())[0].pendingMedia).toEqual([]);
  await drainOutbox();
  expect(uploadRetainedMedia).toHaveBeenCalledTimes(1);
  expect((bbtalkApi.createBBTalk as jest.Mock).mock.calls.at(-1)[0].attachments).toEqual([uploaded]);
});

test('conflicts preserve both versions and never retry until explicitly resolved', async () => {
  const entry = await enqueueSubmission({ ...input(), recordId: 'record', expectedUpdatedAt: 'v1' });
  (bbtalkApi.updateBBTalk as jest.Mock).mockRejectedValueOnce({ code: 'edit_conflict', status: 409, current: { ...record, content: '另一端修改' } });
  await drainOutbox(); await drainOutbox();
  expect(bbtalkApi.updateBBTalk).toHaveBeenCalledTimes(1);
  expect((await listOutbox())[0]).toMatchObject({ state: 'conflict', payload: { content: '地铁上的记录' }, conflict: { content: '另一端修改' } });
  await retrySubmission(entry.id, 'v2');
  (bbtalkApi.updateBBTalk as jest.Mock).mockResolvedValueOnce(record);
  await drainOutbox();
  expect((bbtalkApi.updateBBTalk as jest.Mock).mock.calls.at(-1)[2]).toBe('v2');
  expect((await listOutbox())[0].state).toBe('synced');
});

test('switching accounts during upload stops the old submission and preserves it for its owner', async () => {
  const owner = getSession();
  await enqueueSubmission({ ...input(), pendingMedia: [{ id: 'p', uri: 'file:///p', name: 'p.jpg', mime: 'image/jpeg' }] });
  (uploadRetainedMedia as jest.Mock).mockImplementation(async () => { setSession('https://outbox.example', 'other'); return { uid: 'p' }; });
  await drainOutbox(owner);
  expect(bbtalkApi.createBBTalk).not.toHaveBeenCalled();
  expect(await listOutbox()).toEqual([]);
  setSession('https://outbox.example', 'owner');
  expect((await listOutbox())[0].pendingMedia).toHaveLength(1);
});

test('disk failure rejects enqueue and sends nothing; validation errors remain actionable', async () => {
  (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
  await expect(enqueueSubmission(input())).rejects.toThrow('disk full');
  expect(bbtalkApi.createBBTalk).not.toHaveBeenCalled();
  await enqueueSubmission(input());
  (bbtalkApi.createBBTalk as jest.Mock).mockRejectedValue({ status: 422, message: '正文过长' });
  await drainOutbox(); await drainOutbox();
  expect(bbtalkApi.createBBTalk).toHaveBeenCalledTimes(1);
  expect((await listOutbox())[0]).toMatchObject({ state: 'failed', error: '正文过长' });
});

test('canceling an unsent entry preserves a recoverable draft and never sends it', async () => {
  const media = { id: 'local', uri: 'file:///local', name: 'local.jpg', mime: 'image/jpeg' };
  const entry = await enqueueSubmission({ ...input(), pendingMedia: [media] });
  expect(await resolveSubmission(entry.id, 'cancel')).toBe('draft');
  expect(await listOutbox()).toEqual([]);
  const key = `compose_draft:${getSession().scope}:locked:outbox_${entry.id}`;
  expect(JSON.parse((await AsyncStorage.getItem(key))!)).toMatchObject({ content: record.content, pendingMedia: [media] });
  await drainOutbox();
  expect(bbtalkApi.createBBTalk).not.toHaveBeenCalled();
});

test('a lost create response is verified before cancellation and reports existing server success', async () => {
  const entry = await enqueueSubmission(input());
  (bbtalkApi.createBBTalk as jest.Mock).mockRejectedValueOnce(new Error('lost response'));
  await drainOutbox();
  (bbtalkApi.submissionStatus as jest.Mock).mockResolvedValueOnce(record);
  expect(await resolveSubmission(entry.id, 'cancel')).toBe('synced');
  expect(bbtalkApi.submissionStatus).toHaveBeenCalledWith(entry.id);
  expect((await listOutbox())[0]).toMatchObject({ state: 'synced', record });
});

test('canceling a failed entry preserves its newer saved revision as a standalone draft', async () => {
  const entry = await enqueueSubmission(input());
  (bbtalkApi.createBBTalk as jest.Mock).mockRejectedValueOnce({ status: 422 });
  await drainOutbox();
  const session = getSession();
  const key = `compose_draft:${session.scope}:locked:outbox_${entry.id}`;
  const revision = { version: 1, content: '后来保存的内容', tagNames: ['新标签'], attachments: [],
    pendingMedia: [{ id: 'later', uri: 'file:///later', name: 'later.jpg', mime: 'image/jpeg' }], outboxId: entry.id };
  await writeDraft(key, revision, session);
  await restoreOutboxDraft(key, { ...revision, content: '旧内容' }, session);
  expect(JSON.parse((await readDraft(key))!)).toEqual(revision);
  await resolveSubmission(entry.id, 'cancel');
  expect(await listOutbox()).toEqual([]);
  expect(await listDrafts(session)).toEqual([{ key, preview: revision.content, pendingCount: 1 }]);
  const recovered = JSON.parse((await readDraft(key))!);
  expect(recovered).toEqual({ ...revision, outboxId: undefined });
  expect(recovered).not.toHaveProperty('outboxId');
});

test('a saved legacy visibility matches the private update after a lost response', async () => {
  const entry = await enqueueSubmission({ ...input(), recordId: record.id, expectedUpdatedAt: 'v1' });
  await AsyncStorage.setItem(`outbox:${getSession().scope}`, JSON.stringify([{ ...entry, attempted: true,
    payload: { ...entry.payload, visibility: 'friends' } }]));
  (bbtalkApi.getBBTalk as jest.Mock).mockResolvedValueOnce(record);
  await drainOutbox();
  expect((await listOutbox())[0]).toMatchObject({ state: 'synced', record });
  expect(bbtalkApi.updateBBTalk).not.toHaveBeenCalled();
});

test('a missing receipt is inconclusive: pause automatic retries and retain the original identity', async () => {
  const entry = await enqueueSubmission(input());
  (bbtalkApi.createBBTalk as jest.Mock).mockRejectedValueOnce(new Error('lost response'));
  await drainOutbox();
  (bbtalkApi.submissionStatus as jest.Mock).mockRejectedValueOnce({ status: 404 });
  await expect(resolveSubmission(entry.id, 'cancel')).rejects.toThrow('尚未确认');
  expect((await listOutbox())[0]).toMatchObject({ id: entry.id, paused: true, attempted: true });
  await drainOutbox();
  expect(bbtalkApi.createBBTalk).toHaveBeenCalledTimes(1);
});

test('a pending conditional update remains paused when its original version still exists', async () => {
  const entry = await enqueueSubmission({ ...input(), recordId: 'record', expectedUpdatedAt: 'v1' });
  (bbtalkApi.updateBBTalk as jest.Mock).mockRejectedValueOnce(new Error('lost response'));
  await drainOutbox();
  (bbtalkApi.getBBTalk as jest.Mock).mockResolvedValueOnce({ ...record, content: 'original', updatedAt: 'v1' });
  await expect(resolveSubmission(entry.id, 'cancel')).rejects.toThrow('可能仍在处理');
  expect((await listOutbox())[0].paused).toBe(true);
  await drainOutbox();
  expect(bbtalkApi.updateBBTalk).toHaveBeenCalledTimes(1);
});

test.each(['keep-server', 'save-new'] as const)('resolves a conflict with %s without overwriting the server', async choice => {
  const entry = await enqueueSubmission({ ...input(), recordId: 'record', expectedUpdatedAt: 'v1' });
  (bbtalkApi.updateBBTalk as jest.Mock).mockRejectedValueOnce({ status: 409, code: 'edit_conflict', current: { ...record, content: 'remote' } });
  await drainOutbox();
  (bbtalkApi.getBBTalk as jest.Mock).mockRejectedValue(new Error('offline'));
  const result = await resolveSubmission(entry.id, choice);
  expect(bbtalkApi.getBBTalk).not.toHaveBeenCalled();
  expect(bbtalkApi.updateBBTalk).toHaveBeenCalledTimes(1);
  const entries = await listOutbox();
  expect(entries.find(item => item.id === entry.id)).toBeUndefined();
  if (choice === 'keep-server') {
    expect(result).toBe('draft');
    expect(entries).toEqual([]);
  } else {
    expect(result).toBe('new');
    expect(entries[0]).toMatchObject({ state: 'queued', attempted: false, payload: entry.payload });
    expect(entries[0].recordId).toBeUndefined();
    (bbtalkApi.createBBTalk as jest.Mock).mockResolvedValueOnce(record);
    await drainOutbox();
    expect((bbtalkApi.createBBTalk as jest.Mock).mock.calls[0][0].submissionKey).not.toBe(entry.id);
    expect(await listDrafts(getSession())).toEqual([]);
  }
});

test('active requests cannot be canceled or edited while their write is in progress', async () => {
  let finish!: (value: unknown) => void;
  let started!: () => void;
  const sending = new Promise<void>(resolve => { started = resolve; });
  (bbtalkApi.createBBTalk as jest.Mock).mockImplementationOnce(() => { started(); return new Promise(resolve => { finish = resolve; }); });
  const entry = await enqueueSubmission(input());
  const draining = drainOutbox();
  await sending;
  await expect(resolveSubmission(entry.id, 'cancel')).rejects.toThrow('正在同步');
  finish(record);
  await draining;
  expect((await listOutbox())[0].state).toBe('synced');
});

test('a restored in-flight entry can resume after an inconclusive paused cancellation', async () => {
  const entry = await enqueueSubmission(input());
  const key = `outbox:${getSession().scope}`;
  await AsyncStorage.setItem(key, JSON.stringify([{ ...entry, state: 'syncing', attempted: true }]));
  (bbtalkApi.submissionStatus as jest.Mock).mockRejectedValueOnce({ status: 404 });
  await expect(resolveSubmission(entry.id, 'cancel')).rejects.toThrow('尚未确认');
  expect((await listOutbox())[0]).toMatchObject({ paused: true, state: 'queued' });
  await retrySubmission(entry.id);
  (bbtalkApi.createBBTalk as jest.Mock).mockResolvedValueOnce(record);
  await drainOutbox();
  expect((await listOutbox())[0]).toMatchObject({ state: 'synced', paused: false });
});

test('draft write failure leaves the paused queue and all local media recoverable', async () => {
  const media = { id: 'p', uri: 'file:///p.jpg', name: 'p.jpg', mime: 'image/jpeg' };
  const entry = await enqueueSubmission({ ...input(), pendingMedia: [media] });
  const setItem = AsyncStorage.setItem as jest.Mock;
  const original = setItem.getMockImplementation()!;
  setItem.mockImplementationOnce(original).mockRejectedValueOnce(new Error('disk full'));
  await expect(resolveSubmission(entry.id, 'cancel')).rejects.toThrow('disk full');
  expect((await listOutbox())[0]).toMatchObject({ id: entry.id, paused: true, pendingMedia: [media] });
  await drainOutbox();
  expect(bbtalkApi.createBBTalk).not.toHaveBeenCalled();
  expect(await resolveSubmission(entry.id, 'cancel')).toBe('draft');
  expect(await listOutbox()).toEqual([]);
  expect(await listDrafts(getSession())).toHaveLength(1);
});

test('privacy invalidation while checking a receipt prevents destructive resolution', async () => {
  const entry = await enqueueSubmission(input());
  (bbtalkApi.createBBTalk as jest.Mock).mockRejectedValueOnce(new Error('lost'));
  await drainOutbox();
  let current = true;
  (bbtalkApi.submissionStatus as jest.Mock).mockImplementationOnce(async () => { current = false; throw { status: 410 }; });
  await expect(resolveSubmission(entry.id, 'cancel', getSession(), () => current)).rejects.toThrow('已锁定');
  expect((await listOutbox())[0]).toMatchObject({ id: entry.id, paused: true });
  expect(await listDrafts(getSession())).toEqual([]);
});

test('successful receipts release retained draft data and bound history without dropping pending work', async () => {
  (bbtalkApi.createBBTalk as jest.Mock).mockResolvedValue(record);
  for (let index = 0; index < 25; index++) {
    await enqueueSubmission({ ...input(), id: `entry_${index}`, draft: { content: 'saved', pendingMedia: [{ uri: 'data:large-original' }] } });
    await drainOutbox();
  }
  await enqueueSubmission({ ...input(), id: 'still-pending' });
  const entries = await listOutbox();
  expect(entries.filter(entry => entry.state === 'synced')).toHaveLength(20);
  expect(entries.find(entry => entry.id === 'still-pending')?.state).toBe('queued');
  expect(JSON.stringify(entries)).not.toContain('data:large-original');
});

test('stuck video upload does not block concurrent sync of a newer text record', async () => {
  let resolveVideo!: (value: any) => void;
  (uploadRetainedMedia as jest.Mock).mockImplementationOnce(
    () => new Promise(resolve => { resolveVideo = resolve; }),
  );
  (bbtalkApi.createBBTalk as jest.Mock).mockImplementation(async (payload: any) => ({
    ...record,
    id: payload.submissionKey,
    content: payload.content,
  }));

  const videoEntry = await enqueueSubmission({
    ...input(),
    id: 'video_entry',
    payload: { content: '大视频记录', visibility: 'private', tags: [], attachments: [] },
    pendingMedia: [{ id: 'vid1', uri: 'file:///vid.mp4', name: 'vid.mp4', mime: 'video/mp4', size: 12 * 1024 * 1024 }],
  });

  const videoRun = drainOutbox();
  // Wait a tick for video upload to enter syncing state
  await new Promise(resolve => setTimeout(resolve, 10));
  expect((await listOutbox()).find(item => item.id === videoEntry.id)?.state).toBe('syncing');

  // User creates a new text record while the video is still stuck uploading
  await enqueueSubmission({
    ...input(),
    id: 'text_entry',
    payload: { content: '普通文字记录', visibility: 'private', tags: [], attachments: [] },
    pendingMedia: [],
  });
  await drainOutbox();

  const midState = await listOutbox();
  expect(midState.find(item => item.id === 'text_entry')?.state).toBe('synced');
  expect(midState.find(item => item.id === 'video_entry')?.state).toBe('syncing');

  resolveVideo({ uid: 'vid-att', type: 'video', url: '/vid' });
  await videoRun;
  expect((await listOutbox()).find(item => item.id === 'video_entry')?.state).toBe('synced');
});

test('edits to the same recordId stay strictly sequential while distinct records run in parallel', async () => {
  const order: string[] = [];
  let releaseFirst!: () => void;
  (bbtalkApi.updateBBTalk as jest.Mock)
    .mockImplementationOnce(
      () => new Promise(resolve => {
        order.push('edit1-start');
        releaseFirst = () => {
          order.push('edit1-end');
          resolve({ ...record, content: '第一次修改', updatedAt: 'v2' });
        };
      }),
    )
    .mockImplementationOnce(async () => {
      order.push('edit2-start');
      return { ...record, content: '第二次修改', updatedAt: 'v3' };
    });

  await enqueueSubmission({
    ...input(),
    id: 'edit_1',
    recordId: 'same_record',
    expectedUpdatedAt: 'v1',
    payload: { content: '第一次修改', visibility: 'private', tags: [], attachments: [] },
  });
  await enqueueSubmission({
    ...input(),
    id: 'edit_2',
    recordId: 'same_record',
    expectedUpdatedAt: 'v2',
    payload: { content: '第二次修改', visibility: 'private', tags: [], attachments: [] },
  });

  const run = drainOutbox();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(order).toEqual(['edit1-start']);
  releaseFirst();
  await run;
  expect(order).toEqual(['edit1-start', 'edit1-end', 'edit2-start']);
});

test('multiple attachments within one entry upload concurrently and persist atomically', async () => {
  const started: string[] = [];
  const resolvers: Record<string, (v: any) => void> = {};
  (uploadRetainedMedia as jest.Mock).mockImplementation(
    (media: any) => new Promise(resolve => {
      started.push(media.id);
      resolvers[media.id] = resolve;
    }),
  );
  (bbtalkApi.createBBTalk as jest.Mock).mockResolvedValueOnce(record);

  await enqueueSubmission({
    ...input(),
    id: 'multi_att',
    pendingMedia: [
      { id: 'm1', uri: 'file:///1.jpg', name: '1.jpg', mime: 'image/jpeg', size: 1024 },
      { id: 'm2', uri: 'file:///2.jpg', name: '2.jpg', mime: 'image/jpeg', size: 1024 },
    ],
  });

  const run = drainOutbox();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(started).toEqual(['m1', 'm2']);
  // Finish m2 before m1 to prove atomic removal by media.id
  resolvers.m2({ uid: 'u2', type: 'image', url: '/2' });
  resolvers.m1({ uid: 'u1', type: 'image', url: '/1' });
  await run;

  const done = (await listOutbox())[0];
  expect(done.state).toBe('synced');
  const sentAttachments = (bbtalkApi.createBBTalk as jest.Mock).mock.calls[0][0].attachments;
  expect(sentAttachments.map((a: any) => a.uid).sort()).toEqual(['u1', 'u2']);
});

test('retryable failure on entry 1 does not block entry 2 and transitions to failed after max attempts', async () => {
  (uploadRetainedMedia as jest.Mock).mockRejectedValue(new Error('上传超时（180秒）'));
  (bbtalkApi.createBBTalk as jest.Mock).mockResolvedValue(record);

  await enqueueSubmission({
    ...input(),
    id: 'bad_video',
    pendingMedia: [{ id: 'v', uri: 'file:///v.mp4', name: 'v.mp4', mime: 'video/mp4', size: 9 * 1024 * 1024 }],
  });
  await enqueueSubmission({
    ...input(),
    id: 'good_text',
    pendingMedia: [],
  });

  await drainOutbox();
  let items = await listOutbox();
  expect(items.find(i => i.id === 'good_text')?.state).toBe('synced');
  expect(items.find(i => i.id === 'bad_video')).toMatchObject({
    state: 'queued',
    attempts: 1,
    lastError: '上传超时（180秒）',
  });
  expect(items.find(i => i.id === 'bad_video')?.nextRetryAt).toBeTruthy();

  // Respecting backoff skips bad_video while nextRetryAt is in the future
  const callsBefore = (uploadRetainedMedia as jest.Mock).mock.calls.length;
  await drainOutbox(getSession(), () => true, { respectBackoff: true });
  expect((uploadRetainedMedia as jest.Mock).mock.calls.length).toBe(callsBefore);

  // Reach MAX_AUTO_ATTEMPTS -> transitions to failed
  for (let i = 1; i < MAX_AUTO_ATTEMPTS; i++) {
    await drainOutbox();
  }
  items = await listOutbox();
  expect(items.find(i => i.id === 'bad_video')).toMatchObject({
    state: 'failed',
    attempts: MAX_AUTO_ATTEMPTS,
    lastError: '上传超时（180秒）',
  });
});

test('local_file_missing error fails immediately without retry', async () => {
  (uploadRetainedMedia as jest.Mock).mockRejectedValueOnce(
    Object.assign(new Error('本机附件文件已丢失'), { code: 'local_file_missing', retryable: false }),
  );
  await enqueueSubmission({
    ...input(),
    id: 'missing_media',
    pendingMedia: [{ id: 'm', uri: 'file:///gone.mp4', name: 'gone.mp4', mime: 'video/mp4' }],
  });
  await drainOutbox();
  expect((await listOutbox())[0]).toMatchObject({
    state: 'failed',
    attempts: 1,
    lastError: '本机附件文件已丢失',
  });
});

test('cancelSubmission aborts only the target syncing entry and allows revise or discard', async () => {
  let receivedSignal: AbortSignal | undefined;
  (uploadRetainedMedia as jest.Mock).mockImplementationOnce(
    (_media: any, _session: any, signal?: AbortSignal) =>
      new Promise((_resolve, reject) => {
        receivedSignal = signal;
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('请求已取消'), { name: 'AbortError' })));
      }),
  );
  (bbtalkApi.createBBTalk as jest.Mock).mockResolvedValue(record);

  await enqueueSubmission({
    ...input(),
    id: 'cancellable',
    pendingMedia: [{ id: 'v', uri: 'file:///v.mp4', name: 'v.mp4', mime: 'video/mp4' }],
  });
  const run = drainOutbox();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(receivedSignal?.aborted).toBe(false);

  await cancelSubmission('cancellable');
  await run;
  expect(receivedSignal?.aborted).toBe(true);
  expect((await listOutbox())[0]).toMatchObject({ state: 'failed' });

  // Revise works and resets attempts
  await reviseSubmission('cancellable', { ...input(), pendingMedia: [] });
  expect((await listOutbox())[0]).toMatchObject({ state: 'queued', attempts: 0, pendingMedia: [] });

  await discardSubmission('cancellable');
  expect(await listOutbox()).toEqual([]);
});
