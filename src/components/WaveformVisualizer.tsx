import React, { useEffect, useRef } from 'react';

interface WaveformVisualizerProps {
  active: boolean;
  speaking: boolean;
  processing: boolean;
  levelRef: React.MutableRefObject<number>;
}

export const WaveformVisualizer: React.FC<WaveformVisualizerProps> = ({
  active,
  speaking,
  processing,
  levelRef,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let phase = 0;
    const barCount = 32;
    const smoothed = new Float32Array(barCount);

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const isDark = document.documentElement.classList.contains('dark');
      const liveLevel = active ? Math.min(1, levelRef.current * 4.2) : 0;

      phase += prefersReducedMotion ? 0 : active ? 0.14 : speaking ? 0.12 : processing ? 0.08 : 0.02;

      const gap = width / barCount;
      const barWidth = Math.max(3, Math.min(6, gap * 0.52));

      for (let i = 0; i < barCount; i++) {
        const norm = i / (barCount - 1);
        const centerWeight = Math.sin(norm * Math.PI);
        let targetHeight = 4;

        if (active) {
          const wave = Math.abs(Math.sin(phase + i * 0.45));
          targetHeight = 5 + (liveLevel * 28 + wave * 6) * centerWeight;
        } else if (speaking) {
          const wave = Math.abs(Math.sin(phase * 1.3 + i * 0.55));
          targetHeight = 6 + wave * 24 * centerWeight;
        } else if (processing) {
          const wave = (Math.sin(phase * 1.4 - i * 0.35) + 1) * 0.5;
          targetHeight = 5 + wave * 12 * centerWeight;
        } else {
          targetHeight = 4 + centerWeight * 2;
        }

        smoothed[i] = smoothed[i] * 0.72 + targetHeight * 0.28;
        const h = Math.min(height - 4, Math.max(4, smoothed[i]));
        const x = i * gap + (gap - barWidth) / 2;
        const y = (height - h) / 2;

        if (active) {
          ctx.fillStyle = liveLevel > 0.14 ? '#1D4ED8' : isDark ? '#60A5FA' : '#3B82F6';
        } else if (speaking) {
          ctx.fillStyle = '#0D9488';
        } else if (processing) {
          ctx.fillStyle = isDark ? '#94A3B8' : '#64748B';
        } else {
          ctx.fillStyle = isDark ? '#334155' : '#CBD5E1';
        }

        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, barWidth, h, barWidth / 2);
        } else {
          const r = Math.min(barWidth / 2, h / 2);
          ctx.moveTo(x + r, y);
          ctx.arcTo(x + barWidth, y, x + barWidth, y + h, r);
          ctx.arcTo(x + barWidth, y + h, x, y + h, r);
          ctx.arcTo(x, y + h, x, y, r);
          ctx.arcTo(x, y, x + barWidth, y, r);
          ctx.closePath();
        }
        ctx.fill();
      }

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [active, speaking, processing, levelRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="h-10 w-full"
    />
  );
};
