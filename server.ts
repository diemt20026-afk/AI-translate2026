import 'dotenv/config';
import http from 'http';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { HistoryTurnContext, LangCode, RegisterMode } from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Module-scope Gemini clients (per gemini-api guidelines)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const VOICE_STYLE_MAP: Record<LangCode, string> = {
  th: 'Clear, natural, warm Thai simultaneous interpreter speaking at a crisp, polite pace.',
  en: 'Clear, natural, articulate English simultaneous interpreter speaking at a friendly, steady pace.',
  ja: 'Clear, natural, polite Japanese simultaneous interpreter with accurate pitch and natural cadence.',
};

function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('500') || msg.includes('ECONNRESET');
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && isTransientError(err)) {
        await new Promise((r) => setTimeout(r, 350 * Math.pow(2, attempt)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function synthesizeTtsWav(text: string, language: LangCode, voiceName?: string): Promise<string | undefined> {
  if (!text.trim()) return undefined;
  const selectedVoice = voiceName || (language === 'ja' ? 'Kore' : language === 'th' ? 'Zephyr' : 'Aoede');
  const response = await withRetry(() =>
    ttsAi.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: text.trim(),
              speechMetadata: {
                style: VOICE_STYLE_MAP[language],
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: selectedVoice },
          },
        },
      },
    }),
  );
  return response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
}

const LANG_NAMES: Record<LangCode, string> = {
  th: 'Thai (ภาษาไทย)',
  en: 'English',
  ja: 'Japanese (日本語)',
};

const REGISTER_GUIDANCE: Record<RegisterMode, string> = {
  polite:
    'Polite, warm, natural conversational interpreter tone. Use polite particles/endings (ครับ/ค่ะ in Thai, です/ます in Japanese, courteous natural English).',
  casual:
    'Friendly, natural everyday spoken tone among friends or peers (เป็นกันเอง in Thai, natural casual Japanese, relaxed conversational English).',
  business:
    'Formal, respectful professional interpreter tone (สุภาพทางการ in Thai, Keigo/敬語 in Japanese, polished executive English).',
};

function sanitizeLang(val: unknown, fallback: LangCode): LangCode {
  if (val === 'th' || val === 'en' || val === 'ja') return val;
  return fallback;
}

function sanitizeRegister(val: unknown): RegisterMode {
  if (val === 'polite' || val === 'casual' || val === 'business') return val;
  return 'polite';
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'API key ไม่ถูกต้องหรือยังไม่ได้ตั้งค่า กรุณาตรวจสอบใน Settings > Secrets',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'โควตาการใช้งาน Gemini API เต็มชั่วคราว กรุณารอสักครู่หรือใช้โหมดออฟไลน์',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE')) {
    return {
      status: 503,
      message: 'ระบบ AI มีผู้ใช้งานหนาแน่นชั่วคราว กรุณาลองใหม่อีกครั้งหรือเปิดโหมดออฟไลน์',
    };
  }
  return {
    status: 500,
    message: raw || 'เกิดข้อผิดพลาดในการเชื่อมต่อระบบแปลภาษา AI',
  };
}

async function runInterpreterTranslation(params: {
  text: string;
  langA: LangCode;
  langB: LangCode;
  register: RegisterMode;
  forcedSourceLang?: LangCode;
  historyContext?: HistoryTurnContext[];
}) {
  const { text, langA, langB, register, forcedSourceLang, historyContext } = params;

  const recentContextText =
    historyContext && historyContext.length > 0
      ? historyContext
          .slice(-4)
          .map(
            (h) =>
              `[${h.sourceLang} -> ${h.targetLang}] "${h.sourceText}" => "${h.translatedText}"`,
          )
          .join('\n')
      : 'None';

  const directionRule = forcedSourceLang
    ? `The speaker is explicitly speaking ${LANG_NAMES[forcedSourceLang]}. Translate it into ${
        forcedSourceLang === langA ? LANG_NAMES[langB] : LANG_NAMES[langA]
      }.`
    : `Auto-detect which language the input is spoken in among Thai ('th'), English ('en'), or Japanese ('ja').
- If the detected language is ${langA} (${LANG_NAMES[langA]}), set targetLang to '${langB}'.
- If the detected language is ${langB} (${LANG_NAMES[langB]}), set targetLang to '${langA}'.
- If the detected language is the third language (neither ${langA} nor ${langB}), set targetLang to '${langB}'.`;

  const systemInstruction = `You are an expert live human simultaneous interpreter facilitating a seamless real-time conversation between speakers of Thai, English, and Japanese.
Your job is ONLY to interpret what the speaker said naturally, accurately, and idiomatically into the target language—never answer questions as an AI assistant, never add conversational filler like "Here is the translation:", and never refuse ordinary speech.

Active conversation pair: Speaker A = ${LANG_NAMES[langA]}, Speaker B = ${LANG_NAMES[langB]}.
${directionRule}
Register / Tone: ${REGISTER_GUIDANCE[register]}

Pronunciation aid rules:
- If targetLang is 'ja', provide clear Romaji in 'pronunciation' (and optionally brief kana reading only if helpful, keep concise).
- If targetLang is 'th', provide easy-to-read Romanized Thai pronunciation in 'pronunciation'.
- If targetLang is 'en', leave 'pronunciation' empty string "".
- 'nuanceNote': Optional 1-short-sentence cultural/politeness hint ONLY when truly helpful (e.g. Keigo or Thai particle nuance), otherwise "".

Recent conversation context (for accurate pronouns and continuity):
${recentContextText}`;

  const translationSchema = {
    type: Type.OBJECT,
    properties: {
      detectedLang: {
        type: Type.STRING,
        description: "Detected source language code: 'th', 'en', or 'ja'.",
      },
      targetLang: {
        type: Type.STRING,
        description: "Target translation language code: 'th', 'en', or 'ja'.",
      },
      sourceText: {
        type: Type.STRING,
        description: 'Cleaned natural transcription of the speaker utterance in its original script.',
      },
      translatedText: {
        type: Type.STRING,
        description: 'Natural, human-interpreter quality translation in the target language.',
      },
      pronunciation: {
        type: Type.STRING,
        description: 'Romaji (for Japanese) or Romanized pronunciation (for Thai), or empty string for English.',
      },
      nuanceNote: {
        type: Type.STRING,
        description: 'Optional concise tone/cultural note in Thai or empty string.',
      },
    },
    required: ['detectedLang', 'targetLang', 'sourceText', 'translatedText', 'pronunciation', 'nuanceNote'],
  };

  let response;
  try {
    // Primary low-latency model for real-time voice interpretation
    response = await withRetry(() =>
      ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: `Interpret this utterance verbatim into the target language:\n"""${text}"""`,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: 'application/json',
          responseSchema: translationSchema,
        },
      }),
    );
  } catch (primaryErr) {
    if (!isTransientError(primaryErr)) throw primaryErr;
    // Fallback to gemini-4-hydrogen on transient 503/500
    response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Interpret this utterance verbatim into the target language:\n"""${text}"""`,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: translationSchema,
      },
    });
  }

  let parsed: {
    detectedLang?: string;
    targetLang?: string;
    sourceText?: string;
    translatedText?: string;
    pronunciation?: string;
    nuanceNote?: string;
  } = {};

  const rawJsonText = (response.text ?? '{}').trim();
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    const match = rawJsonText.match(/\{[\s\S]*\}/);
    if (match) {
      parsed = JSON.parse(match[0]);
    }
  }

  const detectedLang = sanitizeLang(parsed.detectedLang, forcedSourceLang || langA);
  const fallbackTarget = detectedLang === langA ? langB : langA;
  const targetLang = sanitizeLang(parsed.targetLang, fallbackTarget);

  return {
    detectedLang,
    targetLang,
    sourceText: (parsed.sourceText || text).trim(),
    translatedText: (parsed.translatedText || '').trim(),
    pronunciation: (parsed.pronunciation || '').trim() || undefined,
    nuanceNote: (parsed.nuanceNote || '').trim() || undefined,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.post('/api/interpret-audio', async (req: Request, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ในระบบ กรุณาใช้งานโหมดออฟไลน์หรือตรวจสอบ Secrets',
        });
      }

      const { audioBase64, mimeType, langA, langB, register, forcedSourceLang, historyContext, includeTts } =
        req.body as {
          audioBase64?: string;
          mimeType?: string;
          langA?: LangCode;
          langB?: LangCode;
          register?: RegisterMode;
          forcedSourceLang?: LangCode;
          historyContext?: HistoryTurnContext[];
          includeTts?: boolean;
        };

      if (!audioBase64 || typeof audioBase64 !== 'string') {
        return res.status(400).json({ error: 'ไม่พบข้อมูลเสียงสำหรับถอดความ' });
      }

      const safeLangA = sanitizeLang(langA, 'th');
      const safeLangB = sanitizeLang(langB, 'ja');
      const safeRegister = sanitizeRegister(register);
      const safeForced = forcedSourceLang ? sanitizeLang(forcedSourceLang, safeLangA) : undefined;

      // Step 1: Transcribe audio accurately using gemini-3.5-transcribe on v1beta
      const transcribePrompt = safeForced
        ? `Transcribe the spoken ${LANG_NAMES[safeForced]} audio verbatim in its original script. If there is only silence, background noise, or no intelligible speech, output exactly "[SILENCE]". Do not translate or explain.`
        : `Listen to this audio and transcribe the speech verbatim in its original language and script (Thai script for Thai, Japanese script for Japanese, English for English). If there is only silence, breathing, or background noise with no clear words, output exactly "[SILENCE]". Do not translate or add commentary.`;

      const transcribeResponse = await withRetry(() =>
        ttsAi.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: mimeType || 'audio/wav',
                  data: audioBase64,
                },
              },
              { text: transcribePrompt },
            ],
          },
        }),
      );

      const rawTranscript = (transcribeResponse.text ?? '')
        .replace(/^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)+/g, '')
        .trim();

      if (
        !rawTranscript ||
        rawTranscript === '[SILENCE]' ||
        rawTranscript.toLowerCase().includes('[inaudible]') ||
        rawTranscript.toLowerCase().includes('[silence]')
      ) {
        return res.json({ empty: true });
      }

      // Step 2: Interpret & translate naturally with gemini-4-hydrogen
      const interpreted = await runInterpreterTranslation({
        text: rawTranscript,
        langA: safeLangA,
        langB: safeLangB,
        register: safeRegister,
        forcedSourceLang: safeForced,
        historyContext,
      });

      let ttsAudioBase64: string | undefined;
      if (includeTts && interpreted.translatedText) {
        try {
          ttsAudioBase64 = await synthesizeTtsWav(interpreted.translatedText, interpreted.targetLang);
        } catch {
          // Non-fatal: client falls back to /api/tts or browser speechSynthesis
        }
      }

      return res.json({ ...interpreted, audioBase64: ttsAudioBase64 });
    } catch (err) {
      const formatted = formatGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/translate-text', async (req: Request, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY กรุณาใช้โหมดออฟไลน์',
        });
      }

      const { text, langA, langB, register, forcedSourceLang, historyContext, includeTts } = req.body as {
        text?: string;
        langA?: LangCode;
        langB?: LangCode;
        register?: RegisterMode;
        forcedSourceLang?: LangCode;
        historyContext?: HistoryTurnContext[];
        includeTts?: boolean;
      };

      if (!text || !text.trim()) {
        return res.status(400).json({ error: 'กรุณาระบุข้อความที่ต้องการแปล' });
      }

      const safeLangA = sanitizeLang(langA, 'th');
      const safeLangB = sanitizeLang(langB, 'ja');
      const safeRegister = sanitizeRegister(register);
      const safeForced = forcedSourceLang ? sanitizeLang(forcedSourceLang, safeLangA) : undefined;

      const interpreted = await runInterpreterTranslation({
        text: text.trim(),
        langA: safeLangA,
        langB: safeLangB,
        register: safeRegister,
        forcedSourceLang: safeForced,
        historyContext,
      });

      let ttsAudioBase64: string | undefined;
      if (includeTts && interpreted.translatedText) {
        try {
          ttsAudioBase64 = await synthesizeTtsWav(interpreted.translatedText, interpreted.targetLang);
        } catch {
          // Non-fatal
        }
      }

      return res.json({ ...interpreted, audioBase64: ttsAudioBase64 });
    } catch (err) {
      const formatted = formatGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/tts', async (req: Request, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'GEMINI_API_KEY not configured' });
      }

      const { text, language, voiceName } = req.body as {
        text?: string;
        language?: LangCode;
        voiceName?: string;
      };

      if (!text || !text.trim()) {
        return res.status(400).json({ error: 'Missing text for TTS' });
      }

      const safeLang = sanitizeLang(language, 'en');
      const base64Audio = await synthesizeTtsWav(text, safeLang, voiceName);
      if (!base64Audio) {
        return res.status(502).json({ error: 'ไม่สามารถสังเคราะห์เสียงได้' });
      }

      return res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('/{*splat}', (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Laam Voice Interpreter server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
