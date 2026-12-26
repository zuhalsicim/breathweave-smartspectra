/**
 * Headless SmartSpectra v3.5.0 CI & Live Trace Capture Script
 *
 * Usage:
 *   $env:SMARTSPECTRA_API_KEY="YOUR_KEY"
 *   node tests/smartspectra-smoke.mjs path/to/face-clip.mp4 [out-trace.json]
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  SmartSpectraSDK,
  ProcessingStatus,
  breathingMetrics,
  cardioMetrics,
  faceMetrics,
} from '@smartspectra/node-sdk';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import { BioSignalProcessor } from '../signalEngine.mjs';

const apiKey = process.env.SMARTSPECTRA_API_KEY;
const videoPath = process.argv[2];
const outTracePath = process.argv[3];

if (!apiKey) {
  console.error('Missing SMARTSPECTRA_API_KEY environment variable.');
  process.exit(1);
}
if (!videoPath || !fs.existsSync(videoPath)) {
  console.error(`Video file not found: ${videoPath || '(none provided)'}`);
  process.exit(1);
}

const proc = new BioSignalProcessor();
const samples = [];
let sawBreathing = false;
let sawPulse = false;
let sawFace = false;

const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
  enableTelemetry: false,
});

sdk.on('metrics', (buf, timestampUs) => {
  const m = decodeMetrics(buf);
  const s = proc.ingest(m, Number(timestampUs), 'smartspectra-live-file');
  if (s.breathingRate != null) sawBreathing = true;
  if (s.pulseRate != null) sawPulse = true;
  if (s.blinking || s.dominantExpression !== 'NEUTRAL') sawFace = true;
  samples.push(s);
});

sdk.on('validationStatus', (code, ts, hint) => {
  console.log(`[validation] code=${code} hint=${hint || ''}`);
});

sdk.on('error', (code, message, retryable) => {
  console.error(`[error] code=${code} retryable=${retryable} message=${message}`);
  process.exitCode = 1;
});

const settled = new Promise((resolve) => {
  let started = false;
  sdk.on('processingStatus', (status) => {
    if (status === ProcessingStatus.kRunning) started = true;
    if (started && (status === ProcessingStatus.kIdle || status === ProcessingStatus.kError)) {
      resolve();
    }
  });
});

console.log(`[smoke] Running @smartspectra/node-sdk v${SmartSpectraSDK.version} on ${path.basename(videoPath)} (enableTelemetry=false)...`);
sdk.useFile(path.resolve(videoPath));
sdk.start();
await settled;
await sdk.destroy();

console.log(`[smoke] Settled: ${samples.length} packets | breathing=${sawBreathing} pulse=${sawPulse} face=${sawFace}`);

if (outTracePath && samples.length > 0) {
  fs.mkdirSync(path.dirname(path.resolve(outTracePath)), { recursive: true });
  fs.writeFileSync(
    path.resolve(outTracePath),
    JSON.stringify({
      sdkVersion: SmartSpectraSDK.version,
      platform: `${process.platform}-${process.arch}`,
      recordedAt: new Date().toISOString(),
      source: 'recorded-smartspectra-v3.5.0',
      samples,
    }, null, 2)
  );
  console.log(`[smoke] Saved verified trace to ${outTracePath}`);
}

if (!sawBreathing && !sawPulse) {
  console.error('FAIL: No breathing or pulse readings were emitted.');
  process.exit(1);
}
console.log('PASS: Live SmartSpectra SDK readings verified.');
