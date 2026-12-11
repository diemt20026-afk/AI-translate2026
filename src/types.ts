export type LangCode = 'th' | 'en' | 'ja';

export type RegisterMode = 'polite' | 'casual' | 'business';

export type TranslationSource = 'ai' | 'offline';

export interface HistoryTurnContext {
  sourceLang: LangCode;
  targetLang: LangCode;
  sourceText: string;
  translatedText: string;
}

export interface TranslationEntry {
  id: string;
  timestamp: number;
  sourceLang: LangCode;
  targetLang: LangCode;
  sourceText: string;
  translatedText: string;
  pronunciation?: string;
  nuanceNote?: string;
  register: RegisterMode;
  engine: TranslationSource;
  favorite?: boolean;
}

export interface InterpretResponse {
  empty?: boolean;
  detectedLang: LangCode;
  targetLang: LangCode;
  sourceText: string;
  translatedText: string;
  pronunciation?: string;
  nuanceNote?: string;
  audioBase64?: string;
}
