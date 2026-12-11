import React, { useMemo, useState } from 'react';
import {
  Copy,
  Download,
  Search,
  Star,
  Trash2,
  Volume2,
  Check,
} from 'lucide-react';
import type { LangCode, TranslationEntry } from '../types';
import { exportHistoryAsText } from '../utils/storage';

interface HistoryPanelProps {
  entries: TranslationEntry[];
  onToggleFavorite: (id: string) => void;
  onDeleteEntry: (id: string) => void;
  onClearAll: () => void;
  onSpeakText: (text: string, lang: LangCode) => void;
  compact?: boolean;
}

const LANG_LABEL: Record<LangCode, string> = {
  th: 'ไทย',
  en: 'English',
  ja: '日本語',
};

const REGISTER_LABEL: Record<string, string> = {
  polite: 'สุภาพ',
  casual: 'เป็นกันเอง',
  business: 'ธุรกิจ',
};

export const HistoryPanel: React.FC<HistoryPanelProps> = ({
  entries,
  onToggleFavorite,
  onDeleteEntry,
  onClearAll,
  onSpeakText,
  compact = false,
}) => {
  const [filter, setFilter] = useState<'all' | 'favorites'>('all');
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter === 'favorites' && !entry.favorite) return false;
      if (!q) return true;
      return (
        entry.sourceText.toLowerCase().includes(q) ||
        entry.translatedText.toLowerCase().includes(q) ||
        (entry.pronunciation || '').toLowerCase().includes(q)
      );
    });
  }, [entries, filter, query]);

  const handleCopy = async (entry: TranslationEntry) => {
    const textToCopy = `${entry.sourceText}\n${entry.translatedText}`;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedId(entry.id);
      setTimeout(() => setCopiedId((prev) => (prev === entry.id ? null : prev)), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleExport = () => {
    if (entries.length === 0) return;
    const content = exportHistoryAsText(entries);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `laam-history-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-3 border-b border-slate-200 pb-3 dark:border-slate-800">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ค้นหาประวัติการแปล..."
            className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100 dark:focus:border-blue-500 dark:focus:bg-slate-900"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`min-h-[34px] whitespace-nowrap shrink-0 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                filter === 'all'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              ทั้งหมด ({entries.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('favorites')}
              className={`min-h-[34px] whitespace-nowrap shrink-0 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                filter === 'favorites'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              รายการโปรด
            </button>
          </div>

          <div className="flex items-center gap-1">
            {entries.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleExport}
                  title="ส่งออกประวัติเป็นไฟล์ข้อความ"
                  aria-label="ส่งออกประวัติเป็นไฟล์ข้อความ"
                  className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>ส่งออก</span>
                </button>
                {confirmClear ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClearAll();
                      setConfirmClear(false);
                    }}
                    className="min-h-[38px] whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                  >
                    ยืนยันลบ
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    title="ล้างประวัติทั้งหมด"
                    aria-label="ล้างประวัติทั้งหมด"
                    className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <div className="mt-3 flex-1 space-y-2.5 overflow-y-auto pr-1">
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 px-4 py-10 text-center dark:border-slate-800">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {filter === 'favorites'
                ? 'ยังไม่มีรายการโปรด'
                : 'ยังไม่มีประวัติการแปลที่บันทึกไว้'}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              บทสนทนาที่แปลจะถูกบันทึกอัตโนมัติในเครื่องและเปิดดูย้อนหลังได้แม้ไม่มีเน็ต
            </p>
          </div>
        ) : (
          filtered.map((entry) => {
            const timeStr = new Date(entry.timestamp).toLocaleTimeString('th-TH', {
              hour: '2-digit',
              minute: '2-digit',
            });
            return (
              <div
                key={entry.id}
                className="rounded-xl border border-slate-200 bg-white p-3.5 transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {LANG_LABEL[entry.sourceLang]} → {LANG_LABEL[entry.targetLang]}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{timeStr}</span>
                    <span aria-hidden="true">·</span>
                    <span>{REGISTER_LABEL[entry.register] || entry.register}</span>
                    <span aria-hidden="true">·</span>
                    <span>{entry.engine === 'ai' ? 'AI' : 'ออฟไลน์'}</span>
                  </div>

                  <div className="flex items-center">
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(entry.id)}
                      aria-label={entry.favorite ? 'นำออกจากรายการโปรด' : 'บันทึกเป็นรายการโปรด'}
                      className={`inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg transition-colors ${
                        entry.favorite
                          ? 'text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-950/30'
                          : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      <Star className={`h-4 w-4 ${entry.favorite ? 'fill-current' : ''}`} />
                    </button>
                    {!compact && (
                      <button
                        type="button"
                        onClick={() => onDeleteEntry(entry.id)}
                        aria-label="ลบรายการนี้"
                        className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                <p className="mt-1.5 text-sm text-slate-700 dark:text-slate-300">
                  {entry.sourceText}
                </p>
                <p className="mt-1 text-base font-semibold text-slate-900 dark:text-white">
                  {entry.translatedText}
                </p>
                {entry.pronunciation && (
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {entry.pronunciation}
                  </p>
                )}

                <div className="mt-2.5 flex items-center gap-1 border-t border-slate-100 pt-2 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => onSpeakText(entry.translatedText, entry.targetLang)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/50"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>ฟังเสียงแปล</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy(entry)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    {copiedId === entry.id ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-teal-600" aria-hidden="true" />
                        <span>คัดลอกแล้ว</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>คัดลอก</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
