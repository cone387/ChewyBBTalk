/**
 * electron-store 封装 + 类型约束。
 *
 * 结构对齐 design.md "数据模型" 章节的 schema。
 */
import Store from 'electron-store';
import { migrateComposeV1 } from './migrations/composeV1';
import type { SubmissionIntent, UploadItem } from '../shared/ipc-types';
import type { Edge } from '../shared/constants';
import type { PreferredSnapPoint } from './ball/snap';

export interface BallState {
  position: { x: number; y: number; displayId: number | null } | null;
  snapPreferred: Record<string, PreferredSnapPoint[]>; // key = displayId as string
  snappedEdge: Edge | null;
  size: number;
  color: string;
  hideOnFullscreen: boolean;
  visible?: boolean;
}

export interface SettingsSchema {
  windows?: Partial<Record<'compose' | 'settings' | 'login', { x: number; y: number }>>;
  auth: {
    apiUrl: string;
    email: string;
    displayName: string;
    username?: string;
    userId?: string;
    refreshToken?: string;
    encryptedRefreshToken?: string;
  };
  ball: BallState;
  general: {
    autoStart: boolean;
    notifyOnPublish: boolean;
    webUrl: string;
    submitShortcut?: 'enter' | 'mod+enter';
    autoHideAfterPublish?: boolean;
  };
  hotkey: { toggleBall: string; newBBTalk: string; toggleCompose?: string };
  compose: {
    pinned?: boolean;
    uploads?: Record<string, UploadItem[]>;
    draft: string;
    visibility: 'public' | 'private';
    lastSize: { width: number; height: number } | null;
    outbox: unknown[];
    drafts?: Record<string, string>;
    submissions?: Record<string, SubmissionIntent>;
    submissionsVersion?: number;
  };
  ai: { provider: string; openaiApiKey: string; customEndpoint: string };
}

const DEFAULTS: SettingsSchema = {
  auth: { apiUrl: 'https://bbtalk.space', email: '', displayName: '' },
  ball: {
    position: null,
    snapPreferred: {},
    snappedEdge: null,
    size: 56,
    color: '#3B82F6',
    hideOnFullscreen: true,
  },
  general: {
    autoStart: false,
    notifyOnPublish: true,
    webUrl: 'https://bbtalk.space',
  },
  hotkey: {
    toggleBall: 'CommandOrControl+Shift+B',
    newBBTalk: 'CommandOrControl+Shift+N',
  },
  compose: { draft: '', visibility: 'private', lastSize: null, outbox: [] },
  ai: { provider: 'noop', openaiApiKey: '', customEndpoint: '' },
};

// electron-store 默认路径 = app.getPath('userData')/config.json
export const store = new Store<SettingsSchema>({
  name: 'chewybbtalk',
  defaults: DEFAULTS,
});

const savedCompose = store.get('compose');
const migratedCompose = migrateComposeV1(savedCompose);
if (migratedCompose !== savedCompose) store.set('compose', migratedCompose);

export function getBallState(): BallState {
  return store.get('ball');
}

export function setBallPosition(x: number, y: number, displayId: number | null): void {
  const ball = store.get('ball');
  store.set('ball', { ...ball, position: { x: Math.round(x), y: Math.round(y), displayId } });
}

export function setSnappedEdge(edge: Edge | null): void {
  const ball = store.get('ball');
  store.set('ball', { ...ball, snappedEdge: edge });
}

export function getSnapPreferred(displayId: number): PreferredSnapPoint[] {
  const ball = store.get('ball');
  return ball.snapPreferred[String(displayId)] ?? [];
}

export function setSnapPreferred(displayId: number, points: PreferredSnapPoint[]): void {
  const ball = store.get('ball');
  store.set('ball', {
    ...ball,
    snapPreferred: { ...ball.snapPreferred, [String(displayId)]: points },
  });
}
