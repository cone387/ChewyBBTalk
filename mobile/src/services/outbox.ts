import AsyncStorage from '@react-native-async-storage/async-storage';
import { bbtalkApi, transformBBTalk } from './api/bbtalkApi';
import { getSession, isCurrentSession, onSessionChange, type Session } from './session';
import { uploadRetainedMedia, type PendingMedia } from './pendingMedia';
import type { Attachment, BBTalk } from '../types';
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
  lastError?: string;
  attempts?: number;
  lastAttemptAt?: string;
  nextRetryAt?: string;
  conflict?: BBTalk;
  record?: BBTalk;
}
export type SubmissionInput = Pick<
  QueuedSubmission,
  'payload' | 'pendingMedia' | 'sourceDraftKey' | 'draft' | 'recordId' | 'expectedUpdatedAt' | 'attempted'
> & { id?: string };

export interface DrainOutboxOptions {
  respectBackoff?: boolean;
  targetId?: string;
}

export const MAX_CONCURRENT_SUBMISSIONS = 3;
export const MAX_CONCURRENT_HEAVY = 1;
export const MAX_CONCURRENT_MEDIA_PER_ENTRY = 2;
export const HEAVY_MEDIA_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_AUTO_ATTEMPTS = 3;
export const RETRY_BACKOFF_MS = [15_000, 45_000, 120_000] as const;

interface ActiveEntry {
  id: string;
  generation: number;
  recordId?: string;
  heavy: boolean;
  controller: AbortController;
  cancelled: boolean;
  promise: Promise<void>;
}

const activeEntries = new Map<string, ActiveEntry>();
const resolvingEntries = new Set<string>();
let preferredEntryId: string | null = null;
const listeners = new Set<() => void>();

onSessionChange(() => {
  const currentGeneration = getSession().generation;
  for (const active of activeEntries.values()) {
    if (active.generation !== currentGeneration) {
      active.controller.abort();
    }
  }
});

function operationKey(generation: number, id: string) {
  return `${generation}:${id}`;
}

export function isHeavySubmission(entry: Pick<QueuedSubmission, 'pendingMedia'>): boolean {
  return entry.pendingMedia.some(
    media =>
      media.mime?.startsWith('video/') ||
      (typeof media.size === 'number' && media.size > HEAVY_MEDIA_SIZE_BYTES),
  );
}

export function onOutboxChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function assertSession(session: Session) {
  if (!session.scope || !isCurrentSession(session)) throw new Error('账号已切换，请重新登录');
}

export function outboxKey(scope: string) {
  return `outbox:${scope}`;
}

async function read(session: Session): Promise<QueuedSubmission[]> {
  assertSession(session);
  const raw = await AsyncStorage.getItem(outboxKey(session.scope!));
  assertSession(session);
  const entries = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(entries) || entries.some(entry => !entry.id || !entry.payload || !Array.isArray(entry.pendingMedia))) {
    throw new Error('无法读取待同步记录，请保留本机数据');
  }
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
    const duplicate = entries.find(entry =>
      input.id ? entry.id === input.id : entry.sourceDraftKey === input.sourceDraftKey && entry.state !== 'synced',
    );
    if (duplicate) {
      if (JSON.stringify(duplicate.payload) !== JSON.stringify(input.payload)) {
        throw new Error('这份草稿已有待同步内容，请先在待同步记录中处理');
      }
      return duplicate;
    }
    const entry: QueuedSubmission = JSON.parse(
      JSON.stringify({
        ...input,
        id:
          input.id ||
          `mobile_queue_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`,
        state: 'queued',
        createdAt: new Date().toISOString(),
        attempts: 0,
      }),
    );
    entries.push(entry);
    return entry;
  });
}

async function patch(id: string, changes: Partial<QueuedSubmission>, session: Session): Promise<QueuedSubmission | undefined> {
  return mutate(session, entries => {
    const entry = entries.find(item => item.id === id);
    if (!entry) return undefined;
    Object.assign(entry, changes);
    return JSON.parse(JSON.stringify(entry));
  });
}

async function recordUploadedMedia(entryId: string, mediaId: string, attachment: Attachment, session: Session) {
  return mutate(session, entries => {
    const entry = entries.find(item => item.id === entryId);
    if (!entry) return undefined;
    const existing = entry.payload.attachments || [];
    const alreadyPresent = Boolean(attachment.uid && existing.some(item => item.uid === attachment.uid));
    entry.payload = {
      ...entry.payload,
      attachments: alreadyPresent ? existing : [...existing, attachment],
    };
    entry.pendingMedia = entry.pendingMedia.filter(item => item.id !== mediaId);
    return JSON.parse(JSON.stringify(entry));
  });
}

export function retrySubmission(id: string, resolvedVersion?: string, session = getSession()) {
  return mutate(session, entries => {
    const key = operationKey(session.generation, id);
    if (activeEntries.has(key) || resolvingEntries.has(key)) {
      throw new Error('正在同步或核对，请等待本次操作结束后再处理');
    }
    const entry = entries.find(item => item.id === id);
    if (!entry || entry.state === 'synced' || entry.state === 'syncing') return;
    if (entry.state === 'conflict' && (!resolvedVersion || resolvedVersion !== entry.conflict?.updatedAt)) {
      throw new Error('请先查看并确认最新版本');
    }
    if (resolvedVersion) {
      entry.expectedUpdatedAt = resolvedVersion;
      entry.attempted = false;
    }
    entry.state = 'queued';
    entry.paused = false;
    entry.attempts = 0;
    entry.nextRetryAt = undefined;
    entry.error = undefined;
    entry.conflict = undefined;
    preferredEntryId = id;
  });
}

export async function cancelSubmission(id: string, session = getSession()) {
  assertSession(session);
  const key = operationKey(session.generation, id);
  const active = activeEntries.get(key);
  if (active) {
    active.cancelled = true;
    active.controller.abort();
  }
  await mutate(session, entries => {
    const entry = entries.find(item => item.id === id);
    if (!entry || entry.state === 'synced') return;
    const reason = '已停止同步，可修改记录或重试';
    entry.state = 'failed';
    entry.paused = false;
    entry.error = reason;
    entry.lastError = entry.lastError || reason;
    entry.nextRetryAt = undefined;
  });
}

export async function discardSubmission(id: string, session = getSession()) {
  assertSession(session);
  const key = operationKey(session.generation, id);
  const active = activeEntries.get(key);
  if (active) {
    active.cancelled = true;
    active.controller.abort();
  }
  const removed = await mutate(session, entries => {
    const index = entries.findIndex(item => item.id === id);
    if (index === -1) return undefined;
    const [entry] = entries.splice(index, 1);
    return entry;
  });
  if (removed?.draft) {
    await clearTransferredDraft(removed.sourceDraftKey, removed.draft, session).catch(() => {});
  }
}

/** Editing is allowed for queued or failed entries, never while syncing or conflicted. */
export function reviseFailedSubmission(id: string, input: SubmissionInput, session = getSession()) {
  return mutate(session, entries => {
    const key = operationKey(session.generation, id);
    if (activeEntries.has(key) || resolvingEntries.has(key)) {
      throw new Error('正在同步或核对，请等待本次操作结束后再处理');
    }
    const entry = entries.find(item => item.id === id);
    if (!entry || !['failed', 'queued'].includes(entry.state)) {
      throw new Error('这条记录仍在同步，请先停止同步或核对结果');
    }
    Object.assign(entry, JSON.parse(JSON.stringify(input)), {
      id,
      state: 'queued',
      attempted: false,
      paused: false,
      attempts: 0,
      nextRetryAt: undefined,
      error: undefined,
      lastError: undefined,
      conflict: undefined,
    });
    return entry;
  });
}

export const reviseSubmission = reviseFailedSubmission;

export async function resolveSubmission(
  id: string,
  choice: 'cancel' | 'keep-server' | 'save-new',
  session = getSession(),
  canResolve = () => true,
): Promise<'draft' | 'synced' | 'new'> {
  const key = operationKey(session.generation, id);
  if (activeEntries.has(key) || resolvingEntries.has(key)) {
    throw new Error('正在同步或核对，请等待本次操作结束后再处理');
  }
  resolvingEntries.add(key);
  const assertCurrent = () => {
    assertSession(session);
    if (!canResolve()) throw new Error('内容已锁定，请解锁后重试');
  };
  try {
    assertCurrent();
    const entry = await mutate(session, entries => {
      const current = entries.find(item => item.id === id);
      if (!current || current.state === 'synced') throw new Error('记录已同步，请在记录中查看');
      if (choice !== 'cancel' && current.state !== 'conflict') throw new Error('请先确认冲突状态');
      current.paused = true;
      if (current.state === 'syncing') current.state = 'queued';
      return JSON.parse(JSON.stringify(current)) as QueuedSubmission;
    });
    if (entry.attempted && !['failed', 'conflict'].includes(entry.state)) {
      let record: BBTalk | undefined;
      try {
        record = entry.recordId ? await bbtalkApi.getBBTalk(entry.recordId) : await bbtalkApi.submissionStatus(entry.id);
      } catch (error: any) {
        if ((!entry.recordId && error.status === 410) || (entry.recordId && error.status === 404)) record = undefined;
        else throw new Error('原请求结果尚未确认，已暂停自动同步。请联网后再次核对，不会假称已取消。');
      }
      assertCurrent();
      if (record && (!entry.recordId || matchesRecord(entry, record))) {
        await patch(id, { state: 'synced', record, paused: false, error: undefined, lastError: undefined }, session);
        notifyRecordsChanged();
        return 'synced';
      }
      if (record && (!entry.expectedUpdatedAt || record.updatedAt === entry.expectedUpdatedAt)) {
        throw new Error('原更新可能仍在处理，已暂停自动同步。请稍后再次核对。');
      }
    }
    assertCurrent();
    const copyId = `${id}_copy`;
    const draftKey = `compose_draft:${session.scope}:locked:outbox_${choice === 'save-new' ? copyId : id}`;
    const original: any = entry.draft || {};
    const draft = {
      ...original,
      editItem: choice === 'save-new' ? undefined : original.editItem || entry.conflict,
      version: 1,
      content: original.content ?? entry.payload.content,
      tagNames: original.tagNames ?? entry.payload.tags ?? [],
      visibility: entry.payload.visibility === 'public' ? 'public' : 'private',
      attachments: entry.payload.attachments || [],
      pendingMedia: entry.pendingMedia,
      location: entry.payload.context?.location || null,
      baseUpdatedAt: choice === 'save-new' ? undefined : entry.expectedUpdatedAt,
      outboxId: undefined,
    };
    await restoreOutboxDraft(draftKey, draft, session, entry.sourceDraftKey === draftKey ? entry.draft : undefined);
    if (entry.sourceDraftKey !== draftKey) await clearTransferredDraft(entry.sourceDraftKey, entry.draft, session);
    assertCurrent();
    await mutate(session, entries => {
      assertCurrent();
      const index = entries.findIndex(item => item.id === id);
      if (index < 0 || !entries[index].paused) throw new Error('同步状态已改变，请重新核对');
      if (choice === 'save-new') {
        entries.push({
          ...entry,
          id: copyId,
          recordId: undefined,
          expectedUpdatedAt: undefined,
          state: 'queued',
          attempted: false,
          paused: false,
          attempts: 0,
          nextRetryAt: undefined,
          error: undefined,
          lastError: undefined,
          conflict: undefined,
          sourceDraftKey: draftKey,
          draft,
          createdAt: new Date().toISOString(),
        });
      }
      entries.splice(index, 1);
    });
    notifyRecordsChanged();
    return choice === 'save-new' ? 'new' : 'draft';
  } finally {
    resolvingEntries.delete(key);
  }
}

export function isRetryableSubmissionError(error: any) {
  if (error?.retryable === false || error?.code === 'local_file_missing') return false;
  return !error?.status || error.status >= 500 || [408, 429].includes(error.status);
}

function matchesRecord(entry: QueuedSubmission, record: BBTalk) {
  const p = entry.payload;
  return (
    record.content === p.content &&
    record.visibility === (p.visibility === 'public' ? 'public' : 'private') &&
    JSON.stringify(record.tags.map(tag => tag.name).sort()) === JSON.stringify([...(p.tags || [])].sort()) &&
    JSON.stringify(record.attachments.map(att => att.uid)) === JSON.stringify((p.attachments || []).map(att => att.uid)) &&
    Object.entries(p.context || {}).every(
      ([key, value]) => key === 'source' || JSON.stringify(record.context?.[key]) === JSON.stringify(value),
    ) &&
    !!p.context?.location === !!record.context?.location
  );
}

async function uploadPendingMediaConcurrently(
  entryId: string,
  initialMedia: PendingMedia[],
  session: Session,
  canRun: () => boolean,
  active: ActiveEntry,
) {
  if (!initialMedia.length) return;
  const remaining = [...initialMedia];
  let firstError: any = null;
  let pausedByCanRun = false;

  const worker = async () => {
    while (remaining.length && !firstError && !pausedByCanRun) {
      if (active.cancelled || active.controller.signal.aborted) return;
      if (!isCurrentSession(session)) return;
      if (!canRun()) {
        pausedByCanRun = true;
        return;
      }
      const media = remaining.shift()!;
      try {
        const attachment = await uploadRetainedMedia(media, session, active.controller.signal);
        if (active.cancelled || active.controller.signal.aborted || !isCurrentSession(session)) return;
        await recordUploadedMedia(entryId, media.id, attachment, session);
      } catch (error: any) {
        if (!firstError) firstError = error;
        return;
      }
    }
  };

  const workerCount = Math.min(MAX_CONCURRENT_MEDIA_PER_ENTRY, remaining.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (pausedByCanRun && !firstError && !active.cancelled) {
    throw Object.assign(new Error('__paused__'), { paused: true });
  }
  if (firstError) throw firstError;
}

async function processEntry(initialEntry: QueuedSubmission, session: Session, canRun: () => boolean, active: ActiveEntry) {
  const entryId = initialEntry.id;
  try {
    const currentBeforeStart = (await listOutbox(session)).find(item => item.id === entryId);
    if (!currentBeforeStart || currentBeforeStart.paused || !['queued', 'syncing'].includes(currentBeforeStart.state)) return;

    await clearTransferredDraft(currentBeforeStart.sourceDraftKey, currentBeforeStart.draft, session);
    if (active.cancelled || !isCurrentSession(session)) return;
    const latest = await patch(
      entryId,
      {
        state: 'syncing',
        lastAttemptAt: new Date().toISOString(),
        nextRetryAt: undefined,
      },
      session,
    );
    if (!latest || latest.paused) return;

    await uploadPendingMediaConcurrently(entryId, latest.pendingMedia, session, canRun, active);
    if (active.cancelled || !isCurrentSession(session)) return;
    if (!canRun()) {
      await patch(entryId, { state: 'queued' }, session);
      return;
    }

    const freshList = await listOutbox(session);
    const currentEntry = freshList.find(item => item.id === entryId);
    if (!currentEntry || currentEntry.paused || active.cancelled || !isCurrentSession(session)) return;

    let record: BBTalk;
    const signalOption = active.controller.signal ? { signal: active.controller.signal } : undefined;
    // A lost PATCH response can be distinguished from a conflicting remote edit.
    if (currentEntry.recordId && currentEntry.attempted) {
      const remote = await bbtalkApi.getBBTalk(currentEntry.recordId, signalOption);
      if (active.cancelled || !isCurrentSession(session)) return;
      if (matchesRecord(currentEntry, remote)) {
        await patch(
          entryId,
          { state: 'synced', record: remote, paused: false, error: undefined, lastError: undefined, nextRetryAt: undefined },
          session,
        );
        notifyRecordsChanged();
        return;
      }
    }

    await patch(entryId, { attempted: true }, session);
    if (active.cancelled || !isCurrentSession(session)) return;

    if (currentEntry.recordId) {
      record = await bbtalkApi.updateBBTalk(
        currentEntry.recordId,
        {
          ...currentEntry.payload,
          tags: (currentEntry.payload.tags || []).map(name => ({
            id: '',
            name,
            color: '',
            sortOrder: 0,
            bbtalkCount: 0,
          })),
        },
        currentEntry.expectedUpdatedAt,
        signalOption,
      );
    } else {
      record = await bbtalkApi.createBBTalk({ ...currentEntry.payload, submissionKey: currentEntry.id }, signalOption);
    }

    if (active.cancelled || !isCurrentSession(session)) return;
    await patch(
      entryId,
      { state: 'synced', record, paused: false, error: undefined, lastError: undefined, nextRetryAt: undefined },
      session,
    );
    notifyRecordsChanged();
  } catch (error: any) {
    if (!isCurrentSession(session) || active.cancelled) return;
    if (error?.paused) {
      await patch(entryId, { state: 'queued' }, session);
      return;
    }
    if (error?.code === 'edit_conflict' && error.current) {
      const conflict = error.current.uid ? transformBBTalk(error.current) : error.current;
      const reason = '另一端已修改，请比较后再决定';
      await patch(
        entryId,
        { state: 'conflict', error: reason, lastError: reason, conflict, nextRetryAt: undefined },
        session,
      );
      return;
    }
    const retryable = isRetryableSubmissionError(error);
    const reason = error?.message || '同步未完成，内容保留在本机';
    await mutate(session, entries => {
      const item = entries.find(candidate => candidate.id === entryId);
      if (!item || item.state === 'synced') return;
      const attempts = (item.attempts || 0) + 1;
      item.attempts = attempts;
      item.lastError = reason;
      item.error = reason;
      if (retryable && attempts < MAX_AUTO_ATTEMPTS) {
        const delayMs = RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)];
        item.state = 'queued';
        item.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
      } else {
        item.state = 'failed';
        item.nextRetryAt = undefined;
      }
    });
  }
}

function activeForGeneration(generation: number): ActiveEntry[] {
  const result: ActiveEntry[] = [];
  for (const active of activeEntries.values()) {
    if (active.generation === generation) result.push(active);
  }
  return result;
}

export async function nextOutboxRetryDelay(session = getSession()): Promise<number | null> {
  if (!session.scope || !isCurrentSession(session)) return null;
  const entries = await listOutbox(session);
  const now = Date.now();
  let earliest: number | null = null;
  for (const entry of entries) {
    if (entry.state !== 'queued' || entry.paused) continue;
    const key = operationKey(session.generation, entry.id);
    if (activeEntries.has(key) || resolvingEntries.has(key)) continue;
    if (!entry.nextRetryAt) return 0;
    const target = Date.parse(entry.nextRetryAt);
    const wait = Number.isFinite(target) ? Math.max(0, target - now) : 0;
    if (earliest === null || wait < earliest) earliest = wait;
  }
  return earliest;
}

export async function drainOutbox(
  session = getSession(),
  canRun: () => boolean = () => true,
  priorityOrOptions?: string | DrainOutboxOptions,
): Promise<void> {
  if (!session.scope || !isCurrentSession(session) || !canRun()) return;

  const opts: DrainOutboxOptions =
    typeof priorityOrOptions === 'string' ? { targetId: priorityOrOptions } : priorityOrOptions || {};
  const respectBackoff = Boolean(opts.respectBackoff);
  const targetId = opts.targetId || preferredEntryId || undefined;
  preferredEntryId = null;

  const attemptedInPass = new Set<string>();
  const launchedInPass = new Set<Promise<void>>();
  const pendingOwned = new Set<Promise<void>>();

  const scheduleAvailable = async (): Promise<number> => {
    if (!isCurrentSession(session) || !canRun()) return 0;
    const entries = await listOutbox(session);
    if (!isCurrentSession(session) || !canRun()) return 0;

    const now = Date.now();
    const running = activeForGeneration(session.generation);
    let runningTotal = running.length;
    let runningHeavy = running.filter(item => item.heavy).length;
    const runningRecordIds = new Set(running.map(item => item.recordId).filter(Boolean) as string[]);

    // Track earliest pending entry per recordId to guarantee same-record FIFO ordering.
    const earliestByRecordId = new Map<string, string>();
    for (const entry of entries) {
      if (!['queued', 'syncing'].includes(entry.state) || entry.paused) continue;
      if (entry.recordId && !earliestByRecordId.has(entry.recordId)) {
        earliestByRecordId.set(entry.recordId, entry.id);
      }
    }

    const candidates = entries.filter(entry => {
      const key = operationKey(session.generation, entry.id);
      if (!['queued', 'syncing'].includes(entry.state) || entry.paused) return false;
      if (attemptedInPass.has(entry.id)) return false;
      if (activeEntries.has(key) || resolvingEntries.has(key)) return false;
      if (respectBackoff && entry.id !== targetId && entry.nextRetryAt) {
        const retryAt = Date.parse(entry.nextRetryAt);
        if (Number.isFinite(retryAt) && retryAt > now) return false;
      }
      if (entry.recordId) {
        if (runningRecordIds.has(entry.recordId)) return false;
        if (earliestByRecordId.get(entry.recordId) !== entry.id) return false;
      }
      return true;
    });

    candidates.sort((a, b) => {
      if (targetId && a.id === targetId) return -1;
      if (targetId && b.id === targetId) return 1;
      return Number(isHeavySubmission(a)) - Number(isHeavySubmission(b));
    });

    let started = 0;
    for (const entry of candidates) {
      if (runningTotal >= MAX_CONCURRENT_SUBMISSIONS) break;
      const heavy = isHeavySubmission(entry);
      if (heavy && runningHeavy >= MAX_CONCURRENT_HEAVY) continue;

      const key = operationKey(session.generation, entry.id);
      const controller = new AbortController();
      attemptedInPass.add(entry.id);
      runningTotal += 1;
      if (heavy) runningHeavy += 1;
      if (entry.recordId) runningRecordIds.add(entry.recordId);

      const active: ActiveEntry = {
        id: entry.id,
        generation: session.generation,
        recordId: entry.recordId,
        heavy,
        controller,
        cancelled: false,
        promise: Promise.resolve(),
      };
      const promise = processEntry(entry, session, canRun, active).finally(() => {
        if (activeEntries.get(key) === active) activeEntries.delete(key);
        pendingOwned.delete(promise);
      });
      active.promise = promise;
      activeEntries.set(key, active);
      launchedInPass.add(promise);
      pendingOwned.add(promise);
      started += 1;
    }
    return started;
  };

  await scheduleAvailable();
  if (!launchedInPass.size) {
    const existing = targetId
      ? ([activeEntries.get(operationKey(session.generation, targetId))?.promise].filter(Boolean) as Promise<void>[])
      : activeForGeneration(session.generation).map(item => item.promise);
    if (!existing.length) return;
    await Promise.allSettled(existing);
    await scheduleAvailable();
  }

  while (pendingOwned.size && isCurrentSession(session) && canRun()) {
    await Promise.race(pendingOwned);
    await scheduleAvailable();
  }
  if (pendingOwned.size) {
    await Promise.allSettled(pendingOwned);
  }
}
