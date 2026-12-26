import React, { useEffect, useRef } from 'react';
import type { A11ySettings, BioSnapshot, VesselBlueprint } from './types';

interface Props {
  bio: BioSnapshot;
  blueprint: VesselBlueprint;
  profileSamples: number[];
  sculptProgress: number; // 0..1
  prismGlazeLevel: number; // 0..1
  blinkArmed: boolean;
  a11y: A11ySettings;
  mode: 'game' | 'sanctuary';
  canvasRefOut?: React.RefObject<HTMLCanvasElement | null>;
}

interface Ember {
  x: number;
  y: number;
  vy: number;
  size: number;
  alpha: number;
}

export const CrucibleCanvas: React.FC<Props> = ({
  bio,
  blueprint,
  profileSamples,
  sculptProgress,
  prismGlazeLevel,
  blinkArmed,
  a11y,
  mode,
  canvasRefOut,
}) => {
  const internalRef = useRef<HTMLCanvasElement | null>(null);
  const canvasRef = canvasRefOut ?? internalRef;
  const embersRef = useRef<Ember[]>(
    Array.from({ length: 34 }, (_, i) => ({
      x: ((i * 73) % 100) / 100,
      y: ((i * 41) % 100) / 100,
      vy: 0.0014 + (i % 5) * 0.00045,
      size: 1.4 + (i % 4) * 0.85,
      alpha: 0.22 + (i % 5) * 0.1,
    }))
  );

  const stateRef = useRef({ bio, blueprint, profileSamples, sculptProgress, prismGlazeLevel, blinkArmed, a11y, mode });
  stateRef.current = { bio, blueprint, profileSamples, sculptProgress, prismGlazeLevel, blinkArmed, a11y, mode };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;

    const render = (now: number) => {
      const { bio: b, blueprint: bp, profileSamples: prof, sculptProgress: prog, prismGlazeLevel: glaze, blinkArmed: armed, a11y: acc } =
        stateRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width));
      const h = Math.max(320, Math.round(rect.height));
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const cx = w * 0.5;
      const vesselBottom = h * 0.82;
      const vesselTop = h * 0.2;
      const vesselHeight = vesselBottom - vesselTop;
      const maxRadius = Math.min(w * 0.32, vesselHeight * 0.44);

      // 1. Furnace Backdrop
      const diag = b.diaphragmaticRatio;
      const bgGrad = ctx.createRadialGradient(cx, vesselBottom + 30, 12, cx, h * 0.52, Math.max(w, h) * 0.72);
      if (acc.highContrast) {
        bgGrad.addColorStop(0, '#111827');
        bgGrad.addColorStop(1, '#020617');
      } else {
        // Warm Venetian kiln glow shifting toward tranquil teal as diaphragmatic coherence deepens
        const coreHex = diag > 0.62 ? '#0e3a42' : diag > 0.45 ? '#2c241b' : '#3d1c12';
        bgGrad.addColorStop(0, coreHex);
        bgGrad.addColorStop(0.55, '#0b101b');
        bgGrad.addColorStop(1, '#05070d');
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // 2. Kiln Glow Hearth + Floating Embers (disabled if reducedMotion)
      const hearthGlow = ctx.createRadialGradient(cx, vesselBottom + 18, 6, cx, vesselBottom + 18, maxRadius * 1.45);
      hearthGlow.addColorStop(0, diag > 0.6 ? 'rgba(34, 211, 238, 0.34)' : 'rgba(251, 146, 60, 0.36)');
      hearthGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = hearthGlow;
      ctx.fillRect(0, vesselBottom - 80, w, 160);

      if (!acc.reducedMotion) {
        for (const em of embersRef.current) {
          em.y -= em.vy * (1 + Math.abs(b.breathVelocity) * 1.2);
          if (em.y < -0.05) em.y = 1.04;
          const ex = em.x * w + Math.sin(now * 0.0012 + em.x * 10) * 8;
          const ey = em.y * h;
          ctx.beginPath();
          ctx.arc(ex, ey, em.size, 0, Math.PI * 2);
          ctx.fillStyle = diag > 0.6 ? `rgba(94, 234, 212, ${em.alpha})` : `rgba(253, 186, 116, ${em.alpha})`;
          ctx.fill();
        }
      }

      // 3. Blowpipe Stem from top kiln rig
      const pipeGrad = ctx.createLinearGradient(cx - 8, 0, cx + 8, 0);
      pipeGrad.addColorStop(0, '#334155');
      pipeGrad.addColorStop(0.5, '#cbd5e1');
      pipeGrad.addColorStop(1, '#1e293b');
      ctx.fillStyle = pipeGrad;
      ctx.fillRect(cx - 5, 0, 10, vesselTop + 6);

      // Breath airflow particles streaming down the blowpipe on exhale
      if (!acc.reducedMotion && b.breathPhase !== 'neutral') {
        const dir = b.breathPhase === 'exhale' ? 1 : -1;
        for (let k = 0; k < 5; k++) {
          const phase = ((now * 0.002 * dir + k * 0.2) % 1 + 1) % 1;
          const py = 12 + phase * (vesselTop - 10);
          ctx.beginPath();
          ctx.arc(cx, py, 3, 0, Math.PI * 2);
          ctx.fillStyle = b.breathPhase === 'exhale' ? '#38bdf8' : '#fbbf24';
          ctx.fill();
        }
      }

      // 4. Target Golden Filigree Silhouette Guide
      const N = prof.length;
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = acc.highContrast ? 2.5 : 1.75;
      ctx.strokeStyle = acc.highContrast ? '#fde047' : 'rgba(251, 191, 36, 0.58)';
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        const y = vesselBottom - u * vesselHeight;
        const r = bp.profile(u) * maxRadius;
        if (i === 0) ctx.moveTo(cx - r, y);
        else ctx.lineTo(cx - r, y);
      }
      for (let i = N - 1; i >= 0; i--) {
        const u = i / (N - 1);
        const y = vesselBottom - u * vesselHeight;
        const r = bp.profile(u) * maxRadius;
        ctx.lineTo(cx + r, y);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();

      // 5. Sculpted Molten Glass Vessel (3D Rotational Shaded Lathe)
      // Interpolate glass hue from molten amber (28deg) -> tempered emerald-cyan (178deg) using diaphragmaticRatio
      const hue = Math.round(28 + diag * 152);
      const pulseRipple = Math.sin(now * 0.006 + b.arterialTrace * 6) * (acc.reducedMotion ? 0 : 3.2);
      const talkFlute = b.talking && !acc.reducedMotion ? Math.sin(now * 0.025) * 4.5 : 0;

      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        const y = vesselBottom - u * vesselHeight;
        const voiceWave = talkFlute * Math.sin(u * Math.PI * 6);
        const r = Math.max(14, prof[i] * maxRadius + pulseRipple * Math.sin(u * Math.PI) + voiceWave);
        if (i === 0) ctx.moveTo(cx - r, y);
        else ctx.lineTo(cx - r, y);
      }
      for (let i = N - 1; i >= 0; i--) {
        const u = i / (N - 1);
        const y = vesselBottom - u * vesselHeight;
        const voiceWave = talkFlute * Math.sin(u * Math.PI * 6);
        const r = Math.max(14, prof[i] * maxRadius + pulseRipple * Math.sin(u * Math.PI) + voiceWave);
        ctx.lineTo(cx + r, y);
      }
      ctx.closePath();

      const bodyGrad = ctx.createLinearGradient(cx - maxRadius, vesselTop, cx + maxRadius, vesselBottom);
      if (acc.highContrast) {
        bodyGrad.addColorStop(0, `hsla(${hue}, 95%, 55%, 0.72)`);
        bodyGrad.addColorStop(0.5, `hsla(${hue}, 100%, 72%, 0.35)`);
        bodyGrad.addColorStop(1, `hsla(${hue}, 95%, 45%, 0.78)`);
      } else {
        bodyGrad.addColorStop(0, `hsla(${hue}, 92%, 62%, 0.62)`);
        bodyGrad.addColorStop(0.28, `hsla(${(hue + 24) % 360}, 95%, 78%, 0.28)`);
        bodyGrad.addColorStop(0.52, `hsla(${hue}, 80%, 52%, 0.16)`);
        bodyGrad.addColorStop(0.82, `hsla(${(hue + 38) % 360}, 92%, 68%, 0.45)`);
        bodyGrad.addColorStop(1, `hsla(${hue}, 90%, 48%, 0.72)`);
      }
      ctx.fillStyle = bodyGrad;
      ctx.shadowColor = `hsla(${hue}, 95%, 60%, 0.55)`;
      ctx.shadowBlur = acc.reducedMotion ? 8 : 28;
      ctx.fill();

      // Iridescent Prism Glaze from HAPPY expression
      if (glaze > 0.08) {
        const prismGrad = ctx.createLinearGradient(cx - maxRadius, vesselTop, cx + maxRadius, vesselBottom);
        prismGrad.addColorStop(0, `rgba(244, 114, 182, ${glaze * 0.45})`);
        prismGrad.addColorStop(0.5, `rgba(192, 132, 252, ${glaze * 0.35})`);
        prismGrad.addColorStop(1, `rgba(56, 189, 248, ${glaze * 0.48})`);
        ctx.fillStyle = prismGrad;
        ctx.fill();
      }

      ctx.lineWidth = acc.highContrast ? 3 : 2.2;
      ctx.strokeStyle = `hsla(${hue}, 98%, 78%, 0.92)`;
      ctx.stroke();

      // 6. Cardiac Pulse Horizontal Lathe Rings (arterialPressureTrace)
      ctx.shadowBlur = 0;
      const ringCount = 6;
      for (let k = 1; k < ringCount; k++) {
        const u = k / ringCount;
        const idx = Math.round(u * (N - 1));
        const y = vesselBottom - u * vesselHeight;
        const r = Math.max(12, prof[idx] * maxRadius);
        const pulseAlpha = 0.16 + Math.abs(b.arterialTrace) * 0.35;
        ctx.beginPath();
        ctx.ellipse(cx, y, r * 0.96, Math.max(4, r * 0.14), 0, 0, Math.PI * 2);
        ctx.strokeStyle = `hsla(${(hue + 20) % 360}, 95%, 82%, ${Math.min(0.65, pulseAlpha)})`;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      // Specular glass highlight strip on left wall
      ctx.beginPath();
      for (let i = 3; i < N - 3; i++) {
        const u = i / (N - 1);
        const y = vesselBottom - u * vesselHeight;
        const r = prof[i] * maxRadius * 0.72;
        if (i === 3) ctx.moveTo(cx - r, y);
        else ctx.lineTo(cx - r, y);
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.48)';
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();

      // 7. Vessel Pedestal Base & Sculpt Progress Arc
      ctx.beginPath();
      ctx.ellipse(cx, vesselBottom + 4, maxRadius * 0.56, 11, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Progress ring around top-right corner of crucible
      const rx = w - 58;
      const ry = 56;
      ctx.beginPath();
      ctx.arc(rx, ry, 28, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.lineWidth = 5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(rx, ry, 28, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, prog));
      ctx.strokeStyle = `hsl(${hue}, 92%, 65%)`;
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(prog * 100)}%`, rx, ry + 4);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 9px system-ui, sans-serif';
      ctx.fillText('TEMPER', rx, ry + 42);

      // 8. Hands-Free Double-Blink Switch Ring (top-left of crucible)
      if (acc.blinkSwitchEnabled) {
        const bx = 62;
        const by = 56;
        ctx.beginPath();
        ctx.arc(bx, by, 24, 0, Math.PI * 2);
        ctx.fillStyle = armed ? 'rgba(56, 189, 248, 0.28)' : 'rgba(15, 23, 42, 0.72)';
        ctx.fill();
        ctx.strokeStyle = b.blinking ? '#fde047' : armed ? '#38bdf8' : 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = armed || b.blinking ? 3 : 1.5;
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(armed ? 'BLINK x2' : 'BLINK', bx, by + 3);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '600 9px system-ui, sans-serif';
        ctx.fillText('ANNEAL', bx, by + 38);
      }

      // 9. Breath Phase & Diaphragmatic Temper Badge along bottom
      ctx.textAlign = 'center';
      ctx.font = '700 13px system-ui, sans-serif';
      ctx.fillStyle = b.breathPhase === 'exhale' ? '#38bdf8' : b.breathPhase === 'inhale' ? '#fbbf24' : '#cbd5e1';
      const phaseLabel =
        b.breathPhase === 'exhale'
          ? 'EXHALE — SHAPING GLASS'
          : b.breathPhase === 'inhale'
          ? 'INHALE — GATHERING PLASMA'
          : 'STEADY — ANNEALING CRYSTAL';
      ctx.fillText(phaseLabel, cx, h - 22);

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [canvasRef]);

  return (
    <canvas
      ref={canvasRef}
      className="crucible-canvas"
      aria-label={`Interactive glassblowing crucible for ${blueprint.name}, temper progress ${Math.round(sculptProgress * 100)} percent`}
    />
  );
};
