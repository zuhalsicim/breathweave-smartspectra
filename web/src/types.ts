export interface BioSnapshot {
  source: string;
  packetCount: number;
  timestampMs: number;
  breathingRate: number | null;
  breathingConfidence: number;
  breathingStable: boolean;
  chestTrace: number;
  abdomenTrace: number;
  breathPhase: 'inhale' | 'exhale' | 'neutral';
  breathVelocity: number;
  diaphragmaticRatio: number;
  pulseRate: number | null;
  pulseConfidence: number;
  pulseStable: boolean;
  arterialTrace: number;
  hrvRmssd: number | null;
  hrvSdnn: number | null;
  hrvBaevsky: number | null;
  hrvConfidence: number;
  blinking: boolean;
  blinkSwitchCount: number;
  blinkSwitchTriggered: boolean;
  talking: boolean;
  dominantExpression: string;
  happyConfidence: number;
  edaTrace: number | null;
  coherenceScore: number;
}

export interface ValidationEvent {
  code: number;
  label: string;
  ok: boolean;
  guidance: string;
}

export interface VesselBlueprint {
  id: string;
  name: string;
  subtitle: string;
  targetBrRange: [number, number];
  /** Normalized height u in [0, 1] (bottom -> neck) to normalized radius in [0.18, 0.95] */
  profile: (u: number) => number;
}

export interface CraftedVessel {
  id: string;
  blueprintName: string;
  profileSamples: number[];
  matchPct: number;
  diaphragmaticPct: number;
  avgPulse: number | null;
  hrvRmssd: number | null;
  prismGlazed: boolean;
  rank: 'S' | 'A' | 'B' | 'C';
  craftedAt: string;
}

export interface A11ySettings {
  highContrast: boolean;
  reducedMotion: boolean;
  soundEnabled: boolean;
  blinkSwitchEnabled: boolean;
}

export const VESSEL_BLUEPRINTS: VesselBlueprint[] = [
  {
    id: 'lotus-lantern',
    name: 'Lotus Lantern',
    subtitle: 'Slow belly exhale expands a wide luminous bowl',
    targetBrRange: [5.5, 8.5],
    profile: (u) => {
      if (u < 0.12) return 0.36 + u * 2.1;
      if (u < 0.72) return 0.61 + Math.sin(((u - 0.12) / 0.6) * Math.PI) * 0.28;
      return 0.61 - (u - 0.72) * 1.25 + Math.pow((u - 0.72) * 2.2, 2) * 0.22;
    },
  },
  {
    id: 'harmonic-amphora',
    name: 'Harmonic Amphora',
    subtitle: 'Steady cadence sculpts dual resonance chambers',
    targetBrRange: [5.0, 7.5],
    profile: (u) => {
      const base = 0.28 + Math.sin(u * Math.PI * 0.95) * 0.48;
      const waist = Math.sin(u * Math.PI * 2.4) * 0.11;
      const lip = u > 0.86 ? (u - 0.86) * 1.45 : 0;
      return Math.max(0.22, Math.min(0.9, base + waist + lip));
    },
  },
  {
    id: 'prism-spire',
    name: 'Murano Prism Spire',
    subtitle: 'Deep diaphragmatic stillness tapers a crystalline flute',
    targetBrRange: [4.5, 7.0],
    profile: (u) => {
      const bulb = Math.exp(-Math.pow((u - 0.28) / 0.22, 2)) * 0.56;
      const neck = 0.24 + (1 - u) * 0.12;
      const flare = u > 0.88 ? (u - 0.88) * 1.8 : 0;
      return Math.max(0.2, Math.min(0.88, neck + bulb + flare));
    },
  },
];

export const EMPTY_BIO: BioSnapshot = {
  source: 'idle',
  packetCount: 0,
  timestampMs: 0,
  breathingRate: null,
  breathingConfidence: 0,
  breathingStable: false,
  chestTrace: 0,
  abdomenTrace: 0,
  breathPhase: 'neutral',
  breathVelocity: 0,
  diaphragmaticRatio: 0.5,
  pulseRate: null,
  pulseConfidence: 0,
  pulseStable: false,
  arterialTrace: 0,
  hrvRmssd: null,
  hrvSdnn: null,
  hrvBaevsky: null,
  hrvConfidence: 0,
  blinking: false,
  blinkSwitchCount: 0,
  blinkSwitchTriggered: false,
  talking: false,
  dominantExpression: 'NEUTRAL',
  happyConfidence: 0,
  edaTrace: null,
  coherenceScore: 50,
};

export function computeSilhouetteMatch(actual: number[], blueprint: VesselBlueprint): number {
  if (actual.length === 0) return 0;
  let totalErr = 0;
  for (let i = 0; i < actual.length; i++) {
    const u = i / Math.max(1, actual.length - 1);
    totalErr += Math.abs(actual[i] - blueprint.profile(u));
  }
  const meanErr = totalErr / actual.length;
  return Math.max(0, Math.min(100, Math.round((1 - meanErr / 0.42) * 100)));
}

export function gradeVessel(matchPct: number, diaphragmaticPct: number, prismGlazed: boolean): 'S' | 'A' | 'B' | 'C' {
  const composite = matchPct * 0.65 + diaphragmaticPct * 0.35 + (prismGlazed ? 6 : 0);
  if (composite >= 84) return 'S';
  if (composite >= 70) return 'A';
  if (composite >= 55) return 'B';
  return 'C';
}
