import AsyncStorage from '@react-native-async-storage/async-storage';
import { bbtalkApi, transformBBTalk } from './api/bbtalkApi';
import { getSession, isCurrentSession, type Session } from './session';
import { uploadRetainedMedia, type PendingMedia } from './pendingMedia';
import type { BBTalk } from '../types';
import { notifyRecordsChanged } from './recordChanges';
import { serializeOutboxWrite, waitForOutboxWrites } from './outboxWrites';
import { clearTransferredDraft, restoreOutboxDraft } from './drafts';

type Payload = Parameters<typeof bbtalkApi.createBBTalk>[0];
export interface QueuedSubmission {
  id: string;
  payload: Payload;
  pendingMedia: PendingMedia[];
  sourceDraftKey: string;
  draft?: unknown;
  recordId?: string;
  expectedUpdatedAt?: string;
  state: 'queued' | 'syncing' | 'failed' | 'conflict' | 'synced';
  createdAt: string;
  attempted?: boolean;
  paused?: boolean;
  error?: string;
  conflict?: BBTalk;
  record?: BBTalk;
}
export type SubmissionInput = Pick<QueuedSubmission, 'payload' | 'pendingMedia' | 'sourceDraftKey' | 'draft' | 'recordId' | 'expectedUpdatedAt' | 'attempted'> & { id?: string };
const workers = new Map<number, Promise<void>>();
const activeEntries = new Set<string>();
const resolvingEntries = new Set<string>();
let preferredEntryId: string | null = null;
const operationKey = (session: Session, id: string) => `${session.generation}:${id}`;
const listeners = new Set<() => void>();
export function onOutboxChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
function assertSession(session: Session) {
  if (!session.scope || !isCurrentSession(session)) throw new Error('账号已切换，请重新登录');
}
export function outboxKey(scope: string) { return `outbox:${scope}`; }
async function read(session: Session): Promise<QueuedSubmission[]> {
  assertSession(session);
  const raw = await AsyncStorage.getItem(outboxKey(session.scope!));
  assertSession(session);
  const entries = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(entries) || entries.some(entry => !entry.id || !entry.payload || !Array.isArray(entry.pendingMedia))) throw new Error('无法读取待同步记录，请保留本机数据');
  return entries;
}
async function mutate<T>(session: Session, change: (entries: QueuedSubmission[]) => T): Promise<T> {
  return serializeOutboxWrite(async () => {
    const entries = await read(session);
    const result = change(entries);
    // Keep a small receipt history; original local files are no longer needed after success.
    let receipts = 0;
    for (let index = entries.length - 1; index >= 0; index--) {
      if (entries[index].state !== 'synced') continue;
      entries[index].draft = undefined;
      entries[index].conflict = undefined;
      entries[index].pendingMedia = [];
      if (++receipts > 20) entries.splice(index, 1);
    }
    assertSession(session);
    await AsyncStorage.setItem(outboxKey(session.scope!), JSON.stringify(entries));
    assertSession(session);
    listeners.forEach(listener => listener());
    return result;
  });
}
export async function listOutbox(session = getSession()) {
  if (!session.scope) return [];
  await waitForOutboxWrites();
  return read(session);
}
export async function enqueueSubmission(input: SubmissionInput, session = getSession()): Promise<QueuedSubmission> {
  return mutate(session, entries => {
    const duplicate = entries.find(entry => input.id ? entry.id === input.id : entry.sourceDraftKey === input.sourceDraftKey && entry.state !== 'synced');
    if (duplicate) {
      if (JSON.stringify(duplicate.payload) !== JSON.stringify(input.payload)) throw new Error('这份草稿已有待同步内容，请先在待同步记录中处理');
      return duplicate;
    }
    const entry: QueuedSubmission = JSON.parse(JSON.stringify({ ...input,
      id: input.id || `mobile_queue_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`,
      state: 'queued', createdAt: new Date().toISOString(),
    }));
    entries.push(entry);
    return entry;
  });
}
async function patch(id: string, changes: Partial<QueuedSubmission>, session: Session) {
  return mutate(session, entries => {
    const entry = entries.find(item => item.id === id);
    if (!entry) throw new Error('待同步记录不存在');
    Object.assign(entry, changes);
    return entry;
  });
}
export function retrySubmission(id: string, resolvedVersion?: string, session = getSession()) {
  return mutate(session, entries => {
    const key = operationKey(session, id);
    if (activeEntries.has(key) || resolvingEntries.has(key)) throw new Error('正在同步或核对，请等待本次操作结束后再处理');
    const entry = entries.find(item => item.id === id);
    if (!entry || entry.state === 'synced' || entry.state === 'syncing') return;
    if (entry.state === 'conflict' && (!resolvedVersion || resolvedVersion !== entry.conflict?.updatedAt)) throw new Error('请先查看并确认最新版本');
    if (resolvedVersion) { entry.expectedUpdatedAt = resolvedVersion; entry.attempted = false; }
    entry.state = 'queued'; entry.paused = false; entry.error = undefined; entry.conflict = undefined;
    preferredEntryId = id;
  });
}
/** Editing is allowed only after a definitive failure, never after an ambiguous network response. */
export function reviseFailedSubmission(id: string, input: SubmissionInput, session = getSession()) {
  return mutate(session, entries => {
    const key = operationKey(session, id);
    if (activeEntries.has(key) || resolvingEntries.has(key)) throw new Error('正在同步或核对，请等待本次操作结束后再处理');
    const entry = entries.find(item => item.id === id);
    if (!entry || entry.state !== 'failed') throw new Error('这条记录仍在同步，请先核对结果');
    Object.assign(entry, JSON.parse(JSON.stringify(input)), { id, state: 'queued', attempted: false, paused: false, error: undefined });
    return entry;
  });
}
export async function resolveSubmission(id: string, choice: 'cancel' | 'keep-server' | 'save-new', session = getSession(), canResolve = () => true): Promise<'draft' | 'synced' | 'new'> {
  const key = operationKey(session, id);
  if (activeEntries.has(key) || resolvingEntries.has(key)) throw new Error('正在同步或核对，请等待本次操作结束后再处理');
  resolvingEntries.add(key);
  const assertCurrent = () => { assertSession(session); if (!canResolve()) throw new Error('内容已锁定，请解锁后重试'); };
  try {
    assertCurrent();
    const entry = await mutate(session, entries => {
      const current = entries.find(item => item.id === id);
      if (!current || current.state === 'synced') throw new Error('记录已同步，请在记录中查看');
      if (choice !== 'cancel' && current.state !== 'conflict') throw new Error('请先确认冲突状态');
      current.paused = true;
      if (current.state === 'syncing') current.state = 'queued';
      return current;
    });
    if (entry.attempted && !['failed', 'conflict'].includes(entry.state)) {
      let record: BBTalk | undefined;
      try { record = entry.recordId ? await bbtalkApi.getBBTalk(entry.recordId) : await bbtalkApi.submissionStatus(entry.id); }
      catch (error: any) {
        if ((!entry.recordId && error.status === 410) || (entry.recordId && error.status === 404)) record = undefined;
        else throw new Error('原请求结果尚未确认，已暂停自动同步。请联网后再次核对，不会假称已取消。');
      }
      assertCurrent();
      if (record && (!entry.recordId || matchesRecord(entry, record))) {
        await patch(id, { state: 'synced', record, paused: false, error: undefined }, session);
        notifyRecordsChanged();
        return 'synced';
      }
      if (record && (!entry.expectedUpdatedAt || record.updatedAt === entry.expectedUpdatedAt)) throw new Error('原更新可能仍在处理，已暂停自动同步。请稍后再次核对。');
    }
    assertCurrent();
    const copyId = `${id}_copy`;
    const draftKey = `compose_draft:${session.scope}:locked:outbox_${choice === 'save-new' ? copyId : id}`;
    const original: any = entry.draft || {};
    const draft = { ...original, editItem: choice === 'save-new' ? undefined : original.editItem || entry.conflict, version: 1, content: original.content ?? entry.payload.content, tagNames: original.tagNames ?? entry.payload.tags ?? [],
      visibility: entry.payload.visibility === 'public' ? 'public' : 'private', attachments: entry.payload.attachments || [],
      pendingMedia: entry.pendingMedia, location: entry.payload.context?.location || null,
      baseUpdatedAt: choice === 'save-new' ? undefined : entry.expectedUpdatedAt, outboxId: undefined };
    await restoreOutboxDraft(draftKey, draft, session, entry.sourceDraftKey === draftKey ? entry.draft : undefined);
    if (entry.sourceDraftKey !== draftKey) await clearTransferredDraft(entry.sourceDraftKey, entry.draft, session);
    assertCurrent();
    await mutate(session, entries => {
      assertCurrent();
      const index = entries.findIndex(item => item.id === id);
      if (index < 0 || !entries[index].paused) throw new Error('同步状态已改变，请重新核对');
      if (choice === 'save-new') {
        entries.push({ ...entry, id: copyId, recordId: undefined, expectedUpdatedAt: undefined,
          state: 'queued', attempted: false, paused: false, error: undefined, conflict: undefined,
          sourceDraftKey: draftKey, draft, createdAt: new Date().toISOString() });
      }
      entries.splice(index, 1);
    });
    notifyRecordsChanged();
    return choice === 'save-new' ? 'new' : 'draft';
  } finally { resolvingEntries.delete(key); }
}

export function isRetryableSubmissionError(error: any) {
  return !error?.status || error.status >= 500 || [408, 429].includes(error.status);
}
function matchesRecord(entry: QueuedSubmission, record: BBTalk) {
  const p = entry.payload;
  return record.content === p.content && record.visibility === (p.visibility === 'public' ? 'public' : 'private') &&
    JSON.stringify(record.tags.map(tag => tag.name).sort()) === JSON.stringify([...(p.tags || [])].sort()) &&
    JSON.stringify(record.attachments.map(att => att.uid)) === JSON.stringify((p.attachments || []).map(att => att.uid)) &&
    Object.entries(p.context || {}).every(([key, value]) => key === 'source' || JSON.stringify(record.context?.[key]) === JSON.stringify(value)) &&
    (!!p.context?.location === !!record.context?.location);
}
async function run(session: Session, canRun: () => boolean, priorityId?: string) {
  const targetId = priorityId || preferredEntryId;
  preferredEntryId = null;
  const entries = await listOutbox(session);
  const ordered = targetId
    ? [...entries.filter(item => item.id === targetId), ...entries.filter(item => item.id !== targetId)]
    : entries;
  for (let entry of ordered) {
    if (!isCurrentSession(session) || !canRun()) return;
    const key = operationKey(session, entry.id);
    if (!['queued', 'syncing'].includes(entry.state) || entry.paused || resolvingEntries.has(key)) continue;
    activeEntries.add(key);
    try {
      const current = (await listOutbox(session)).find(item => item.id === entry.id);
      if (!current || current.paused || !['queued', 'syncing'].includes(current.state)) continue;
      entry = current;
      await clearTransferredDraft(entry.sourceDraftKey, entry.draft, session);
      entry = await patch(entry.id, { state: 'syncing', error: undefined }, session);
      while (entry.pendingMedia.length) {
        if (!canRun()) { await patch(entry.id, { state: 'queued' }, session); return; }
        assertSession(session);
        const media = entry.pendingMedia[0];
        const attachment = await uploadRetainedMedia(media, session);
        assertSession(session);
        entry = await patch(entry.id, { payload: { ...entry.payload, attachments: [...(entry.payload.attachments || []), attachment] }, pendingMedia: entry.pendingMedia.slice(1) }, session);
      }
      assertSession(session);
      if (!canRun()) { await patch(entry.id, { state: 'queued' }, session); return; }
      let record: BBTalk;
      // A lost PATCH response can be distinguished from a conflicting remote edit.
      if (entry.recordId && entry.attempted) {
        const current = await bbtalkApi.getBBTalk(entry.recordId);
        assertSession(session);
        if (matchesRecord(entry, current)) {
          await patch(entry.id, { state: 'synced', record: current, error: undefined }, session); notifyRecordsChanged(); continue;
        }
      }
      entry = await patch(entry.id, { attempted: true }, session);
      if (entry.recordId) {
        record = await bbtalkApi.updateBBTalk(entry.recordId, {
          ...entry.payload, tags: (entry.payload.tags || []).map(name => ({ id: '', name, color: '', sortOrder: 0, bbtalkCount: 0 })),
        }, entry.expectedUpdatedAt);
      } else record = await bbtalkApi.createBBTalk({ ...entry.payload, submissionKey: entry.id });
      assertSession(session);
      await patch(entry.id, { state: 'synced', record, error: undefined }, session);
      notifyRecordsChanged();
    } catch (error: any) {
      if (!isCurrentSession(session)) return;
      if (error?.code === 'edit_conflict' && error.current) {
        const conflict = error.current.uid ? transformBBTalk(error.current) : error.current;
        await patch(entry.id, { state: 'conflict', error: '另一端已修改，请比较后再决定', conflict }, session);
      } else {
        const retryable = isRetryableSubmissionError(error);
        await patch(entry.id, { state: retryable ? 'queued' : 'failed', error: error?.message || '同步未完成，内容保留在本机' }, session);
        if (retryable) return;
      }
    } finally { activeEntries.delete(key); }
  }
}
export function drainOutbox(session = getSession(), canRun: () => boolean = () => true, priorityId?: string): Promise<void> {
  if (!session.scope || !isCurrentSession(session) || !canRun()) return Promise.resolve();
  const existing = workers.get(session.generation);
  if (existing) return existing;
  const work = run(session, canRun, priorityId).finally(() => { if (workers.get(session.generation) === work) workers.delete(session.generation); });
  workers.set(session.generation, work);
  return work;
}
