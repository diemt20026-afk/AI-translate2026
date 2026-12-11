import type { LangCode } from '../types';

/**
 * Downsamples Float32 PCM audio from sourceSampleRate to 16000Hz and encodes as 16-bit mono WAV base64.
 */
export function encodeFloat32ToWavBase64(samples: Float32Array, sourceSampleRate: number): string {
  const targetRate = 16000;
  let resampled: Float32Array;

  if (sourceSampleRate === targetRate) {
    resampled = samples;
  } else {
    const ratio = sourceSampleRate / targetRate;
    const newLength = Math.max(1, Math.round(samples.length / ratio));
    resampled = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      const srcIdx = i * ratio;
      const idx0 = Math.floor(srcIdx);
      const idx1 = Math.min(samples.length - 1, idx0 + 1);
      const frac = srcIdx - idx0;
      resampled[i] = samples[idx0] * (1 - frac) + samples[idx1] * frac;
    }
  }

  const buffer = new ArrayBuffer(44 + resampled.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + resampled.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, resampled.length * 2, true);

  let offset = 44;
  for (let i = 0; i < resampled.length; i++) {
    const s = Math.max(-1, Math.min(1, resampled[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const SPEECH_LANG_MAP: Record<LangCode, string> = {
  th: 'th-TH',
  en: 'en-US',
  ja: 'ja-JP',
};

let playbackCtx: AudioContext | null = null;
let activeSourceNode: AudioBufferSourceNode | null = null;
let activeAudioElement: HTMLAudioElement | null = null;

function getPlaybackContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!playbackCtx || playbackCtx.state === 'closed') {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    playbackCtx = new Ctx();
  }
  return playbackCtx;
}

/**
 * Call synchronously inside user click/tap handlers so async TTS playback is never blocked by browser autoplay rules.
 */
export function unlockAudioPlayback(): void {
  try {
    const ctx = getPlaybackContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const silent = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    }
  } catch {
    // Ignore unlock failures
  }
}

export function stopAllPlayback(): void {
  if (activeSourceNode) {
    try {
      activeSourceNode.onended = null;
      activeSourceNode.stop();
      activeSourceNode.disconnect();
    } catch {
      // Ignore
    }
    activeSourceNode = null;
  }
  if (activeAudioElement) {
    activeAudioElement.pause();
    activeAudioElement.currentTime = 0;
    activeAudioElement = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export async function playBase64Wav(base64Audio: string): Promise<boolean> {
  stopAllPlayback();

  // Primary path: decode via pre-unlocked Web Audio AudioContext (bypasses async autoplay blocks)
  const ctx = getPlaybackContext();
  if (ctx) {
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const binary = atob(base64Audio);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));

      return await new Promise<boolean>((resolve) => {
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(ctx.destination);
        activeSourceNode = source;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (activeSourceNode === source) activeSourceNode = null;
          resolve(true);
        };
        const safetyTimer = setTimeout(finish, Math.max(1500, Math.ceil(audioBuffer.duration * 1000) + 1200));
        source.onended = () => {
          clearTimeout(safetyTimer);
          finish();
        };
        source.start(0);
      });
    } catch {
      // Fall through to HTMLAudioElement
    }
  }

  // Secondary path: HTMLAudioElement
  return await new Promise<boolean>((resolve) => {
    const audio = new Audio(`data:audio/wav;base64,${base64Audio}`);
    activeAudioElement = audio;
    audio.onended = () => {
      activeAudioElement = null;
      resolve(true);
    };
    audio.onerror = () => {
      activeAudioElement = null;
      resolve(false);
    };
    audio.play().catch(() => {
      activeAudioElement = null;
      resolve(false);
    });
  });
}

export function speakWithBrowserTTS(text: string, lang: LangCode): Promise<void> {
  return new Promise((resolve) => {
    stopAllPlayback();
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    const targetBcp = SPEECH_LANG_MAP[lang];
    utterance.lang = targetBcp;
    utterance.rate = 0.98;

    const voices = window.speechSynthesis.getVoices();
    const preferred =
      voices.find((v) => v.lang.toLowerCase() === targetBcp.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(lang));
    if (preferred) {
      utterance.voice = preferred;
    }

    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    utterance.onend = finish;
    utterance.onerror = finish;
    setTimeout(finish, Math.max(4000, text.length * 160));

    window.speechSynthesis.speak(utterance);
  });
}
