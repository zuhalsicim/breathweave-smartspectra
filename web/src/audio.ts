/**
 * Sensory-safe opt-in WebAudio Glass-Harp Synthesizer.
 * Muted by default for accessibility; produces gentle pentatonic crystalline tones
 * synchronized to live SmartSpectra cardio pulse & breath phase.
 */

const PENTATONIC_HZ = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33];

class GlassHarpAudio {
  private ctx: AudioContext | null = null;
  private enabled = false;
  private lastBeatMs = 0;
  private noteIdx = 0;

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on && !this.ctx && typeof window !== 'undefined') {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (on && this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  pulseTone(pulseRateBpm: number | null, diaphragmaticRatio: number) {
    if (!this.enabled || !this.ctx) return;
    const bpm = pulseRateBpm && pulseRateBpm > 40 && pulseRateBpm < 160 ? pulseRateBpm : 66;
    const intervalMs = (60 / bpm) * 1000;
    const now = performance.now();
    if (now - this.lastBeatMs < intervalMs) return;
    this.lastBeatMs = now;

    const freq = PENTATONIC_HZ[this.noteIdx % PENTATONIC_HZ.length] * (diaphragmaticRatio > 0.58 ? 1 : 0.75);
    this.noteIdx += 1;
    this.playChime(freq, 0.055, 0.45);
  }

  annealChord(rank: 'S' | 'A' | 'B' | 'C') {
    if (!this.enabled || !this.ctx) return;
    const notes = rank === 'S' ? [523.25, 659.25, 783.99, 1046.5] : [392.0, 493.88, 587.33];
    notes.forEach((f, idx) => {
      setTimeout(() => this.playChime(f, 0.075, 0.9), idx * 90);
    });
  }

  private playChime(freq: number, gainPeak: number, durationSec: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(gainPeak, t + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + durationSec);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + durationSec + 0.05);
  }
}

export const glassAudio = new GlassHarpAudio();
