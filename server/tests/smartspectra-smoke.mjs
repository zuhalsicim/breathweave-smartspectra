/**
 * Headless SmartSpectra v3.5.0 Live Runner & Trace Recorder
 *
 * Uses @smartspectra/node-sdk@3.5.0's official `useCustomInput()` + `sendFrame()`
 * (decoding any local MP4/WebM via ffmpeg to 30fps RGB24 frames) OR `useFile()`
 * so it works identically on Windows, macOS, and Linux with zero codec gaps.
 *
 * Usage:
 *   $env:SMARTSPECTRA_API_KEY="YOUR_KEY"
 *   node tests/smartspectra-smoke.mjs path/to/face.mp4 [out-trace.json] [durationSec]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  SmartSpectraSDK,
  ProcessingStatus,
  PixelFormat,
  breathingMetrics,
  cardioMetrics,
  faceMetrics,
} from '@smartspectra/node-sdk';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import { BioSignalProcessor } from '../signalEngine.mjs';

const ENV_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env');
if (fs.existsSync(ENV_PATH) && !process.env.SMARTSPECTRA_API_KEY) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*SMARTSPECTRA_API_KEY\s*=\s*(.+)\s*$/);
    if (m) process.env.SMARTSPECTRA_API_KEY = m[1].trim().replace(/^["']|["']$/g, '');
  }
}

const apiKey = process.env.SMARTSPECTRA_API_KEY;
const videoPath = process.argv[2];
const outTracePath = process.argv[3];
const durationSec = Number(process.argv[4] || 40);

if (!apiKey) {
  console.error('Missing SMARTSPECTRA_API_KEY.');
  process.exit(1);
}
if (!videoPath || !fs.existsSync(videoPath)) {
  console.error(`Video file not found: ${videoPath || '(none)'}`);
  process.exit(1);
}

const WIDTH = 640;
const HEIGHT = 480;
const FPS = 30;
const FRAME_BYTES = WIDTH * HEIGHT * 3;

const proc = new BioSignalProcessor();
const samples = [];
let sawBreathing = false;
let sawPulse = false;
let sawHrv = false;
let sawFace = false;
const validationCounts = {};

const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
  enableTelemetry: false,
});

sdk.on('metrics', (buf, timestampUs) => {
  const m = decodeMetrics(buf);
  const s = proc.ingest(m, Number(timestampUs), 'smartspectra-live-sdk-v3.5.0');
  if (s.breathingRate != null) sawBreathing = true;
  if (s.pulseRate != null) sawPulse = true;
  if (s.hrvRmssd != null) sawHrv = true;
  if (s.blinking || s.talking || s.dominantExpression !== 'NEUTRAL') sawFace = true;
  samples.push(s);
  if (samples.length % 15 === 0) {
    console.log(
      `[metrics #${samples.length}] BR=${s.breathingRate ?? '--'} (conf=${s.breathingConfidence}) ` +
      `HR=${s.pulseRate ?? '--'} (conf=${s.pulseConfidence}) RMSSD=${s.hrvRmssd ?? '--'} ` +
      `diag=${Math.round(s.diaphragmaticRatio * 100)}% blink=${s.blinking} expr=${s.dominantExpression}(${s.happyConfidence}%)`
    );
  }
});

sdk.on('validationStatus', (code, _ts, hint) => {
  validationCounts[code] = (validationCounts[code] || 0) + 1;
  if (validationCounts[code] <= 2) {
    console.log(`[validation] code=${code} hint=${hint || ''}`);
  }
});

sdk.on('error', (code, message, retryable) => {
  console.error(`[sdk-error] code=${code} retryable=${retryable} message=${message}`);
  process.exitCode = 1;
});

sdk.useCustomInput();
sdk.start();

console.log(`[smoke] Pumping ${durationSec}s of ${WIDTH}x${HEIGHT}@${FPS}fps RGB24 into @smartspectra/node-sdk v${SmartSpectraSDK.version} (enableTelemetry=false)...`);

const ff = spawn('ffmpeg', [
  '-loglevel', 'error',
  '-i', path.resolve(videoPath),
  '-t', String(durationSec),
  '-vf', `fps=${FPS},scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:black`,
  '-f', 'rawvideo',
  '-pix_fmt', 'rgb24',
  'pipe:1',
]);

let leftover = Buffer.alloc(0);
let frameIdx = 0;
const baseTsUs = Date.now() * 1000;
const queue = [];
let ffDone = false;

ff.stdout.on('data', (chunk) => {
  leftover = Buffer.concat([leftover, chunk]);
  while (leftover.length >= FRAME_BYTES) {
    queue.push(leftover.subarray(0, FRAME_BYTES));
    leftover = leftover.subarray(FRAME_BYTES);
  }
});

ff.on('close', () => {
  ffDone = true;
});

// Feed frames in real-time-ish pacing (15ms per frame -> ~2x realtime, gentle for SDK)
while (!ffDone || queue.length > 0) {
  if (queue.length > 0) {
    const frame = queue.shift();
    const tsUs = baseTsUs + Math.round((frameIdx * 1_000_000) / FPS);
    sdk.sendFrame(frame, WIDTH, HEIGHT, WIDTH * 3, PixelFormat.kRGB, tsUs);
    frameIdx += 1;
    await new Promise((r) => setTimeout(r, 18));
  } else {
    await new Promise((r) => setTimeout(r, 20));
  }
}

await new Promise((r) => setTimeout(r, 2000));
await sdk.stopAsync();
await sdk.destroy();

console.log(
  `[smoke] Done! frames=${frameIdx} packets=${samples.length} | ` +
  `breathing=${sawBreathing} pulse=${sawPulse} hrv=${sawHrv} face=${sawFace} | validations=${JSON.stringify(validationCounts)}`
);

if (outTracePath && samples.length > 0 && (sawBreathing || sawPulse)) {
  const firstActiveIdx = samples.findIndex((x) => x.breathingRate != null && x.pulseRate != null);
  const trimmed = firstActiveIdx > 0 ? samples.slice(firstActiveIdx) : samples;
  fs.mkdirSync(path.dirname(path.resolve(outTracePath)), { recursive: true });
  fs.writeFileSync(
    path.resolve(outTracePath),
    JSON.stringify({
      sdkVersion: SmartSpectraSDK.version,
      platform: `${process.platform}-${process.arch}`,
      recordedAt: new Date().toISOString(),
      source: 'recorded-smartspectra-v3.5.0',
      framesProcessed: frameIdx,
      totalPackets: samples.length,
      samples: trimmed,
    }, null, 2)
  );
  console.log(`[smoke] Saved ${trimmed.length} active REAL SmartSpectra v3.5.0 packets (trimmed ${Math.max(0, firstActiveIdx)} warmup) to ${outTracePath}`);
}

if (!sawBreathing && !sawPulse) {
  console.error('FAIL: No breathing or pulse metrics produced.');
  process.exit(1);
}
console.log('PASS: Verified live @smartspectra/node-sdk v3.5.0 metrics!');
