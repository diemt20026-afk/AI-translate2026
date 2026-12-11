import { useCallback, useEffect, useRef, useState } from 'react';
import { encodeFloat32ToWavBase64, unlockAudioPlayback } from '../utils/audio';
import type { LangCode } from '../types';

export type InterpreterState = 'idle' | 'listening' | 'speech' | 'translating' | 'speaking';

interface UseAutoInterpreterOptions {
  isOffline: boolean;
  langA: LangCode;
  autoContinue: boolean;
  onAudioCaptured: (wavBase64: string) => Promise<void>;
  onOfflineTranscript: (transcript: string) => Promise<void>;
  onError: (msg: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onspeechend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function useAutoInterpreter(options: UseAutoInterpreterOptions) {
  const [state, setState] = useState<InterpreterState>('idle');
  const [isAutoMode, setIsAutoMode] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [forcedSpeaker, setForcedSpeaker] = useState<LangCode | undefined>(undefined);
  const [isPausedWaitingFlush, setIsPausedWaitingFlush] = useState(false);

  const levelRef = useRef(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const stateRef = useRef<InterpreterState>('idle');
  const isAutoModeRef = useRef(false);
  const forcedSpeakerRef = useRef<LangCode | undefined>(undefined);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const preRollChunksRef = useRef<Float32Array[]>([]);
  const utteranceChunksRef = useRef<Float32Array[]>([]);
  const speechDetectedRef = useRef(false);
  const speechStartTimeRef = useRef(0);
  const lastVoiceTimeRef = useRef(0);
  const noiseFloorRef = useRef(0.004);
  const speechPeakRmsRef = useRef(0.02);
  const consecutiveTriggerFramesRef = useRef(0);
  const isSendingRef = useRef(false);

  const updateState = (next: InterpreterState) => {
    stateRef.current = next;
    setState(next);
    if (next !== 'speech') {
      setIsPausedWaitingFlush(false);
    }
  };

  const cleanupAudioGraph = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
    }

    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {
        // Ignore
      }
      processorRef.current = null;
    }

    if (sourceRef.current) {
      try {
        sourceRef.current.disconnect();
      } catch {
        // Ignore
      }
      sourceRef.current = null;
    }

    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    levelRef.current = 0;
    speechDetectedRef.current = false;
    consecutiveTriggerFramesRef.current = 0;
    preRollChunksRef.current = [];
    utteranceChunksRef.current = [];
    setIsPausedWaitingFlush(false);
  }, []);

  const stop = useCallback(() => {
    isAutoModeRef.current = false;
    setIsAutoMode(false);
    forcedSpeakerRef.current = undefined;
    setForcedSpeaker(undefined);
    setInterimText('');
    cleanupAudioGraph();
    updateState('idle');
  }, [cleanupAudioGraph]);

  const flushUtterance = useCallback(
    async (stopAfter = false) => {
      if (isSendingRef.current) return;
      const chunks = utteranceChunksRef.current;
      utteranceChunksRef.current = [];
      speechDetectedRef.current = false;
      consecutiveTriggerFramesRef.current = 0;
      setIsPausedWaitingFlush(false);

      if (chunks.length === 0) {
        if (stopAfter || !isAutoModeRef.current) {
          stop();
        } else {
          updateState('listening');
        }
        return;
      }

      const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
      const sampleRate = audioCtxRef.current?.sampleRate || 48000;
      if (totalLength < sampleRate * 0.25) {
        if (stopAfter || !isAutoModeRef.current) {
          stop();
        } else {
          updateState('listening');
        }
        return;
      }

      const merged = new Float32Array(totalLength);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }

      isSendingRef.current = true;
      updateState('translating');

      try {
        const wavBase64 = encodeFloat32ToWavBase64(merged, sampleRate);
        await optionsRef.current.onAudioCaptured(wavBase64);
      } finally {
        isSendingRef.current = false;
        preRollChunksRef.current = [];
        utteranceChunksRef.current = [];
        speechDetectedRef.current = false;
        if (!stopAfter && isAutoModeRef.current && optionsRef.current.autoContinue) {
          updateState('listening');
        } else {
          stop();
        }
      }
    },
    [stop],
  );

  const stopOrFlush = useCallback(async () => {
    if (speechDetectedRef.current && utteranceChunksRef.current.length > 0 && !isSendingRef.current) {
      isAutoModeRef.current = false;
      setIsAutoMode(false);
      await flushUtterance(true);
    } else {
      stop();
    }
  }, [flushUtterance, stop]);

  const start = useCallback(
    async (explicitSpeakerLang?: LangCode) => {
      unlockAudioPlayback();
      cleanupAudioGraph();
      setInterimText('');
      noiseFloorRef.current = 0.004;
      speechPeakRmsRef.current = 0.02;

      forcedSpeakerRef.current = explicitSpeakerLang;
      setForcedSpeaker(explicitSpeakerLang);
      isAutoModeRef.current = true;
      setIsAutoMode(true);

      // In offline mode, attempt browser Web Speech API if supported
      if (optionsRef.current.isOffline) {
        const SpeechRecognitionCtor =
          (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ||
          (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;

        if (SpeechRecognitionCtor) {
          const rec = new SpeechRecognitionCtor();
          const targetRecLang = explicitSpeakerLang || optionsRef.current.langA;
          rec.lang = targetRecLang === 'th' ? 'th-TH' : targetRecLang === 'ja' ? 'ja-JP' : 'en-US';
          rec.continuous = false;
          rec.interimResults = true;

          let finalTranscript = '';
          rec.onresult = (event) => {
            let interim = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
              const txt = event.results[i][0].transcript;
              if (event.results[i].isFinal) {
                finalTranscript += txt;
              } else {
                interim += txt;
              }
            }
            setInterimText(finalTranscript || interim);
            if (interim || finalTranscript) {
              levelRef.current = 0.25;
              updateState('speech');
            }
          };

          rec.onerror = (ev) => {
            if (ev.error === 'not-allowed') {
              optionsRef.current.onError('กรุณาอนุญาตการใช้ไมโครโฟนในเบราว์เซอร์');
              stop();
            } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
              optionsRef.current.onError('โหมดออฟไลน์บนเบราว์เซอร์นี้ไม่รองรับการฟังเสียง — กรุณาพิมพ์ข้อความหรือสลับเป็นออนไลน์');
              stop();
            }
          };

          rec.onend = async () => {
            levelRef.current = 0;
            const spoken = finalTranscript.trim();
            setInterimText('');
            if (spoken) {
              updateState('translating');
              await optionsRef.current.onOfflineTranscript(spoken);
            }
            if (isAutoModeRef.current && optionsRef.current.autoContinue) {
              void start(forcedSpeakerRef.current);
            } else {
              stop();
            }
          };

          recognitionRef.current = rec;
          updateState('listening');
          try {
            rec.start();
          } catch {
            optionsRef.current.onError('ไม่สามารถเริ่มรับเสียงแบบออฟไลน์ได้ กรุณาพิมพ์ข้อความ');
            stop();
          }
          return;
        } else {
          optionsRef.current.onError('โหมดออฟไลน์บนเบราว์เซอร์นี้ไม่รองรับไมโครโฟน — สามารถพิมพ์ข้อความเพื่อค้นหาจากประวัติที่บันทึกไว้ได้');
          stop();
          return;
        }
      }

      // Online mode: Universal Web Audio VAD + 16kHz WAV capture
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          optionsRef.current.onError('เบราว์เซอร์นี้ไม่รองรับการเข้าถึงไมโครโฟน กรุณาพิมพ์ข้อความแทน');
          stop();
          return;
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        streamRef.current = stream;

        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const audioCtx = new AudioCtx();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }
        audioCtxRef.current = audioCtx;

        const source = audioCtx.createMediaStreamSource(stream);
        sourceRef.current = source;

        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        const muteGain = audioCtx.createGain();
        muteGain.gain.value = 0;

        source.connect(processor);
        processor.connect(muteGain);
        muteGain.connect(audioCtx.destination);

        updateState('listening');

        const SILENCE_MS = 750;
        const MAX_UTTERANCE_MS = 15000;

        processor.onaudioprocess = (event) => {
          if (
            !isAutoModeRef.current ||
            stateRef.current === 'translating' ||
            stateRef.current === 'speaking' ||
            isSendingRef.current
          ) {
            levelRef.current = 0;
            return;
          }

          const input = event.inputBuffer.getChannelData(0);
          const copy = new Float32Array(input.length);
          copy.set(input);

          let sumSq = 0;
          for (let i = 0; i < copy.length; i++) {
            sumSq += copy[i] * copy[i];
          }
          const rms = Math.sqrt(sumSq / copy.length);
          levelRef.current = rms;

          const now = Date.now();
          const startThreshold = Math.max(0.007, Math.min(0.025, noiseFloorRef.current * 2.2 + 0.004));

          if (!speechDetectedRef.current) {
            // Bias noise floor down quickly on quiet frames, slowly up on noisy frames
            if (rms < noiseFloorRef.current) {
              noiseFloorRef.current = noiseFloorRef.current * 0.85 + rms * 0.15;
            } else if (rms < startThreshold) {
              noiseFloorRef.current = noiseFloorRef.current * 0.96 + rms * 0.04;
            }

            preRollChunksRef.current.push(copy);
            if (preRollChunksRef.current.length > 6) {
              preRollChunksRef.current.shift();
            }

            if (rms > startThreshold) {
              consecutiveTriggerFramesRef.current += 1;
              if (consecutiveTriggerFramesRef.current >= 2 || rms > startThreshold * 1.5) {
                speechDetectedRef.current = true;
                speechStartTimeRef.current = now;
                lastVoiceTimeRef.current = now;
                speechPeakRmsRef.current = Math.max(rms, startThreshold * 1.6);
                utteranceChunksRef.current = [...preRollChunksRef.current];
                preRollChunksRef.current = [];
                consecutiveTriggerFramesRef.current = 0;
                setIsPausedWaitingFlush(false);
                updateState('speech');
              }
            } else {
              consecutiveTriggerFramesRef.current = 0;
            }
          } else {
            utteranceChunksRef.current.push(copy);

            // Track peak voice RMS (slowly decaying) so Chrome AGC hum during silence never keeps resetting silence timer
            speechPeakRmsRef.current = Math.max(speechPeakRmsRef.current * 0.985, rms);
            const sustainThreshold = Math.max(startThreshold * 0.95, speechPeakRmsRef.current * 0.30);

            if (rms > sustainThreshold) {
              lastVoiceTimeRef.current = now;
              setIsPausedWaitingFlush(false);
            } else if (now - lastVoiceTimeRef.current > 220) {
              setIsPausedWaitingFlush(true);
            }

            const elapsedSinceVoice = now - lastVoiceTimeRef.current;
            const totalDuration = now - speechStartTimeRef.current;

            if (elapsedSinceVoice > SILENCE_MS || totalDuration > MAX_UTTERANCE_MS) {
              void flushUtterance(false);
            }
          }
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('notallowed')) {
          optionsRef.current.onError('ไม่ได้รับอนุญาตให้ใช้ไมโครโฟน กรุณาเปิดสิทธิ์ไมโครโฟนหรือพิมพ์ข้อความเพื่อแปล');
        } else {
          optionsRef.current.onError('ไม่พบอุปกรณ์ไมโครโฟน หรือไม่สามารถเปิดเสียงได้ (สามารถพิมพ์ข้อความเพื่อแปลได้ทันที)');
        }
        stop();
      }
    },
    [cleanupAudioGraph, flushUtterance, stop],
  );

  const setSpeakingState = useCallback((isSpeaking: boolean) => {
    if (isSpeaking) {
      updateState('speaking');
    } else if (isAutoModeRef.current && optionsRef.current.autoContinue) {
      preRollChunksRef.current = [];
      utteranceChunksRef.current = [];
      speechDetectedRef.current = false;
      consecutiveTriggerFramesRef.current = 0;
      updateState('listening');
    } else if (!isAutoModeRef.current) {
      updateState('idle');
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupAudioGraph();
    };
  }, [cleanupAudioGraph]);

  return {
    state,
    isAutoMode,
    interimText,
    forcedSpeaker,
    isPausedWaitingFlush,
    levelRef,
    start,
    stop,
    stopOrFlush,
    flushNow: () => flushUtterance(false),
    setSpeakingState,
  };
}
