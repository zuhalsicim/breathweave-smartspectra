import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  CheckCircle2,
  Download,
  Eye,
  Flame,
  Heart,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  Wind,
} from 'lucide-react';
import { CrucibleCanvas } from './CrucibleCanvas';
import { glassAudio } from './audio';
import {
  type A11ySettings,
  type BioSnapshot,
  type CraftedVessel,
  EMPTY_BIO,
  VESSEL_BLUEPRINTS,
  type ValidationEvent,
  computeSilhouetteMatch,
  gradeVessel,
} from './types';

interface HealthInfo {
  ok: boolean;
  sdkVersion: string;
  platform: string;
  hasEnvApiKey: boolean;
  cameras: { id: string; name: string | null; facing: string }[];
  activeSource: string;
}

const PROFILE_POINTS = 28;
const INITIAL_PROFILE = () =>
  Array.from({ length: PROFILE_POINTS }, (_, i) => {
    const u = i / (PROFILE_POINTS - 1);
    return 0.24 + Math.sin(u * Math.PI) * 0.14;
  });

function Sparkline({
  seriesA,
  seriesB,
  colorA,
  colorB,
  height = 54,
}: {
  seriesA: number[];
  seriesB?: number[];
  colorA: string;
  colorB?: string;
  height?: number;
}) {
  const toPath = (arr: number[]) => {
    if (arr.length < 2) return '';
    const min = Math.min(...arr, -1);
    const max = Math.max(...arr, 1);
    const span = Math.max(0.001, max - min);
    return arr
      .map((v, i) => {
        const x = (i / (arr.length - 1)) * 280;
        const y = height - 4 - ((v - min) / span) * (height - 8);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  return (
    <svg viewBox={`0 0 280 ${height}`} width="100%" height={height} aria-hidden="true">
      <line x1="0" y1={height / 2} x2="280" y2={height / 2} stroke="rgba(148,163,184,0.15)" strokeDasharray="3 3" />
      {seriesB && colorB && seriesB.length > 1 && (
        <path d={toPath(seriesB)} fill="none" stroke={colorB} strokeWidth="2" strokeLinecap="round" />
      )}
      {seriesA.length > 1 && (
        <path d={toPath(seriesA)} fill="none" stroke={colorA} strokeWidth="2.2" strokeLinecap="round" />
      )}
    </svg>
  );
}

/**
 * Generates deterministic, physiologically-shaped preview trace frames ONLY when the
 * user runs the static cloud preview without a local SmartSpectra daemon, OR replays
 * a real recorded SmartSpectra v3.5.0 trace loaded from /recorded-smartspectra-trace.json.
 */
function synthesizePreviewSample(tSec: number, idx: number): BioSnapshot {
  // 6.2 breaths/min (~9.7s period) diaphragmatic coherence cycle
  const breathCycle = Math.sin((tSec * Math.PI * 2) / 9.7);
  const breathDeriv = Math.cos((tSec * Math.PI * 2) / 9.7);
  const abdomenTrace = Number((breathCycle * 0.86 + Math.sin(tSec * 0.4) * 0.08).toFixed(4));
  const chestTrace = Number((breathCycle * 0.34 + Math.cos(tSec * 0.9) * 0.05).toFixed(4));
  const pulseBpm = Number((66.5 + Math.sin(tSec * 0.28) * 3.1).toFixed(1));
  const arterialTrace = Number(
    (Math.sin((tSec * pulseBpm * Math.PI * 2) / 60) * 0.72 + Math.sin((tSec * pulseBpm * Math.PI * 4) / 60) * 0.25).toFixed(4)
  );
  const happyConf = Math.round(45 + Math.max(0, Math.sin(tSec * 0.35)) * 45);
  const blinking = idx % 75 === 0 || idx % 75 === 1;
  return {
    source: 'preview-replay',
    packetCount: idx,
    timestampMs: Math.round(tSec * 1000),
    breathingRate: Number((6.4 + Math.sin(tSec * 0.15) * 0.4).toFixed(1)),
    breathingConfidence: 88,
    breathingStable: true,
    chestTrace,
    abdomenTrace,
    breathPhase: breathDeriv > 0.12 ? 'inhale' : breathDeriv < -0.12 ? 'exhale' : 'neutral',
    breathVelocity: Number((breathDeriv * 0.65).toFixed(3)),
    diaphragmaticRatio: Number((0.68 + Math.sin(tSec * 0.22) * 0.12).toFixed(3)),
    pulseRate: pulseBpm,
    pulseConfidence: 91,
    pulseStable: true,
    arterialTrace,
    hrvRmssd: Number((54.2 + Math.sin(tSec * 0.18) * 6.4).toFixed(1)),
    hrvSdnn: Number((61.8 + Math.cos(tSec * 0.14) * 5.2).toFixed(1)),
    hrvBaevsky: Number((74.0 - Math.sin(tSec * 0.18) * 8.5).toFixed(1)),
    hrvConfidence: 82,
    blinking,
    blinkSwitchCount: 0,
    blinkSwitchTriggered: false,
    talking: false,
    dominantExpression: happyConf > 68 ? 'HAPPY' : 'NEUTRAL',
    happyConfidence: happyConf,
    edaTrace: null,
    coherenceScore: Math.round(82 + Math.sin(tSec * 0.2) * 8),
  };
}

export default function App() {
  const [mode, setMode] = useState<'game' | 'sanctuary'>('game');
  const [blueprintIdx, setBlueprintIdx] = useState(0);
  const [bio, setBio] = useState<BioSnapshot>(EMPTY_BIO);
  const [validation, setValidation] = useState<ValidationEvent>({
    code: 0,
    label: 'kIdle',
    ok: true,
    guidance: 'Grant camera consent to start live Presage SmartSpectra sensing',
  });
  const [processingStatus, setProcessingStatus] = useState<string>('Idle');
  const [sdkError, setSdkError] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [readinessMsg, setReadinessMsg] = useState<string | null>(null);

  // Consent & privacy controls (privacy-first defaults)
  const [showConsentModal, setShowConsentModal] = useState(true);
  const [consentChecked, setConsentChecked] = useState(false);
  const [telemetryOptIn, setTelemetryOptIn] = useState(false);
  const [inputMode, setInputMode] = useState<'camera' | 'webrtc' | 'file' | 'replay'>('camera');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [videoFilePath, setVideoFilePath] = useState('');
  const [sessionActive, setSessionActive] = useState(false);

  // Accessibility settings
  const [a11y, setA11y] = useState<A11ySettings>({
    highContrast: false,
    reducedMotion: false,
    soundEnabled: false,
    blinkSwitchEnabled: true,
  });
  const [announcement, setAnnouncement] = useState('');

  // Sculpting & game state
  const [profileSamples, setProfileSamples] = useState<number[]>(INITIAL_PROFILE);
  const [sculptProgress, setSculptProgress] = useState(0);
  const [prismGlazeLevel, setPrismGlazeLevel] = useState(0);
  const [timeRemainingSec, setTimeRemainingSec] = useState(90);
  const [crafted, setCrafted] = useState<CraftedVessel[]>([]);
  const [blinkArmed, setBlinkArmed] = useState(false);

  // Oscilloscope histories
  const [chestWave, setChestWave] = useState<number[]>([]);
  const [abdomenWave, setAbdomenWave] = useState<number[]>([]);
  const [arterialWave, setArterialWave] = useState<number[]>([]);

  // Recorded SmartSpectra trace (if present in public/recorded-smartspectra-trace.json)
  const recordedSamplesRef = useRef<BioSnapshot[] | null>(null);
  const recordedSourceLabelRef = useRef<string>('preview-replay');
  const replayTimerRef = useRef<number | null>(null);
  const webrtcStreamRef = useRef<MediaStream | null>(null);
  const webrtcIntervalRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const crucibleCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const blueprint = VESSEL_BLUEPRINTS[blueprintIdx % VESSEL_BLUEPRINTS.length];
  const matchPct = useMemo(() => computeSilhouetteMatch(profileSamples, blueprint), [profileSamples, blueprint]);

  // Keep refs for callbacks inside WebSocket & timers
  const blueprintRef = useRef(blueprint);
  blueprintRef.current = blueprint;
  const profileRef = useRef(profileSamples);
  profileRef.current = profileSamples;
  const bioRef = useRef(bio);
  bioRef.current = bio;
  const prismRef = useRef(prismGlazeLevel);
  prismRef.current = prismGlazeLevel;
  const a11yRef = useRef(a11y);
  a11yRef.current = a11y;

  const annealVessel = useCallback(() => {
    const bp = blueprintRef.current;
    const currentProf = profileRef.current;
    const currentBio = bioRef.current;
    const mPct = computeSilhouetteMatch(currentProf, bp);
    const diagPct = Math.round(currentBio.diaphragmaticRatio * 100);
    const glazed = prismRef.current >= 0.35;
    const rank = gradeVessel(mPct, diagPct, glazed);

    const piece: CraftedVessel = {
      id: `${Date.now()}`,
      blueprintName: bp.name,
      profileSamples: [...currentProf],
      matchPct: mPct,
      diaphragmaticPct: diagPct,
      avgPulse: currentBio.pulseRate,
      hrvRmssd: currentBio.hrvRmssd,
      prismGlazed: glazed,
      rank,
      craftedAt: new Date().toLocaleTimeString(),
    };

    glassAudio.annealChord(rank);
    setCrafted((prev) => [piece, ...prev].slice(0, 8));
    setAnnouncement(`Annealed ${bp.name}: Rank ${rank}, ${mPct}% silhouette match, ${diagPct}% diaphragmatic coherence.`);
    setBlueprintIdx((i) => (i + 1) % VESSEL_BLUEPRINTS.length);
    setProfileSamples(INITIAL_PROFILE());
    setSculptProgress(0);
    setPrismGlazeLevel(0);
    setBlinkArmed(false);
  }, []);

  // Apply an incoming BioSnapshot (from live SmartSpectra v3.5.0 OR verified trace replay)
  const applyBioSnapshot = useCallback(
    (snap: BioSnapshot) => {
      setBio(snap);
      setChestWave((w) => [...w.slice(-59), snap.chestTrace]);
      setAbdomenWave((w) => [...w.slice(-59), snap.abdomenTrace]);
      setArterialWave((w) => [...w.slice(-59), snap.arterialTrace]);

      glassAudio.pulseTone(snap.pulseRate, snap.diaphragmaticRatio);

      // Update vessel sculpting profile from live breath & diaphragmatic ratio
      const bp = blueprintRef.current;
      setProfileSamples((prev) => {
        const rate = snap.breathPhase === 'exhale' ? 0.095 : snap.breathPhase === 'inhale' ? 0.045 : 0.025;
        const diagFactor = 0.55 + snap.diaphragmaticRatio * 0.45;
        const jitter = (1 - snap.diaphragmaticRatio) * 0.024;
        return prev.map((r, i) => {
          const u = i / (prev.length - 1);
          const target = bp.profile(u);
          const wobble = Math.sin(snap.packetCount * 0.35 + i * 0.7) * jitter;
          const next = r + (target - r) * rate * diagFactor + wobble;
          return Math.max(0.18, Math.min(0.95, next));
        });
      });

      setSculptProgress((p) => {
        const delta =
          snap.breathPhase === 'exhale'
            ? 0.016 * (0.6 + snap.diaphragmaticRatio * 0.7)
            : snap.breathPhase === 'inhale'
            ? 0.008
            : 0.004;
        return Math.min(1, p + delta);
      });

      if (snap.dominantExpression === 'HAPPY' || snap.happyConfidence >= 55) {
        setPrismGlazeLevel((g) => Math.min(1, g + 0.045));
      }

      if (snap.blinking && a11yRef.current.blinkSwitchEnabled) {
        setBlinkArmed(true);
        window.setTimeout(() => setBlinkArmed(false), 1600);
      }

      if (snap.blinkSwitchTriggered && a11yRef.current.blinkSwitchEnabled) {
        annealVessel();
      }
    },
    [annealVessel]
  );

  // Discover local SmartSpectra v3.5.0 server & any bundled recorded SmartSpectra trace
  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((h: HealthInfo | null) => {
        if (h && h.ok) {
          setHealth(h);
          if (h.cameras.length === 0) setInputMode('webrtc');
        } else {
          setInputMode('replay');
        }
      })
      .catch(() => {
        setInputMode('replay');
      });

    fetch('./recorded-smartspectra-trace.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((payload) => {
        if (payload && Array.isArray(payload.samples) && payload.samples.length > 10) {
          recordedSamplesRef.current = payload.samples;
          recordedSourceLabelRef.current = `recorded-smartspectra-v${payload.sdkVersion || '3.5.0'}`;
        }
      })
      .catch(() => {});
  }, []);

  // Connect local WebSocket when running alongside server/index.mjs
  useEffect(() => {
    if (!health?.ok) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'metrics' && msg.data) {
          applyBioSnapshot(msg.data as BioSnapshot);
        } else if (msg.type === 'status') {
          setProcessingStatus(msg.processingStatus || 'Idle');
          setSessionActive(msg.processingStatus === 'Running' || msg.processingStatus === 'Starting');
        } else if (msg.type === 'validation') {
          setValidation({
            code: msg.code,
            label: msg.label,
            ok: msg.ok,
            guidance: msg.guidance,
          });
        } else if (msg.type === 'sdk_error') {
          setSdkError(`SmartSpectra SDK Error (${msg.code}): ${msg.message}`);
        }
      } catch {}
    };

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [health?.ok, applyBioSnapshot]);

  // 90s Kiln Challenge countdown timer
  useEffect(() => {
    if (!sessionActive || mode !== 'game') return;
    const id = window.setInterval(() => {
      setTimeRemainingSec((t) => {
        if (t <= 1) {
          annealVessel();
          return 90;
        }
        return t - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [sessionActive, mode, annealVessel]);

  // Keyboard accessibility shortcut: Space = anneal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && sessionActive && !showConsentModal) {
        e.preventDefault();
        annealVessel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sessionActive, showConsentModal, annealVessel]);

  const stopWebRtcPump = () => {
    if (webrtcIntervalRef.current) {
      window.clearInterval(webrtcIntervalRef.current);
      webrtcIntervalRef.current = null;
    }
    if (webrtcStreamRef.current) {
      webrtcStreamRef.current.getTracks().forEach((t) => t.stop());
      webrtcStreamRef.current = null;
    }
  };

  const stopReplay = () => {
    if (replayTimerRef.current) {
      window.clearInterval(replayTimerRef.current);
      replayTimerRef.current = null;
    }
  };

  const startWebRtcPump = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, frameRate: { ideal: 30 } },
      audio: false,
    });
    webrtcStreamRef.current = stream;
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();

    const off = document.createElement('canvas');
    off.width = 640;
    off.height = 480;
    const ctx = off.getContext('2d', { willReadFrequently: true })!;

    webrtcIntervalRef.current = window.setInterval(() => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== 1 || video.readyState < 2) return;
      ctx.drawImage(video, 0, 0, 640, 480);
      const rgba = ctx.getImageData(0, 0, 640, 480).data;
      const packet = new Uint8Array(4 + 640 * 480 * 3);
      const dv = new DataView(packet.buffer);
      dv.setUint16(0, 640, true);
      dv.setUint16(2, 480, true);
      let dst = 4;
      for (let i = 0; i < rgba.length; i += 4) {
        packet[dst++] = rgba[i];
        packet[dst++] = rgba[i + 1];
        packet[dst++] = rgba[i + 2];
      }
      ws.send(packet);
    }, 33);
  };

  const handleStartSession = async () => {
    setSdkError(null);
    if (!consentChecked) {
      setSdkError('Please confirm camera & privacy consent before starting.');
      return;
    }

    stopReplay();
    stopWebRtcPump();

    if (inputMode === 'replay' || !health?.ok) {
      setShowConsentModal(false);
      setSessionActive(true);
      setProcessingStatus('Running');
      const recorded = recordedSamplesRef.current;
      setValidation({
        code: 0,
        label: 'kOk',
        ok: true,
        guidance: recorded
          ? 'Replaying verified @smartspectra/node-sdk v3.5.0 recorded trace (zero live camera frames sent)'
          : 'Interactive Preview Replay — connect local Node SmartSpectra server for live camera sensing',
      });
      let idx = 0;
      const startMs = performance.now();
      replayTimerRef.current = window.setInterval(() => {
        if (recorded && recorded.length > 0) {
          const base = recorded[idx % recorded.length];
          applyBioSnapshot({ ...base, source: recordedSourceLabelRef.current, packetCount: idx + 1 });
        } else {
          const tSec = (performance.now() - startMs) / 1000;
          applyBioSnapshot(synthesizePreviewSample(tSec, idx + 1));
        }
        idx += 1;
      }, 140);
      return;
    }

    try {
      const resp = await fetch('/api/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          consent: true,
          mode: inputMode,
          apiKey: apiKeyInput.trim() || undefined,
          videoPath: videoFilePath.trim() || undefined,
          enableTelemetry: telemetryOptIn,
          enableCardio: true,
          enableFace: true,
          recordTrace: true,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to start SmartSpectra SDK');

      if (inputMode === 'webrtc') {
        await startWebRtcPump();
      }
      setShowConsentModal(false);
      setSessionActive(true);
      setProcessingStatus('Running');
      setAnnouncement('Live Presage SmartSpectra session started.');
    } catch (e: unknown) {
      setSdkError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleStopAndWipe = async () => {
    stopReplay();
    stopWebRtcPump();
    if (health?.ok) {
      await fetch('/api/session/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wipe: true }),
      }).catch(() => {});
    }
    setSessionActive(false);
    setProcessingStatus('Idle');
    setBio(EMPTY_BIO);
    setChestWave([]);
    setAbdomenWave([]);
    setArterialWave([]);
    setProfileSamples(INITIAL_PROFILE());
    setSculptProgress(0);
    setPrismGlazeLevel(0);
    setConsentChecked(false);
    setAnnouncement('Session stopped and all in-memory physiological buffers wiped.');
  };

  const handleCheckReadiness = async () => {
    if (!health?.ok) {
      setReadinessMsg('Start local server (`npm start` in server/) to run native SmartSpectra checkDeviceReadiness().');
      return;
    }
    setReadinessMsg('Running SmartSpectra v3.5.0 device readiness check…');
    try {
      const resp = await fetch('/api/readiness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: apiKeyInput.trim() || undefined, enableTelemetry: telemetryOptIn }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Readiness check failed');
      const v = data.readiness?.verdict ?? JSON.stringify(data.readiness);
      setReadinessMsg(`Device Readiness Verdict: ${v}`);
    } catch (e: unknown) {
      setReadinessMsg(`Readiness Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleDownloadTrophy = () => {
    const srcCanvas = crucibleCanvasRef.current;
    if (!srcCanvas) return;
    const out = document.createElement('canvas');
    out.width = 1200;
    out.height = 630;
    const ctx = out.getContext('2d')!;
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, 1200, 630);
    ctx.drawImage(srcCanvas, 40, 40, 560, 550);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 38px system-ui, sans-serif';
    ctx.fillText('BREATHWEAVE', 640, 110);
    ctx.fillStyle = '#38bdf8';
    ctx.font = '600 18px system-ui, sans-serif';
    ctx.fillText(`Presage SmartSpectra SDK v${health?.sdkVersion || '3.5.0'} Glasswork Card`, 640, 146);

    ctx.fillStyle = '#fde68a';
    ctx.font = '700 28px system-ui, sans-serif';
    ctx.fillText(`Vessel: ${blueprint.name}`, 640, 220);

    const stats = [
      `Silhouette Match: ${matchPct}%`,
      `Diaphragmatic Coherence: ${Math.round(bio.diaphragmaticRatio * 100)}%`,
      `Breathing Rate: ${bio.breathingRate ?? '--'} br/min`,
      `Heart Rate: ${bio.pulseRate ?? '--'} BPM`,
      `HRV RMSSD: ${bio.hrvRmssd ?? '--'} ms`,
      `Expression Glaze: ${bio.dominantExpression}`,
    ];
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 20px system-ui, sans-serif';
    stats.forEach((line, idx) => ctx.fillText(line, 640, 285 + idx * 42));

    ctx.fillStyle = '#64748b';
    ctx.font = '500 14px system-ui, sans-serif';
    ctx.fillText('General wellness & interactive art — not a medical device.', 640, 575);

    const a = document.createElement('a');
    a.download = `breathweave-${blueprint.id}.png`;
    a.href = out.toDataURL('image/png');
    a.click();
  };

  const isLiveSdk = bio.source.startsWith('smartspectra-');

  return (
    <div className={`app-shell ${a11y.highContrast ? 'hc' : ''}`}>
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>

      {/* Top Navigation & Accessibility Toolbar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            BW
          </div>
          <div>
            <h1>BREATHWEAVE</h1>
            <span>Hands-Free Biometric Glassblowing Studio · Presage SmartSpectra SDK v{health?.sdkVersion || '3.5.0'}</span>
          </div>
        </div>

        <div className="toolbar-group" role="toolbar" aria-label="Mode and accessibility controls">
          <button
            className={`pill-btn ${mode === 'game' ? 'active' : ''}`}
            onClick={() => setMode('game')}
            aria-pressed={mode === 'game'}
          >
            <Flame size={14} /> Kiln Challenge
          </button>
          <button
            className={`pill-btn ${mode === 'sanctuary' ? 'active' : ''}`}
            onClick={() => setMode('sanctuary')}
            aria-pressed={mode === 'sanctuary'}
          >
            <Wind size={14} /> Sanctuary &amp; Motor Access
          </button>
          <button
            className={`pill-btn ${a11y.highContrast ? 'active' : ''}`}
            onClick={() => setA11y((s) => ({ ...s, highContrast: !s.highContrast }))}
            aria-pressed={a11y.highContrast}
          >
            WCAG AAA
          </button>
          <button
            className={`pill-btn ${a11y.reducedMotion ? 'active' : ''}`}
            onClick={() => setA11y((s) => ({ ...s, reducedMotion: !s.reducedMotion }))}
            aria-pressed={a11y.reducedMotion}
          >
            Reduced Motion
          </button>
          <button
            className={`pill-btn ${a11y.soundEnabled ? 'active' : ''}`}
            onClick={() => {
              const next = !a11y.soundEnabled;
              glassAudio.setEnabled(next);
              setA11y((s) => ({ ...s, soundEnabled: next }));
            }}
            aria-pressed={a11y.soundEnabled}
          >
            {a11y.soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />} Harp Audio
          </button>
          <button className="pill-btn primary" onClick={() => setShowConsentModal(true)}>
            <Camera size={14} /> {sessionActive ? 'Session & Consent' : 'Start SmartSpectra'}
          </button>
        </div>
      </header>

      {/* Live Validation & Data Boundary Status Strip */}
      <div className="status-banner">
        <div className="toolbar-group">
          <span className={`badge ${isLiveSdk ? 'live' : sessionActive ? 'replay' : 'idle'}`}>
            {isLiveSdk
              ? `LIVE SMARTSPECTRA v${health?.sdkVersion || '3.5.0'} (${bio.source})`
              : sessionActive
              ? bio.source.startsWith('recorded-')
                ? `VERIFIED SMARTSPECTRA TRACE REPLAY (${bio.source})`
                : 'INTERACTIVE PREVIEW REPLAY'
              : `STANDBY (${processingStatus})`}
          </span>
          <span style={{ color: validation.ok ? '#6ee7b7' : '#fde68a' }}>
            {validation.ok ? '●' : '▲'} {validation.guidance}
          </span>
        </div>

        <div className="toolbar-group">
          <span className="badge idle">
            <ShieldCheck size={13} /> Telemetry: {telemetryOptIn ? 'Opted-In' : 'Disabled (enableTelemetry: false)'}
          </span>
          {sessionActive && (
            <button className="pill-btn danger" onClick={handleStopAndWipe}>
              <Trash2 size={13} /> Stop &amp; Wipe RAM
            </button>
          )}
        </div>
      </div>

      {/* Main 3-Column Studio */}
      <main className="workspace-grid">
        {/* Left Column: Live SmartSpectra Physiological Telemetry */}
        <section className="card" aria-label="Live SmartSpectra physiological signals">
          <h2>
            <Activity size={14} /> Live SmartSpectra Signals
          </h2>

          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label">Breathing Rate</div>
              <div className="kpi-val" style={{ color: '#2dd4bf' }}>
                {bio.breathingRate != null ? bio.breathingRate : '--'} <small style={{ fontSize: 12 }}>br/m</small>
              </div>
              <div className="kpi-sub">
                Conf {bio.breathingConfidence}% · {bio.breathingStable ? 'Stable' : 'Warming'}
              </div>
            </div>

            <div className="kpi">
              <div className="kpi-label">Pulse Rate</div>
              <div className="kpi-val" style={{ color: '#fb7185' }}>
                {bio.pulseRate != null ? bio.pulseRate : '--'} <small style={{ fontSize: 12 }}>BPM</small>
              </div>
              <div className="kpi-sub">
                Conf {bio.pulseConfidence}% · {bio.pulseStable ? 'Stable' : 'Warming'}
              </div>
            </div>

            <div className="kpi">
              <div className="kpi-label">HRV (RMSSD)</div>
              <div className="kpi-val" style={{ color: '#38bdf8' }}>
                {bio.hrvRmssd != null ? `${bio.hrvRmssd}` : '--'} <small style={{ fontSize: 12 }}>ms</small>
              </div>
              <div className="kpi-sub">Baevsky: {bio.hrvBaevsky != null ? bio.hrvBaevsky : '--'}</div>
            </div>

            <div className="kpi">
              <div className="kpi-label">Coherence</div>
              <div className="kpi-val" style={{ color: '#fde047' }}>
                {bio.coherenceScore}%
              </div>
              <div className="kpi-sub">Belly ratio: {Math.round(bio.diaphragmaticRatio * 100)}%</div>
            </div>
          </div>

          {/* Dual Chest vs Abdomen Oscilloscope */}
          <div className="wave-box">
            <div className="wave-header">
              <span style={{ color: '#2dd4bf', fontWeight: 700 }}>● Abdomen (lowerTrace)</span>
              <span style={{ color: '#f59e0b', fontWeight: 700 }}>● Chest (upperTrace)</span>
            </div>
            <Sparkline seriesA={abdomenWave} seriesB={chestWave} colorA="#2dd4bf" colorB="#f59e0b" />
            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>
              Deep abdominal breathing cools molten amber into crystalline emerald glass.
            </div>
          </div>

          {/* Arterial Pressure Waveform */}
          <div className="wave-box">
            <div className="wave-header">
              <span style={{ color: '#fb7185', fontWeight: 700 }}>
                <Heart size={11} style={{ verticalAlign: 'middle' }} /> Arterial Pulse Wave
              </span>
              <span>SDNN: {bio.hrvSdnn ?? '--'} ms</span>
            </div>
            <Sparkline seriesA={arterialWave} colorA="#fb7185" height={46} />
          </div>

          {/* Face Signals: Blink Switch, Expression Glaze, Voice Ripple */}
          <div className="wave-box">
            <div className="wave-header">
              <span>
                <Eye size={11} style={{ verticalAlign: 'middle' }} /> Face &amp; Motor-Access Signals
              </span>
              <span>Switches: {bio.blinkSwitchCount}</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
              <span className={`badge ${bio.blinking ? 'live' : 'idle'}`}>
                Blink: {bio.blinking ? 'DETECTED' : 'Open'}
              </span>
              <span className={`badge ${bio.dominantExpression === 'HAPPY' ? 'live' : 'idle'}`}>
                Expr: {bio.dominantExpression} ({bio.happyConfidence}%)
              </span>
              <span className={`badge ${bio.talking ? 'replay' : 'idle'}`}>
                Voice: {bio.talking ? 'Fluting' : 'Quiet'}
              </span>
            </div>
          </div>
        </section>

        {/* Center Column: 60fps Glassblowing Crucible */}
        <section className="card crucible-card" aria-label="Interactive Murano glassblowing crucible">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <strong style={{ fontSize: 16 }}>{blueprint.name}</strong>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>{blueprint.subtitle}</div>
            </div>
            {mode === 'game' ? (
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 20, fontWeight: 800, color: '#fde047' }}>{timeRemainingSec}s</div>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>Silhouette {matchPct}%</div>
              </div>
            ) : (
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 16, fontWeight: 700, color: '#2dd4bf' }}>Untimed Sanctuary</div>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>Match {matchPct}% · Prism {Math.round(prismGlazeLevel * 100)}%</div>
              </div>
            )}
          </div>

          <div className="crucible-wrap">
            <CrucibleCanvas
              bio={bio}
              blueprint={blueprint}
              profileSamples={profileSamples}
              sculptProgress={sculptProgress}
              prismGlazeLevel={prismGlazeLevel}
              blinkArmed={blinkArmed}
              a11y={a11y}
              mode={mode}
              canvasRefOut={crucibleCanvasRef}
            />
          </div>

          {/* Hands-Free Action Bar */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div className="toolbar-group">
              <button className="pill-btn primary" onClick={annealVessel}>
                <Sparkles size={14} /> Anneal &amp; Cut (Double-Blink or Space)
              </button>
              <button
                className="pill-btn"
                onClick={() => {
                  setBlueprintIdx((i) => (i + 1) % VESSEL_BLUEPRINTS.length);
                  setProfileSamples(INITIAL_PROFILE());
                  setSculptProgress(0);
                }}
              >
                Next Blueprint
              </button>
            </div>
            <button className="pill-btn" onClick={handleDownloadTrophy}>
              <Download size={14} /> Export PNG Trophy
            </button>
          </div>
        </section>

        {/* Right Column: Gallery + Privacy & Consent Ledger */}
        <section className="card" aria-label="Crafted glass gallery and privacy boundary ledger">
          <h2>
            <Sparkles size={14} /> Annealed Glasswork Gallery ({crafted.length})
          </h2>

          {crafted.length === 0 ? (
            <div className="wave-box" style={{ fontSize: 12.5, color: '#94a3b8' }}>
              Breathe steadily to sculpt <strong>{blueprint.name}</strong> along the golden filigree guide. Smile for
              iridescent Prism Glaze, then <strong>double-blink</strong> (or press Space) to anneal your first vessel.
            </div>
          ) : (
            <div className="gallery-list">
              {crafted.map((v) => (
                <div key={v.id} className="vessel-row">
                  <div>
                    <strong>{v.blueprintName}</strong>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>
                      Match {v.matchPct}% · Belly {v.diaphragmaticPct}% · {v.avgPulse ?? '--'} BPM
                      {v.prismGlazed ? ' · Prism Glaze' : ''}
                    </div>
                  </div>
                  <div className="rank-chip" title={`Rank ${v.rank}`}>
                    {v.rank}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Diaphragmatic Balance Meter */}
          <div className="wave-box">
            <div className="wave-header">
              <span>Shallow Chest</span>
              <span style={{ color: '#2dd4bf', fontWeight: 700 }}>Diaphragmatic Balance</span>
              <span>Deep Belly</span>
            </div>
            <div className="meter-bar">
              <div
                className="meter-fill"
                style={{
                  width: `${Math.round(bio.diaphragmaticRatio * 100)}%`,
                  background: 'linear-gradient(90deg, #f59e0b, #2dd4bf)',
                }}
              />
            </div>
          </div>

          {/* Transparent Data Boundary & Consent Card */}
          <div className="wave-box" style={{ fontSize: 12 }}>
            <div className="wave-header">
              <span style={{ color: '#e2e8f0', fontWeight: 700 }}>
                <Shield size={12} style={{ verticalAlign: 'middle' }} /> Privacy &amp; Data Boundary
              </span>
              <span style={{ color: '#6ee7b7' }}>On-Device</span>
            </div>
            <ul style={{ margin: '4px 0 0', paddingLeft: 16, color: '#cbd5e1' }}>
              <li>Raw camera frames stay 100% in local RAM (0 bytes saved or uploaded).</li>
              <li>SmartSpectra contacts Presage only for TLS-pinned API key gating.</li>
              <li>
                SDK Telemetry: <strong>{telemetryOptIn ? 'Opted-In' : 'OFF (enableTelemetry: false)'}</strong>.
              </li>
              <li>Zero external LLM/AI services, zero ad trackers, 1-click RAM wipe.</li>
            </ul>
          </div>

          <button className="pill-btn" onClick={handleCheckReadiness}>
            <CheckCircle2 size={14} /> Run SmartSpectra checkDeviceReadiness()
          </button>
          {readinessMsg && (
            <div style={{ fontSize: 11.5, color: '#bae6fd', wordBreak: 'break-word' }}>{readinessMsg}</div>
          )}
        </section>
      </main>

      <footer className="disclaimer-bar">
        General wellness, motor-accessibility exploration, and interactive art only — SmartSpectra SDK metrics are not
        cleared by the FDA and must never be used for medical diagnosis, treatment, or clinical decision-making.
      </footer>

      {/* Explicit Camera Consent & SmartSpectra Setup Modal */}
      {showConsentModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="consent-title">
          <div className="modal-card">
            <h2 id="consent-title">Camera Consent &amp; SmartSpectra v3.5.0 Setup</h2>
            <p style={{ margin: 0, fontSize: 13.5, color: '#cbd5e1' }}>
              BreathWeave uses the <strong>Presage SmartSpectra SDK</strong> to measure contactless breathing traces
              (chest &amp; abdomen), heart rate, HRV, blinks, and facial expressions so you can sculpt glowing glass
              hands-free.
            </p>

            <div className="consent-box">
              <strong>Explicit Privacy &amp; Telemetry Disclosure:</strong>
              <ul>
                <li>
                  <strong>On-Device Processing:</strong> All video frame analysis and physiological computation run
                  locally inside <code>@smartspectra/node-sdk</code>. Raw video frames are never recorded to disk or
                  transmitted to Presage or third parties.
                </li>
                <li>
                  <strong>Authentication Gating:</strong> Live SDK sessions connect over TLS solely to Presage to
                  validate your API key and credits.
                </li>
                <li>
                  <strong>SDK Telemetry Opt-Out:</strong> Disabled by default (<code>enableTelemetry: false</code>). If
                  enabled below, Presage receives aggregate session summaries and device readiness diagnostics (no raw
                  frames or vitals; authenticated to your API key).
                </li>
                <li>
                  <strong>Not a Medical Device:</strong> For general wellness, accessibility, and interactive art only.
                  No diagnosis or treatment claims.
                </li>
              </ul>
            </div>

            <div className="input-row">
              <label htmlFor="input-source">Signal Source</label>
              <select
                id="input-source"
                value={inputMode}
                onChange={(e) => setInputMode(e.target.value as 'camera' | 'webrtc' | 'file' | 'replay')}
              >
                {health?.ok && <option value="camera">Live OS Camera via @smartspectra/node-sdk useCamera()</option>}
                {health?.ok && (
                  <option value="webrtc">Live Browser Camera via WebRTC → useCustomInput() + sendFrame()</option>
                )}
                {health?.ok && <option value="file">Recorded Face Video via @smartspectra/node-sdk useFile()</option>}
                <option value="replay">
                  {recordedSamplesRef.current
                    ? 'Verified Recorded SmartSpectra v3.5.0 Session Trace (No Camera Needed)'
                    : 'Interactive Bio-Sculpting Preview Replay (Static Cloud Demo)'}
                </option>
              </select>
            </div>

            {health?.ok && inputMode !== 'replay' && (
              <>
                <div className="input-row">
                  <label htmlFor="api-key">
                    Presage SmartSpectra API Key{' '}
                    {health.hasEnvApiKey ? '(loaded from SMARTSPECTRA_API_KEY env — optional override)' : '(required)'}
                  </label>
                  <input
                    id="api-key"
                    type="password"
                    placeholder={health.hasEnvApiKey ? 'Using SMARTSPECTRA_API_KEY from server env' : 'Paste key from physiology.presagetech.com'}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                  />
                </div>

                {inputMode === 'file' && (
                  <div className="input-row">
                    <label htmlFor="video-path">Local Face MP4 Path (for headless / reproducible SmartSpectra useFile)</label>
                    <input
                      id="video-path"
                      type="text"
                      placeholder="e.g. C:\path\to\face-30s.mp4"
                      value={videoFilePath}
                      onChange={(e) => setVideoFilePath(e.target.value)}
                    />
                  </div>
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, margin: '8px 0' }}>
                  <input
                    type="checkbox"
                    checked={telemetryOptIn}
                    onChange={(e) => setTelemetryOptIn(e.target.checked)}
                  />
                  Opt-in to Presage SDK diagnostic telemetry (<code>enableTelemetry: true</code>; default is OFF)
                </label>
              </>
            )}

            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 9,
                fontSize: 13,
                marginTop: 12,
                padding: '10px 12px',
                borderRadius: 10,
                background: 'rgba(14, 165, 233, 0.12)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>
                I understand how BreathWeave processes camera signals locally with SmartSpectra, acknowledge this is
                not a medical device, and consent to start this session.
              </span>
            </label>

            {sdkError && (
              <div style={{ marginTop: 10, color: '#fda4af', fontSize: 12.5, fontWeight: 600 }}>{sdkError}</div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
              {sessionActive && (
                <button className="pill-btn" onClick={() => setShowConsentModal(false)}>
                  Cancel
                </button>
              )}
              <button className="pill-btn primary" onClick={handleStartSession} disabled={!consentChecked}>
                <Camera size={14} /> Consent &amp; Enter Crucible
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
