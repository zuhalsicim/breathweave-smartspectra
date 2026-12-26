import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SmartSpectraSDK,
  breathingMetrics,
  cardioMetrics,
  faceMetrics,
  MetricType,
} from '@smartspectra/node-sdk';
import { Metrics, decodeMetrics } from '@smartspectra/node-sdk/messages';
import { BioSignalProcessor } from '../signalEngine.mjs';

test('SmartSpectra v3.5.0 native binding loads and exposes metric bundles', () => {
  assert.equal(typeof SmartSpectraSDK.version, 'string');
  assert.ok(breathingMetrics.includes(MetricType.CHEST_BREATHING));
  assert.ok(breathingMetrics.includes(MetricType.ABDOMEN_BREATHING));
  assert.ok(cardioMetrics.includes(MetricType.PULSE_RATE));
  assert.ok(cardioMetrics.includes(MetricType.HRV));
  assert.ok(faceMetrics.includes(MetricType.BLINKING));
  assert.ok(faceMetrics.includes(MetricType.EXPRESSIONS));
});

test('BioSignalProcessor decodes real protobuf Metrics and computes diaphragmatic coherence', () => {
  const proc = new BioSignalProcessor();
  const encoded = Metrics.encode(
    Metrics.create({
      breathing: {
        rate: [{ value: 6.4, stable: true, confidence: 82, timestamp: 1000000 }],
        upperTrace: [{ value: 0.15, stable: true, timestamp: 1000000 }],
        lowerTrace: [{ value: 0.85, stable: true, timestamp: 1000000 }],
      },
      cardio: {
        pulseRate: [{ value: 64.2, stable: true, confidence: 88, timestamp: 1000000 }],
        arterialPressureTrace: [{ value: 0.42, stable: true, confidence: 88, timestamp: 1000000 }],
        hrv: [{ rmssd: 58.5, sdnn: 64.0, baevsky: 72.3, confidence: 76, stable: true, timestamp: 1000000 }],
      },
      face: {
        blinking: [{ detected: false, stable: true, timestamp: 1000000 }],
        talking: [{ detected: false, stable: true, timestamp: 1000000 }],
        expression: [{ stable: true, timestamp: 1000000, scores: [{ type: 5, confidence: 79.4 }] }],
      },
    })
  ).finish();

  const decoded = decodeMetrics(encoded);
  const out = proc.ingest(decoded, 1000000, 'smartspectra-live-camera');

  assert.equal(out.breathingRate, 6.4);
  assert.equal(out.pulseRate, 64.2);
  assert.equal(out.hrvRmssd, 58.5);
  assert.equal(out.hrvBaevsky, 72.3);
  assert.equal(out.dominantExpression, 'HAPPY');
  assert.ok(out.diaphragmaticRatio > 0.8, `Expected high abdominal ratio, got ${out.diaphragmaticRatio}`);
  assert.ok(out.coherenceScore >= 80, `Expected calm coherence >= 80, got ${out.coherenceScore}`);
});

test('Double-blink accessibility switch triggers on two blinks within 1.6s with cooldown', () => {
  const proc = new BioSignalProcessor();
  const makeBlink = (detected, ms) =>
    proc.ingest({ face: { blinking: [{ detected, stable: true, timestamp: ms * 1000 }] } }, ms * 1000);

  let s = makeBlink(true, 1000);
  assert.equal(s.blinkSwitchTriggered, false);
  makeBlink(false, 1150);
  s = makeBlink(true, 1500);
  assert.equal(s.blinkSwitchTriggered, true);
  assert.equal(s.blinkSwitchCount, 1);
  // Rapid third blink inside cooldown should NOT double-fire
  makeBlink(false, 1700);
  s = makeBlink(true, 2000);
  assert.equal(s.blinkSwitchTriggered, false);
});
