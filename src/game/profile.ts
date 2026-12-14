// 本地存档：累计破坏值（解锁道具用）与静音开关。localStorage 不可用时退回内存。
export interface Profile {
  lifetime: number;
  muted: boolean;
}

export const PROFILE_KEY = 'jinri-yi-chaijia/v1';

export function defaultProfile(): Profile {
  return { lifetime: 0, muted: false };
}

export function loadProfile(storage?: Pick<Storage, 'getItem'>): Profile {
  const s = storage ?? safeStorage();
  if (!s) return defaultProfile();
  try {
    const raw = s.getItem(PROFILE_KEY);
    if (!raw) return defaultProfile();
    const j = JSON.parse(raw) as Partial<Profile>;
    const lifetime = Number.isFinite(j.lifetime) ? Math.max(0, Number(j.lifetime)) : 0;
    return { lifetime, muted: !!j.muted };
  } catch {
    return defaultProfile();
  }
}

export function saveProfile(p: Profile, storage?: Pick<Storage, 'setItem'>): boolean {
  const s = storage ?? safeStorage();
  if (!s) return false;
  try {
    s.setItem(PROFILE_KEY, JSON.stringify({ lifetime: Math.round(p.lifetime), muted: !!p.muted }));
    return true;
  } catch {
    return false;
  }
}

function safeStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}
