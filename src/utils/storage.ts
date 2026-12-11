import type { InterpretResponse, LangCode, RegisterMode, TranslationEntry } from '../types';

const HISTORY_KEY = 'laam_translation_history_v1';
const LEARNED_CACHE_KEY = 'laam_learned_offline_cache_v1';
const PREFS_KEY = 'laam_user_preferences_v1';

export interface LearnedCacheItem {
  sourceText: string;
  sourceLang: LangCode;
  targetLang: LangCode;
  translatedText: string;
  pronunciation?: string;
}

export interface UserPreferences {
  langA: LangCode;
  langB: LangCode;
  register: RegisterMode;
  autoSpeak: boolean;
  autoContinue: boolean;
  darkMode: boolean;
  forceOffline: boolean;
  faceToFace: boolean;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  langA: 'th',
  langB: 'ja',
  register: 'polite',
  autoSpeak: true,
  autoContinue: true,
  darkMode: false,
  forceOffline: false,
  faceToFace: false,
};

export function loadPreferences(): UserPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    return { ...DEFAULT_PREFERENCES, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(prefs: UserPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadHistory(): TranslationEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveHistory(entries: TranslationEntry[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, 300)));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLearnedCache(): LearnedCacheItem[] {
  try {
    const raw = localStorage.getItem(LEARNED_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function addToLearnedCache(item: LearnedCacheItem): void {
  try {
    const existing = loadLearnedCache();
    const filtered = existing.filter(
      (e) =>
        !(
          e.sourceText.trim().toLowerCase() === item.sourceText.trim().toLowerCase() &&
          e.targetLang === item.targetLang
        ),
    );
    const updated = [item, ...filtered].slice(0, 300);
    localStorage.setItem(LEARNED_CACHE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota errors
  }
}

export function detectLanguageScript(text: string, fallback: LangCode = 'th'): LangCode {
  if (/[\u0E00-\u0E7F]/.test(text)) return 'th';
  if (/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FAF]/.test(text)) return 'ja';
  if (/[a-zA-Z]/.test(text)) return 'en';
  return fallback;
}

export function translateFromLocalCache(params: {
  text: string;
  langA: LangCode;
  langB: LangCode;
  forcedSourceLang?: LangCode;
}): InterpretResponse {
  const { text, langA, langB, forcedSourceLang } = params;
  const trimmed = text.trim();
  const detectedLang = forcedSourceLang || detectLanguageScript(trimmed, langA);
  const targetLang: LangCode = detectedLang === langA ? langB : langA;
  const norm = trimmed.toLowerCase();

  const cache = loadLearnedCache();
  const match = cache.find(
    (item) => item.sourceText.trim().toLowerCase() === norm && item.targetLang === targetLang,
  );

  if (match) {
    return {
      detectedLang: match.sourceLang,
      targetLang: match.targetLang,
      sourceText: trimmed,
      translatedText: match.translatedText,
      pronunciation: match.pronunciation,
      nuanceNote: 'ดึงจากประวัติการแปลที่เคยบันทึกไว้',
    };
  }

  const offlineNotice: Record<LangCode, string> = {
    th: `โหมดออฟไลน์: ยังไม่มีบันทึกคำแปลสำหรับ "${trimmed}" (กรุณาเชื่อมต่ออินเทอร์เน็ตเพื่อแปลประโยคใหม่)`,
    en: `Offline mode: No cached translation for "${trimmed}". Connect to the internet to translate new phrases.`,
    ja: `オフラインモード：「${trimmed}」の保存済み翻訳がありません。新しい文を翻訳するにはインターネットに接続してください。`,
  };

  return {
    detectedLang,
    targetLang,
    sourceText: trimmed,
    translatedText: offlineNotice[targetLang],
  };
}

export function exportHistoryAsText(entries: TranslationEntry[]): string {
  return entries
    .map((e) => {
      const time = new Date(e.timestamp).toLocaleString('th-TH');
      const lines = [
        `[${time}] (${e.sourceLang.toUpperCase()} -> ${e.targetLang.toUpperCase()} · ${e.register} · ${e.engine})`,
        `Original: ${e.sourceText}`,
        `Translated: ${e.translatedText}`,
      ];
      if (e.pronunciation) lines.push(`Reading: ${e.pronunciation}`);
      return lines.join('\n');
    })
    .join('\n\n---\n\n');
}
