import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Copy,
  FlipVertical2,
  History,
  Mic,
  MicOff,
  Moon,
  Send,
  Star,
  Sun,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  RefreshCw,
} from 'lucide-react';
import type {
  InterpretResponse,
  LangCode,
  RegisterMode,
  TranslationEntry,
} from './types';
import {
  addToLearnedCache,
  loadHistory,
  loadPreferences,
  saveHistory,
  savePreferences,
  translateFromLocalCache,
  type UserPreferences,
} from './utils/storage';
import {
  playBase64Wav,
  speakWithBrowserTTS,
  stopAllPlayback,
  unlockAudioPlayback,
} from './utils/audio';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useAutoInterpreter } from './hooks/useAutoInterpreter';
import { WaveformVisualizer } from './components/WaveformVisualizer';
import { HistoryPanel } from './components/HistoryPanel';
import { PWAInstallButton } from './components/PWAInstallButton';

type MainTab = 'interpreter' | 'history';

const LANGUAGES: Array<{ code: LangCode; nameTh: string; native: string; short: string }> = [
  { code: 'th', nameTh: 'ไทย', native: 'ภาษาไทย', short: 'TH' },
  { code: 'en', nameTh: 'อังกฤษ', native: 'English', short: 'EN' },
  { code: 'ja', nameTh: 'ญี่ปุ่น', native: '日本語', short: 'JA' },
];

const LANG_NAME_TH: Record<LangCode, string> = {
  th: 'ไทย',
  en: 'อังกฤษ',
  ja: 'ญี่ปุ่น',
};

const REGISTER_OPTIONS: Array<{ id: RegisterMode; label: string }> = [
  { id: 'polite', label: 'สุภาพ' },
  { id: 'casual', label: 'เป็นกันเอง' },
  { id: 'business', label: 'ธุรกิจ' },
];

const QUICK_STARTERS: Array<{ label: string; text: string }> = [
  { label: 'สั่งอาหารไม่เผ็ด', text: 'ขอเมนูแนะนำที่ไม่เผ็ดหน่อยครับ' },
  { label: 'ถามทางไปสถานีรถไฟ', text: 'Excuse me, where is the nearest train station?' },
  { label: 'ทักทายธุรกิจภาษาญี่ปุ่น', text: '本日はよろしくお願いいたします。' },
];

export default function App() {
  const networkOnline = useOnlineStatus();
  const [prefs, setPrefs] = useState<UserPreferences>(() => loadPreferences());
  const [history, setHistory] = useState<TranslationEntry[]>(() => loadHistory());
  const [sessionFeedIds, setSessionFeedIds] = useState<string[]>([]);

  const [activeTab, setActiveTab] = useState<MainTab>('interpreter');
  const [textInput, setTextInput] = useState('');
  const [isTranslatingText, setIsTranslatingText] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const isEffectiveOffline = !networkOnline || prefs.forceOffline;

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (prefs.darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    savePreferences(prefs);
  }, [prefs]);

  // Save history whenever updated
  useEffect(() => {
    saveHistory(history);
  }, [history]);

  // Preload browser speechSynthesis voices
  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
    }
  }, []);

  const sessionEntries = useMemo(() => {
    if (sessionFeedIds.length === 0) return [];
    const map = new Map(history.map((h) => [h.id, h]));
    return sessionFeedIds.map((id) => map.get(id)).filter((x): x is TranslationEntry => Boolean(x));
  }, [history, sessionFeedIds]);

  const latestSessionEntry = sessionEntries[sessionEntries.length - 1] || null;

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [sessionEntries.length]);

  const speakTranslatedAudio = useCallback(
    async (
      text: string,
      lang: LangCode,
      onSpeechState?: (speaking: boolean) => void,
      preloadedBase64?: string,
    ) => {
      if (!text.trim()) return;
      unlockAudioPlayback();
      onSpeechState?.(true);
      try {
        if (preloadedBase64) {
          const played = await playBase64Wav(preloadedBase64);
          if (played) return;
        }
        if (!isEffectiveOffline) {
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, language: lang }),
          });
          if (res.ok) {
            const data = (await res.json()) as { audioBase64?: string };
            if (data.audioBase64) {
              const played = await playBase64Wav(data.audioBase64);
              if (played) return;
            }
          }
        }
        await speakWithBrowserTTS(text, lang);
      } catch {
        await speakWithBrowserTTS(text, lang);
      } finally {
        onSpeechState?.(false);
      }
    },
    [isEffectiveOffline],
  );

  // Ref wrapper so useAutoInterpreter can trigger TTS cleanly without circular hook order
  const interpreterSpeakHookRef = useRef<(speaking: boolean) => void>(() => {});

  const appendTranslationResult = useCallback(
    async (
      result: InterpretResponse,
      engine: 'ai' | 'offline',
      shouldSpeak: boolean,
    ) => {
      const entry: TranslationEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        sourceLang: result.detectedLang,
        targetLang: result.targetLang,
        sourceText: result.sourceText,
        translatedText: result.translatedText,
        pronunciation: result.pronunciation,
        nuanceNote: result.nuanceNote,
        register: prefs.register,
        engine,
        favorite: false,
      };

      setHistory((prev) => [entry, ...prev]);
      setSessionFeedIds((prev) => [...prev, entry.id]);

      if (engine === 'ai') {
        addToLearnedCache({
          sourceText: result.sourceText,
          sourceLang: result.detectedLang,
          targetLang: result.targetLang,
          translatedText: result.translatedText,
          pronunciation: result.pronunciation,
        });
      }

      if (shouldSpeak && result.translatedText) {
        await speakTranslatedAudio(
          result.translatedText,
          result.targetLang,
          (s) => interpreterSpeakHookRef.current(s),
          result.audioBase64,
        );
      }
    },
    [prefs.register, speakTranslatedAudio],
  );

  const recentContext = useMemo(
    () =>
      sessionEntries.slice(-4).map((e) => ({
        sourceLang: e.sourceLang,
        targetLang: e.targetLang,
        sourceText: e.sourceText,
        translatedText: e.translatedText,
      })),
    [sessionEntries],
  );

  const handleAudioCaptured = useCallback(
    async (wavBase64: string) => {
      setErrorBanner(null);
      try {
        const res = await fetch('/api/interpret-audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: wavBase64,
            mimeType: 'audio/wav',
            langA: prefs.langA,
            langB: prefs.langB,
            register: prefs.register,
            forcedSourceLang: interpreterForcedSpeakerRef.current,
            historyContext: recentContext,
            includeTts: prefs.autoSpeak,
          }),
        });

        const data = (await res.json()) as InterpretResponse & { error?: string };
        if (!res.ok) {
          setErrorBanner(data.error || 'ไม่สามารถแปลเสียงได้ในขณะนี้');
          return;
        }
        if (data.empty || !data.translatedText) {
          return;
        }
        await appendTranslationResult(data, 'ai', prefs.autoSpeak);
      } catch {
        setErrorBanner('ขาดการเชื่อมต่ออินเทอร์เน็ต — สลับเป็นโหมดออฟไลน์ชั่วคราว');
      }
    },
    [appendTranslationResult, prefs.autoSpeak, prefs.langA, prefs.langB, prefs.register, recentContext],
  );

  const handleOfflineTranscript = useCallback(
    async (transcript: string) => {
      setErrorBanner(null);
      const result = translateFromLocalCache({
        text: transcript,
        langA: prefs.langA,
        langB: prefs.langB,
        forcedSourceLang: interpreterForcedSpeakerRef.current,
      });
      await appendTranslationResult(result, 'offline', prefs.autoSpeak);
    },
    [appendTranslationResult, prefs.autoSpeak, prefs.langA, prefs.langB],
  );

  const interpreterForcedSpeakerRef = useRef<LangCode | undefined>(undefined);

  const interpreter = useAutoInterpreter({
    isOffline: isEffectiveOffline,
    langA: prefs.langA,
    autoContinue: prefs.autoContinue,
    onAudioCaptured: handleAudioCaptured,
    onOfflineTranscript: handleOfflineTranscript,
    onError: (msg) => setErrorBanner(msg),
  });

  interpreterSpeakHookRef.current = interpreter.setSpeakingState;
  interpreterForcedSpeakerRef.current = interpreter.forcedSpeaker;

  const handleTranslateText = async (overrideText?: string, forcedLang?: LangCode) => {
    const raw = (overrideText ?? textInput).trim();
    if (!raw || isTranslatingText) return;

    unlockAudioPlayback();
    setErrorBanner(null);
    if (!overrideText) setTextInput('');
    setIsTranslatingText(true);

    try {
      if (isEffectiveOffline) {
        const offlineResult = translateFromLocalCache({
          text: raw,
          langA: prefs.langA,
          langB: prefs.langB,
          forcedSourceLang: forcedLang,
        });
        await appendTranslationResult(offlineResult, 'offline', prefs.autoSpeak);
        return;
      }

      const res = await fetch('/api/translate-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: raw,
          langA: prefs.langA,
          langB: prefs.langB,
          register: prefs.register,
          forcedSourceLang: forcedLang,
          historyContext: recentContext,
          includeTts: prefs.autoSpeak,
        }),
      });

      const data = (await res.json()) as InterpretResponse & { error?: string };
      if (!res.ok) {
        const offlineResult = translateFromLocalCache({
          text: raw,
          langA: prefs.langA,
          langB: prefs.langB,
          forcedSourceLang: forcedLang,
        });
        setErrorBanner(
          data.error
            ? `${data.error} (แสดงผลจากประวัติที่บันทึกไว้แทน)`
            : 'เชื่อมต่อ AI ไม่สำเร็จ — แสดงผลจากประวัติที่บันทึกไว้',
        );
        await appendTranslationResult(offlineResult, 'offline', prefs.autoSpeak);
        return;
      }

      await appendTranslationResult(data, 'ai', prefs.autoSpeak);
    } catch {
      const offlineResult = translateFromLocalCache({
        text: raw,
        langA: prefs.langA,
        langB: prefs.langB,
        forcedSourceLang: forcedLang,
      });
      await appendTranslationResult(offlineResult, 'offline', prefs.autoSpeak);
    } finally {
      setIsTranslatingText(false);
    }
  };

  const handleLanguageChange = (slot: 'A' | 'B', nextCode: LangCode) => {
    setPrefs((prev) => {
      if (slot === 'A') {
        if (nextCode === prev.langB) {
          return { ...prev, langA: nextCode, langB: prev.langA };
        }
        return { ...prev, langA: nextCode };
      } else {
        if (nextCode === prev.langA) {
          return { ...prev, langB: nextCode, langA: prev.langB };
        }
        return { ...prev, langB: nextCode };
      }
    });
  };

  const handleSwapLanguages = () => {
    setPrefs((prev) => ({ ...prev, langA: prev.langB, langB: prev.langA }));
  };

  const handleToggleFavorite = (id: string) => {
    setHistory((prev) =>
      prev.map((item) => (item.id === id ? { ...item, favorite: !item.favorite } : item)),
    );
  };

  const handleDeleteEntry = (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
    setSessionFeedIds((prev) => prev.filter((sid) => sid !== id));
  };

  const handleClearHistory = () => {
    setHistory([]);
    setSessionFeedIds([]);
  };

  const handleCopyEntry = async (entry: TranslationEntry) => {
    try {
      await navigator.clipboard.writeText(`${entry.sourceText}\n${entry.translatedText}`);
      setCopiedId(entry.id);
      setTimeout(() => setCopiedId((prev) => (prev === entry.id ? null : prev)), 1500);
    } catch {
      // Ignore
    }
  };

  const toggleMainInterpreter = () => {
    unlockAudioPlayback();
    setErrorBanner(null);
    if (interpreter.isAutoMode) {
      stopAllPlayback();
      void interpreter.stopOrFlush();
    } else {
      void interpreter.start(undefined);
    }
  };

  const statusText = useMemo(() => {
    switch (interpreter.state) {
      case 'listening':
        return interpreter.forcedSpeaker
          ? `กำลังฟังภาษา${LANG_NAME_TH[interpreter.forcedSpeaker]} — พูดจบแล้วหยุดสักครู่ ระบบจะแปลอัตโนมัติ`
          : `กำลังฟังอัตโนมัติ (${LANG_NAME_TH[prefs.langA]} / ${LANG_NAME_TH[prefs.langB]}) — พูดจบแล้วหยุดสักครู่ ระบบจะแปลให้ทันที`;
      case 'speech':
        return interpreter.isPausedWaitingFlush
          ? 'ตรวจพบว่าหยุดพูดแล้ว — กำลังส่งแปลอัตโนมัติ...'
          : 'กำลังรับเสียงพูด — หยุดพูดสักครู่ระบบจะแปลโดยอัตโนมัติ';
      case 'translating':
        return 'กำลังถอดความและแปลภาษา...';
      case 'speaking':
        return 'กำลังออกเสียงคำแปล...';
      default:
        return isEffectiveOffline
          ? 'โหมดออฟไลน์ — เรียกใช้ประวัติที่บันทึกไว้ในเครื่อง'
          : 'พร้อมเป็นล่ามสนทนาโต้ตอบอัตโนมัติ';
    }
  }, [interpreter.state, interpreter.forcedSpeaker, interpreter.isPausedWaitingFlush, prefs.langA, prefs.langB, isEffectiveOffline]);

  return (
    <div className="flex min-h-screen flex-col bg-[#F8F9FB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Bar Contract: 3 clean zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-8 px-4 sm:px-6">
          {/* Zone 1: Single-element brand wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('interpreter');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 dark:text-white"
          >
            Laam
          </a>

          {/* Zone 2: Clean single-line navigation links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab('interpreter')}
              className={`min-h-[40px] border-b-2 px-1 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'interpreter'
                  ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              ล่ามสนทนา
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`min-h-[40px] border-b-2 px-1 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'history'
                  ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              ประวัติการแปล
            </button>
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setPrefs((p) => ({ ...p, darkMode: !p.darkMode }))}
              aria-label={prefs.darkMode ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}
              title={prefs.darkMode ? 'โหมดสว่าง' : 'โหมดมืด'}
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {prefs.darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col px-4 pt-4 pb-20 sm:px-6 md:pb-8">
        {/* Workspace Control Toolbar */}
        <section
          aria-label="ตั้งค่าภาษาและรูปแบบล่าม"
          className="mb-4 flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-slate-900 lg:flex-row lg:items-center lg:justify-between"
        >
          {/* Language Pair Picker */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
              {LANGUAGES.map((lang) => (
                <button
                  key={`A-${lang.code}`}
                  type="button"
                  onClick={() => handleLanguageChange('A', lang.code)}
                  className={`min-h-[38px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs sm:text-sm font-medium transition-colors ${
                    prefs.langA === lang.code
                      ? 'bg-white text-blue-700 shadow-sm dark:bg-slate-700 dark:text-blue-300'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {lang.nameTh}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleSwapLanguages}
              aria-label="สลับคู่ภาษา"
              title="สลับคู่ภาษา"
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <ArrowLeftRight className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
              {LANGUAGES.map((lang) => (
                <button
                  key={`B-${lang.code}`}
                  type="button"
                  onClick={() => handleLanguageChange('B', lang.code)}
                  className={`min-h-[38px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs sm:text-sm font-medium transition-colors ${
                    prefs.langB === lang.code
                      ? 'bg-white text-teal-700 shadow-sm dark:bg-slate-700 dark:text-teal-300'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {lang.nameTh}
                </button>
              ))}
            </div>
          </div>

          {/* Register + Offline + Face-to-Face Controls */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
              {REGISTER_OPTIONS.map((reg) => (
                <button
                  key={reg.id}
                  type="button"
                  onClick={() => setPrefs((p) => ({ ...p, register: reg.id }))}
                  className={`min-h-[36px] whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                    prefs.register === reg.id
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {reg.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setPrefs((p) => ({ ...p, faceToFace: !p.faceToFace }))}
              className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                prefs.faceToFace
                  ? 'border-blue-600 bg-blue-50 text-blue-800 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <FlipVertical2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>โหมดหันหน้าคุย</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setPrefs((p) => ({ ...p, forceOffline: !p.forceOffline }))
              }
              title="สลับโหมดทำงานออฟไลน์เพื่อประหยัดเน็ตหรือทดสอบขณะไม่มีสัญญาณ"
              className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                isEffectiveOffline
                  ? 'border-amber-500 bg-amber-50 text-amber-800 dark:border-amber-600 dark:bg-amber-950/50 dark:text-amber-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {isEffectiveOffline ? (
                <>
                  <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{!networkOnline ? 'ไม่มีเน็ต · ออฟไลน์' : 'โหมดออฟไลน์'}</span>
                </>
              ) : (
                <>
                  <Wifi className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
                  <span>ออนไลน์ · AI ล่าม</span>
                </>
              )}
            </button>
          </div>
        </section>

        {/* Dedicated History View on Mobile or when top tab History selected */}
        {activeTab === 'history' ? (
          <section className="flex-1 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                ประวัติการแปลที่บันทึกไว้
              </h1>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {history.length} รายการ
              </span>
            </div>
            <div className="h-[calc(100vh-280px)] min-h-[400px]">
              <HistoryPanel
                entries={history}
                onToggleFavorite={handleToggleFavorite}
                onDeleteEntry={handleDeleteEntry}
                onClearAll={handleClearHistory}
                onSpeakText={(txt, lang) => void speakTranslatedAudio(txt, lang)}
              />
            </div>
          </section>
        ) : (
          /* Primary Interpreter Workspace: 2-Column Desktop Grid */
          <div className="grid flex-1 grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left / Center: Live Conversation Stage (8 cols) */}
            <section className="flex flex-col rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-8">
              {/* Optional Face-to-Face Flipped Card for person across the table */}
              {prefs.faceToFace && latestSessionEntry && (
                <div className="rotate-180 border-t border-slate-200 bg-slate-50 px-5 py-4 text-center dark:border-slate-800 dark:bg-slate-800/60">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {LANG_NAME_TH[latestSessionEntry.sourceLang]} → {LANG_NAME_TH[latestSessionEntry.targetLang]}
                  </p>
                  <p className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white">
                    {latestSessionEntry.translatedText}
                  </p>
                  {latestSessionEntry.pronunciation && (
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                      {latestSessionEntry.pronunciation}
                    </p>
                  )}
                </div>
              )}

              {/* Conversation Stream */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-6" style={{ minHeight: '340px', maxHeight: 'calc(100vh - 380px)' }}>
                {sessionEntries.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center py-8 text-center">
                    <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-400">
                      <Mic className="h-7 w-7" aria-hidden="true" />
                    </div>
                    <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 text-balance dark:text-white">
                      ล่ามแปลภาษาเรียลไทม์ ({LANG_NAME_TH[prefs.langA]} ⇄ {LANG_NAME_TH[prefs.langB]})
                    </h1>
                    <p className="mt-2 max-w-lg text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                      กดปุ่มไมโครโฟนด้านล่างแล้วพูดได้ทันที ระบบจะแยกภาษาที่พูดให้อัตโนมัติ แปลเป็นภาษาคู่สนทนา และออกเสียงตอบโต้ต่อเนื่องเหมือนมีล่ามส่วนตัว
                    </p>

                    <div className="mt-6 flex flex-wrap justify-center gap-2">
                      {QUICK_STARTERS.map((starter) => (
                        <button
                          key={starter.label}
                          type="button"
                          onClick={() => void handleTranslateText(starter.text)}
                          className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-600 dark:hover:bg-blue-950/40"
                        >
                          ลองแปล: {starter.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {sessionEntries.map((entry) => {
                      const isSpeakerA = entry.sourceLang === prefs.langA;
                      const timeStr = new Date(entry.timestamp).toLocaleTimeString('th-TH', {
                        hour: '2-digit',
                        minute: '2-digit',
                      });

                      return (
                        <article
                          key={entry.id}
                          className={`rounded-2xl border p-4 sm:p-5 transition-colors ${
                            isSpeakerA
                              ? 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                              : 'border-teal-200/80 bg-teal-50/40 dark:border-teal-900/60 dark:bg-teal-950/20'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                              <span
                                className={`font-semibold ${
                                  isSpeakerA
                                    ? 'text-blue-700 dark:text-blue-400'
                                    : 'text-teal-700 dark:text-teal-400'
                                }`}
                              >
                                {LANG_NAME_TH[entry.sourceLang]} → {LANG_NAME_TH[entry.targetLang]}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">{timeStr}</span>
                              <span aria-hidden="true">·</span>
                              <span>{entry.engine === 'ai' ? 'AI ล่าม' : 'ออฟไลน์'}</span>
                            </div>

                            <div className="flex items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void speakTranslatedAudio(entry.translatedText, entry.targetLang)
                                }
                                aria-label="ฟังเสียงคำแปลซ้ำ"
                                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-blue-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-blue-400"
                              >
                                <Volume2 className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleCopyEntry(entry)}
                                aria-label="คัดลอกข้อความ"
                                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                              >
                                {copiedId === entry.id ? (
                                  <Check className="h-4 w-4 text-teal-600" />
                                ) : (
                                  <Copy className="h-4 w-4" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleFavorite(entry.id)}
                                aria-label={entry.favorite ? 'นำออกจากรายการโปรด' : 'บันทึกรายการโปรด'}
                                className={`inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg transition-colors ${
                                  entry.favorite
                                    ? 'text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-950/30'
                                    : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800'
                                }`}
                              >
                                <Star className={`h-4 w-4 ${entry.favorite ? 'fill-current' : ''}`} />
                              </button>
                            </div>
                          </div>

                          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                            {entry.sourceText}
                          </p>
                          <p className="mt-1.5 font-display text-xl sm:text-2xl font-bold leading-snug text-slate-900 dark:text-white">
                            {entry.translatedText}
                          </p>

                          {entry.pronunciation && (
                            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                              {entry.pronunciation}
                            </p>
                          )}
                          {entry.nuanceNote && (
                            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                              หมายเหตุ: {entry.nuanceNote}
                            </p>
                          )}
                        </article>
                      );
                    })}
                    <div ref={feedEndRef} />
                  </div>
                )}
              </div>

              {/* Error / Notice Banner */}
              {errorBanner && (
                <div
                  role="alert"
                  className="mx-4 mb-2 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 sm:mx-6"
                >
                  <span>{errorBanner}</span>
                  <button
                    type="button"
                    onClick={() => setErrorBanner(null)}
                    className="shrink-0 font-semibold underline"
                  >
                    ปิด
                  </button>
                </div>
              )}

              {/* Bottom Interpreter Control Dock */}
              <div className="border-t border-slate-200 bg-slate-50/70 p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900/60">
                {/* Live Waveform & Status */}
                <div className="mb-3 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                    <span>{statusText}</span>
                    {interpreter.interimText && (
                      <span className="truncate max-w-[55%] text-blue-700 dark:text-blue-400">
                        “{interpreter.interimText}”
                      </span>
                    )}
                  </div>
                  <WaveformVisualizer
                    active={interpreter.state === 'listening' || interpreter.state === 'speech'}
                    speaking={interpreter.state === 'speaking'}
                    processing={interpreter.state === 'translating'}
                    levelRef={interpreter.levelRef}
                  />
                </div>

                {/* Primary Voice Action Row */}
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Main Auto Interpreter CTA */}
                    <button
                      type="button"
                      onClick={toggleMainInterpreter}
                      className={`inline-flex min-h-[48px] flex-1 sm:flex-none items-center justify-center gap-2.5 whitespace-nowrap rounded-xl px-6 py-3 text-sm font-semibold text-white shadow-sm transition-all active:scale-[0.98] ${
                        interpreter.isAutoMode
                          ? 'bg-red-600 hover:bg-red-700'
                          : 'bg-blue-700 hover:bg-blue-800'
                      }`}
                    >
                      {interpreter.isAutoMode ? (
                        <>
                          <MicOff className="h-5 w-5" aria-hidden="true" />
                          <span>หยุดล่ามอัตโนมัติ</span>
                        </>
                      ) : (
                        <>
                          <Mic className="h-5 w-5" aria-hidden="true" />
                          <span>เริ่มล่ามอัตโนมัติ</span>
                        </>
                      )}
                    </button>

                    {interpreter.state === 'speech' && (
                      <button
                        type="button"
                        onClick={() => void interpreter.flushNow()}
                        className="inline-flex min-h-[48px] items-center gap-2 whitespace-nowrap rounded-xl border border-blue-600 bg-white px-4 py-2.5 text-sm font-medium text-blue-700 hover:bg-blue-50 dark:border-blue-500 dark:bg-slate-800 dark:text-blue-300"
                      >
                        <Send className="h-4 w-4" aria-hidden="true" />
                        <span>แปลทันที</span>
                      </button>
                    )}

                    {/* Quick Single-Language Speaker Buttons when idle */}
                    {!interpreter.isAutoMode && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setErrorBanner(null);
                            void interpreter.start(prefs.langA);
                          }}
                          className="inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-500"
                        >
                          <Mic className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />
                          <span>พูด{LANG_NAME_TH[prefs.langA]}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setErrorBanner(null);
                            void interpreter.start(prefs.langB);
                          }}
                          className="inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-teal-400 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-teal-500"
                        >
                          <Mic className="h-3.5 w-3.5 text-teal-600" aria-hidden="true" />
                          <span>พูด{LANG_NAME_TH[prefs.langB]}</span>
                        </button>
                      </>
                    )}
                  </div>

                  {/* Auto-Speak & Auto-Continue Toggles */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPrefs((p) => ({ ...p, autoSpeak: !p.autoSpeak }))}
                      className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        prefs.autoSpeak
                          ? 'bg-slate-200/80 text-slate-900 dark:bg-slate-800 dark:text-white'
                          : 'text-slate-500 hover:bg-slate-200/50 dark:text-slate-400 dark:hover:bg-slate-800'
                      }`}
                    >
                      {prefs.autoSpeak ? (
                        <Volume2 className="h-3.5 w-3.5 text-blue-700 dark:text-blue-400" />
                      ) : (
                        <VolumeX className="h-3.5 w-3.5" />
                      )}
                      <span>ออกเสียงอัตโนมัติ</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPrefs((p) => ({ ...p, autoContinue: !p.autoContinue }))}
                      className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        prefs.autoContinue
                          ? 'bg-slate-200/80 text-slate-900 dark:bg-slate-800 dark:text-white'
                          : 'text-slate-500 hover:bg-slate-200/50 dark:text-slate-400 dark:hover:bg-slate-800'
                      }`}
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          prefs.autoContinue ? 'text-teal-700 dark:text-teal-400' : ''
                        }`}
                      />
                      <span>รับฟังต่อเนื่อง</span>
                    </button>
                  </div>
                </div>

                {/* Fast Text Input Fallback */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleTranslateText();
                  }}
                  className="mt-3 flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    placeholder={`พิมพ์ข้อความ (${LANG_NAME_TH[prefs.langA]} / ${LANG_NAME_TH[prefs.langB]} / อังกฤษ) เพื่อแปลทันที...`}
                    className="min-h-[44px] flex-1 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={!textInput.trim() || isTranslatingText}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-blue-700 dark:hover:bg-blue-600"
                  >
                    <Send className="h-4 w-4" aria-hidden="true" />
                    <span>{isTranslatingText ? 'กำลังแปล...' : 'แปล'}</span>
                  </button>
                </form>
              </div>
            </section>

            {/* Right Rail (Desktop): Saved History (4 cols) */}
            <aside className="hidden lg:flex lg:col-span-4 lg:flex-col rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2.5 dark:border-slate-800">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                  <History className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                  <span>ประวัติการแปล</span>
                </div>
                <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                  {history.length} รายการ
                </span>
              </div>

              <div className="min-h-0 flex-1 overflow-hidden" style={{ maxHeight: 'calc(100vh - 250px)' }}>
                <HistoryPanel
                  compact
                  entries={history}
                  onToggleFavorite={handleToggleFavorite}
                  onDeleteEntry={handleDeleteEntry}
                  onClearAll={handleClearHistory}
                  onSpeakText={(txt, lang) => void speakTranslatedAudio(txt, lang)}
                />
              </div>
            </aside>
          </div>
        )}
      </main>

      {/* Mobile Bottom Navigation Bar (<= 15% sticky height cap) */}
      <nav
        aria-label="เมนูหลักบนมือถือ"
        className="fixed right-0 bottom-0 left-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95 md:hidden"
      >
        <div className="grid h-14 grid-cols-2 items-center">
          <button
            type="button"
            onClick={() => setActiveTab('interpreter')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              activeTab === 'interpreter'
                ? 'text-blue-700 dark:text-blue-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Mic className="h-5 w-5" aria-hidden="true" />
            <span>ล่าม</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              activeTab === 'history'
                ? 'text-blue-700 dark:text-blue-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <History className="h-5 w-5" aria-hidden="true" />
            <span>ประวัติ ({history.length})</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
