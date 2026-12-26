/**
 * BreathWeave Physiological Signal Engine
 *
 * Pure, deterministic interpreter for decoded @smartspectra/node-sdk v3.5.0
 * protobuf Metrics messages (presage.smartspectra.IMetrics).
 *
 * Transforms raw SmartSpectra signals:
 *  - breathing.rate, breathing.upperTrace (chest), breathing.lowerTrace (abdomen)
 *  - cardio.pulseRate, cardio.arterialPressureTrace, cardio.hrv (rmssd, sdnn, baevsky)
 *  - face.blinking, face.talking, face.expression (ExpressionType scores)
 * into real-time glassblowing physics, diaphragmatic coherence, and hands-free
 * double-blink accessibility switch triggers.
 *
 * General wellness & interactive entertainment only — NOT for medical diagnosis.
 */

export const EXPRESSION_NAMES = {
  0: 'UNSPECIFIED',
  1: 'ANGRY',
  2: 'CONTEMPT',
  3: 'DISGUST',
  4: 'FEAR',
  5: 'HAPPY',
  6: 'NEUTRAL',
  7: 'SAD',
  8: 'SURPRISE',
};

export const VALIDATION_LABELS = {
  0: { code: 'kOk', ok: true, guidance: 'Signal locked — face & chest framing optimal' },
  1: { code: 'kNoFaceFound', ok: false, guidance: 'Center your face and upper torso in view' },
  2: { code: 'kMultipleFacesFound', ok: false, guidance: 'Keep a single person in the camera frame' },
  3: { code: 'kFaceNotCentered', ok: false, guidance: 'Move gently toward the center of the guide' },
  4: { code: 'kFaceSizeOutOfRange', ok: false, guidance: 'Adjust distance to 50–80 cm from the lens' },
  5: { code: 'kTooDark', ok: false, guidance: 'Add soft front lighting toward your face' },
  6: { code: 'kTooBright', ok: false, guidance: 'Reduce strong backlight or glare' },
  7: { code: 'kChestNotVisible', ok: false, guidance: 'Tilt camera slightly down so shoulders & chest are visible' },
  10: { code: 'kCameraTuning', ok: false, guidance: 'Camera auto-exposure tuning — hold steady' },
  11: { code: 'kFrameRateTooLow', ok: false, guidance: 'Frame rate low — close heavy apps or improve light' },
  12: { code: 'kExcessiveMotion', ok: false, guidance: 'Hold head and shoulders steady for clean signal lock' },
  13: { code: 'kFaceTooClose', ok: false, guidance: 'Sit slightly further back from the camera' },
  14: { code: 'kFaceTooFar', ok: false, guidance: 'Move slightly closer to the camera' },
  15: { code: 'kFaceTooHigh', ok: false, guidance: 'Lower camera or center eyes in the frame' },
  16: { code: 'kFaceTooLow', ok: false, guidance: 'Raise camera slightly so face is centered' },
  17: { code: 'kFaceNotForward', ok: false, guidance: 'Look roughly toward the screen for clean sensing' },
};

function lastOf(arr) {
  return Array.isArray(arr) && arr.length > 0 ? arr[arr.length - 1] : null;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function rms(values) {
  if (!values.length) return 0;
  let sum = 0;
  for (const v of values) sum += v * v;
  return Math.sqrt(sum / values.length);
}

/**
 * Stateful real-time processor for SmartSpectra Metrics packets.
 */
export class BioSignalProcessor {
  constructor() {
    this.reset();
  }

  reset() {
    this.chestHistory = [];
    this.abdomenHistory = [];
    this.pulseTraceHistory = [];
    this.lastBreathCombined = 0;
    this.prevBlinkDetected = false;
    this.blinkTimestampsMs = [];
    this.lastSwitchTriggerMs = -Infinity;
    this.packetCount = 0;
    this.state = {
      source: 'idle',
      packetCount: 0,
      timestampMs: 0,
      breathingRate: null,
      breathingConfidence: 0,
      breathingStable: false,
      chestTrace: 0,
      abdomenTrace: 0,
      breathPhase: 'neutral', // 'inhale' | 'exhale' | 'neutral'
      breathVelocity: 0,
      diaphragmaticRatio: 0.5, // 0 = pure chest, 1 = pure abdominal/diaphragmatic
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
  }

  /**
   * Process a decoded presage.smartspectra.IMetrics packet.
   * @param {object} metrics - Decoded output of decodeMetrics(buf)
   * @param {number} timestampUs - SDK timestamp in microseconds
   * @param {string} source - 'smartspectra-live-camera' | 'smartspectra-live-file' | 'smartspectra-custom-webrtc' | 'recorded-smartspectra-trace'
   */
  ingest(metrics, timestampUs = Date.now() * 1000, source = 'smartspectra-live-camera') {
    this.packetCount += 1;
    const nowMs = Math.round(Number(timestampUs) / 1000) || Date.now();
    const s = { ...this.state, source, packetCount: this.packetCount, timestampMs: nowMs, blinkSwitchTriggered: false };

    // 1. Breathing signals (CHEST_BREATHING, ABDOMEN_BREATHING, BREATHING_RATE)
    const br = metrics?.breathing;
    if (br) {
      const rateSample = lastOf(br.rate);
      if (rateSample && typeof rateSample.value === 'number' && Number.isFinite(rateSample.value)) {
        s.breathingRate = Number(rateSample.value.toFixed(1));
        s.breathingConfidence = Math.round(rateSample.confidence ?? 0);
        s.breathingStable = Boolean(rateSample.stable);
      }

      const upperSample = lastOf(br.upperTrace);
      const lowerSample = lastOf(br.lowerTrace);
      if (upperSample && typeof upperSample.value === 'number') {
        s.chestTrace = Number(upperSample.value.toFixed(4));
        this.chestHistory.push(upperSample.value);
        if (this.chestHistory.length > 90) this.chestHistory.shift();
      }
      if (lowerSample && typeof lowerSample.value === 'number') {
        s.abdomenTrace = Number(lowerSample.value.toFixed(4));
        this.abdomenHistory.push(lowerSample.value);
        if (this.abdomenHistory.length > 90) this.abdomenHistory.shift();
      }

      // Diaphragmatic dominance: compare recent RMS energy of lowerTrace (abdomen) vs upperTrace (chest).
      // When a tight desk webcam frames only upper chest (lowerTrace absent), fall back gracefully
      // to breath-pacing composure so the glass crucible stays responsive instead of pinning to 0%.
      const chestEnergy = rms(this.chestHistory.slice(-30));
      const abdomenEnergy = rms(this.abdomenHistory.slice(-30));
      if (abdomenEnergy > 1e-5 && chestEnergy + abdomenEnergy > 1e-5) {
        s.diaphragmaticRatio = Number(clamp(abdomenEnergy / (chestEnergy + abdomenEnergy), 0, 1).toFixed(3));
      } else if (chestEnergy > 1e-5) {
        const pacedRatio = s.breathingRate != null ? clamp((24 - s.breathingRate) / 18, 0.22, 0.88) : 0.45;
        s.diaphragmaticRatio = Number(pacedRatio.toFixed(3));
      }

      // Breath phase derivative (inhale = rising trace, exhale = falling trace)
      const combined = abdomenEnergy > 1e-5 ? 0.65 * s.abdomenTrace + 0.35 * s.chestTrace : s.chestTrace;
      const velocity = combined - this.lastBreathCombined;
      this.lastBreathCombined = combined;
      s.breathVelocity = Number(clamp(velocity * 10, -1, 1).toFixed(3));
      if (velocity > 0.005) s.breathPhase = 'inhale';
      else if (velocity < -0.005) s.breathPhase = 'exhale';
      else s.breathPhase = 'neutral';
    }

    // 2. Cardio signals (PULSE_RATE, ARTERIAL_PRESSURE_TRACE, HRV)
    const cardio = metrics?.cardio;
    if (cardio) {
      const pulseSample = lastOf(cardio.pulseRate);
      if (pulseSample && typeof pulseSample.value === 'number' && Number.isFinite(pulseSample.value)) {
        s.pulseRate = Number(pulseSample.value.toFixed(1));
        s.pulseConfidence = Math.round(pulseSample.confidence ?? 0);
        s.pulseStable = Boolean(pulseSample.stable);
      }

      const artSample = lastOf(cardio.arterialPressureTrace);
      if (artSample && typeof artSample.value === 'number') {
        s.arterialTrace = Number(artSample.value.toFixed(4));
        this.pulseTraceHistory.push(artSample.value);
        if (this.pulseTraceHistory.length > 90) this.pulseTraceHistory.shift();
      }

      const hrvSample = lastOf(cardio.hrv);
      if (hrvSample) {
        if (typeof hrvSample.rmssd === 'number') s.hrvRmssd = Number(hrvSample.rmssd.toFixed(1));
        if (typeof hrvSample.sdnn === 'number') s.hrvSdnn = Number(hrvSample.sdnn.toFixed(1));
        if (typeof hrvSample.baevsky === 'number') s.hrvBaevsky = Number(hrvSample.baevsky.toFixed(1));
        if (typeof hrvSample.confidence === 'number') s.hrvConfidence = Math.round(hrvSample.confidence);
      }
    }

    // 3. Face signals (BLINKING, TALKING, EXPRESSIONS) — hands-free motor accessibility switch
    const face = metrics?.face;
    if (face) {
      const blinkSample = lastOf(face.blinking);
      if (blinkSample) {
        const detected = Boolean(blinkSample.detected);
        // Rising edge of a blink
        if (detected && !this.prevBlinkDetected) {
          this.blinkTimestampsMs.push(nowMs);
          this.blinkTimestampsMs = this.blinkTimestampsMs.filter((t) => nowMs - t <= 1600);
          // Deliberate double-blink within 1.6s (with 2.2s refractory cooldown) triggers hands-free switch
          if (this.blinkTimestampsMs.length >= 2 && nowMs - this.lastSwitchTriggerMs >= 2200) {
            s.blinkSwitchTriggered = true;
            s.blinkSwitchCount += 1;
            this.lastSwitchTriggerMs = nowMs;
            this.blinkTimestampsMs = [];
          }
        }
        this.prevBlinkDetected = detected;
        s.blinking = detected;
      }

      const talkSample = lastOf(face.talking);
      if (talkSample) {
        s.talking = Boolean(talkSample.detected);
      }

      const exprSample = lastOf(face.expression);
      if (exprSample && Array.isArray(exprSample.scores) && exprSample.scores.length > 0) {
        let best = { type: 6, confidence: 0 };
        let happy = 0;
        for (const sc of exprSample.scores) {
          const conf = Number(sc.confidence ?? 0);
          if (sc.type === 5) happy = conf;
          if (conf > best.confidence) best = { type: sc.type ?? 6, confidence: conf };
        }
        s.dominantExpression = EXPRESSION_NAMES[best.type] ?? 'NEUTRAL';
        s.happyConfidence = Math.round(happy);
      }
    }

    // 4. Optional EDA Proxy trace
    const edaSample = lastOf(metrics?.eda?.trace);
    if (edaSample && typeof edaSample.value === 'number') {
      s.edaTrace = Number(edaSample.value.toFixed(4));
    }

    // 5. Composite Bio-Coherence Score (0–100) for glass tempering (general wellness visualization)
    const targetBr = s.breathingRate ?? 10;
    const brCalm = clamp(100 - Math.abs(targetBr - 6.5) * 6.5, 20, 100);
    const diagBonus = s.diaphragmaticRatio * 100;
    const hrvFactor = s.hrvRmssd != null ? clamp((s.hrvRmssd / 65) * 100, 25, 100) : 65;
    s.coherenceScore = Math.round(clamp(0.45 * brCalm + 0.35 * diagBonus + 0.2 * hrvFactor, 0, 100));

    this.state = s;
    return s;
  }
}
