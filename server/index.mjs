/**
 * BreathWeave Local SmartSpectra v3.5.0 Server
 *
 * Bridges the native @smartspectra/node-sdk@3.5.0 C++/koffi runtime to the
 * BreathWeave React Studio over HTTP + WebSocket on 127.0.0.1:8788.
 *
 * Privacy-first defaults:
 *  - Never activates camera or SDK until explicit user consent is sent.
 *  - Defaults enableTelemetry: false (honoring SmartSpectra SDK opt-out).
 *  - Zero raw video frames persisted or transmitted off-device.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';
import {
  SmartSpectraSDK,
  CameraSelection,
  ProcessingStatus,
  PixelFormat,
  SmartSpectraLogLevel,
  breathingMetrics,
  cardioMetrics,
  faceMetrics,
} from '@smartspectra/node-sdk';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import { BioSignalProcessor, VALIDATION_LABELS } from './signalEngine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../web/dist');
const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const PORT = Number(process.env.PORT || 8788);
const HOST = process.env.HOST || '127.0.0.1';

const STATUS_NAMES = Object.fromEntries(
  Object.entries(ProcessingStatus).map(([k, v]) => [v, k.replace(/^k/, '')])
);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

let activeSdk = null;
let activeFfmpeg = null;
let activeFileTimer = null;
let activeSource = 'idle';
let consentGranted = false;
let telemetryOptIn = false;
let recordingTrace = [];
let isRecording = false;
let customFrameSeq = 0;
let customFrameStartUs = 0;
const processor = new BioSignalProcessor();

function getApiKey(overrideKey) {
  return (overrideKey || process.env.SMARTSPECTRA_API_KEY || '').trim();
}

function broadcast(wss, payload) {
  const raw = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(raw);
  }
}

async function stopActiveSdk(wss, wipeBuffers = false) {
  if (activeFileTimer) {
    clearInterval(activeFileTimer);
    activeFileTimer = null;
  }
  if (activeFfmpeg) {
    try { activeFfmpeg.kill('SIGKILL'); } catch {}
    activeFfmpeg = null;
  }
  if (activeSdk) {
    const sdkRef = activeSdk;
    activeSdk = null;
    try {
      await sdkRef.stopAsync();
    } catch {
      try { sdkRef.stop(); } catch {}
    }
    try {
      await sdkRef.destroy();
    } catch {}
  }
  activeSource = 'idle';
  if (wipeBuffers) {
    processor.reset();
    recordingTrace = [];
    consentGranted = false;
  }
  if (wss) {
    broadcast(wss, {
      type: 'status',
      processingStatus: 'Idle',
      source: activeSource,
      consentGranted,
      telemetryOptIn,
      wiped: wipeBuffers,
    });
  }
}

async function startSdkSession(wss, opts = {}) {
  const apiKey = getApiKey(opts.apiKey);
  if (!opts.consent) {
    throw new Error('Explicit user camera consent is required before starting SmartSpectra.');
  }
  if (!apiKey) {
    throw new Error('Missing SMARTSPECTRA_API_KEY. Set env var or enter key in the Consent & SDK drawer.');
  }

  await stopActiveSdk(wss, false);
  processor.reset();
  consentGranted = true;
  telemetryOptIn = Boolean(opts.enableTelemetry);
  isRecording = Boolean(opts.recordTrace);
  recordingTrace = [];
  customFrameSeq = 0;
  customFrameStartUs = Date.now() * 1000;

  const requestedMetrics = [
    ...breathingMetrics,
    ...(opts.enableCardio !== false ? cardioMetrics : []),
    ...(opts.enableFace !== false ? faceMetrics : []),
  ];

  const sdk = new SmartSpectraSDK({
    apiKey,
    requestedMetrics,
    enableTelemetry: telemetryOptIn,
    logLevel: SmartSpectraLogLevel.kWarning,
  });

  sdk.on('processingStatus', (statusCode) => {
    broadcast(wss, {
      type: 'status',
      processingStatus: STATUS_NAMES[statusCode] || String(statusCode),
      source: activeSource,
      consentGranted,
      telemetryOptIn,
      sdkVersion: SmartSpectraSDK.version,
    });
  });

  sdk.on('validationStatus', (code, timestampUs, hint) => {
    const meta = VALIDATION_LABELS[code] || { code: `Code_${code}`, ok: false, guidance: hint || 'Adjust framing' };
    broadcast(wss, {
      type: 'validation',
      code,
      label: meta.code,
      ok: meta.ok,
      guidance: hint || meta.guidance,
      timestampUs: Number(timestampUs),
    });
  });

  sdk.on('error', (code, message, retryable) => {
    broadcast(wss, {
      type: 'sdk_error',
      code,
      message,
      retryable: Boolean(retryable),
    });
  });

  sdk.on('metrics', (buf, timestampUs) => {
    const decoded = decodeMetrics(buf);
    const snapshot = processor.ingest(decoded, Number(timestampUs), activeSource);
    if (isRecording && recordingTrace.length < 3600) {
      recordingTrace.push(snapshot);
    }
    broadcast(wss, {
      type: 'metrics',
      data: snapshot,
    });
  });

  const mode = opts.mode || 'camera';
  let fileFeedPath = null;
  if (mode === 'file') {
    const videoPath = path.resolve(opts.videoPath || '');
    if (!fs.existsSync(videoPath)) {
      await sdk.destroy();
      throw new Error(`Video file not found: ${videoPath}`);
    }
    activeSource = 'smartspectra-live-file';
    // Use official useCustomInput() + ffmpeg RGB24 decode so local MP4/WebM files
    // work identically on Windows (including paths with spaces), macOS, and Linux.
    sdk.useCustomInput();
    fileFeedPath = videoPath;
  } else if (mode === 'webrtc') {
    activeSource = 'smartspectra-custom-webrtc';
    sdk.useCustomInput();
  } else {
    activeSource = 'smartspectra-live-camera';
    const sel = opts.cameraId ? CameraSelection.byId(opts.cameraId) : CameraSelection.default;
    sdk.useCamera(sel, { width: 1280, height: 720, fps: 30 });
  }

  activeSdk = sdk;
  sdk.start();

  if (fileFeedPath) {
    const W = 640;
    const H = 480;
    const FPS = 30;
    const FRAME_BYTES = W * H * 3;
    const intervalMs = Math.max(15, Number(opts.interframeDelayMs ?? 33));
    const ff = spawn('ffmpeg', [
      '-loglevel', 'error',
      '-stream_loop', '-1',
      '-i', fileFeedPath,
      '-vf', `fps=${FPS},scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`,
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      'pipe:1',
    ]);
    activeFfmpeg = ff;
    let leftover = Buffer.alloc(0);
    const frameQueue = [];
    let frameIdx = 0;
    const baseTsUs = Date.now() * 1000;

    ff.stdout.on('data', (chunk) => {
      leftover = Buffer.concat([leftover, chunk]);
      while (leftover.length >= FRAME_BYTES) {
        frameQueue.push(leftover.subarray(0, FRAME_BYTES));
        leftover = leftover.subarray(FRAME_BYTES);
      }
      if (frameQueue.length >= 60) {
        ff.stdout.pause();
      }
    });

    activeFileTimer = setInterval(() => {
      if (!activeSdk || activeSdk !== sdk) return;
      if (frameQueue.length === 0) return;
      const rgb = frameQueue.shift();
      if (frameQueue.length < 30 && ff.stdout && !ff.stdout.destroyed) {
        ff.stdout.resume();
      }
      const tsUs = baseTsUs + Math.round((frameIdx * 1_000_000) / FPS);
      frameIdx += 1;
      try {
        sdk.sendFrame(rgb, W, H, W * 3, PixelFormat.kRGB, tsUs);
      } catch {}
    }, intervalMs);
  }

  return {
    started: true,
    mode,
    source: activeSource,
    sdkVersion: SmartSpectraSDK.version,
    enableTelemetry: telemetryOptIn,
    requestedMetricsCount: requestedMetrics.length,
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error('Payload too large'));
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    return res.end();
  }

  const url = new URL(req.url || '/', `http://${req.headers.host}`);

  if (url.pathname === '/api/health') {
    let cameras = [];
    try { cameras = SmartSpectraSDK.availableCameras(); } catch {}
    return sendJson(res, 200, {
      ok: true,
      sdkVersion: SmartSpectraSDK.version,
      platform: `${process.platform}-${process.arch}`,
      hasEnvApiKey: Boolean(process.env.SMARTSPECTRA_API_KEY),
      cameras,
      activeSource,
      consentGranted,
      telemetryOptIn,
      recordedSamples: recordingTrace.length,
    });
  }

  if (url.pathname === '/api/readiness' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const apiKey = getApiKey(body.apiKey);
      if (!apiKey) return sendJson(res, 400, { error: 'API key required for SmartSpectra device readiness check.' });
      const tempSdk = new SmartSpectraSDK({
        apiKey,
        requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
        enableTelemetry: Boolean(body.enableTelemetry),
      });
      const result = await tempSdk.checkDeviceReadiness();
      await tempSdk.destroy();
      return sendJson(res, 200, { ok: true, readiness: result });
    } catch (e) {
      return sendJson(res, 500, { error: String(e.message || e), code: e.code ?? null });
    }
  }

  if (url.pathname === '/api/session/start' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const info = await startSdkSession(wss, body);
      return sendJson(res, 200, info);
    } catch (e) {
      return sendJson(res, 400, { error: String(e.message || e), code: e.code ?? null });
    }
  }

  if (url.pathname === '/api/session/stop' && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => ({}));
    await stopActiveSdk(wss, Boolean(body.wipe));
    return sendJson(res, 200, { stopped: true, wiped: Boolean(body.wipe) });
  }

  if (url.pathname === '/api/trace/export' && req.method === 'GET') {
    return sendJson(res, 200, {
      sdkVersion: SmartSpectraSDK.version,
      platform: `${process.platform}-${process.arch}`,
      recordedAt: new Date().toISOString(),
      samples: recordingTrace,
    });
  }

  // Static built React studio fallback
  let filePath = path.join(DIST_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }
  if (fs.existsSync(filePath)) {
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    return fs.createReadStream(filePath).pipe(res);
  }
  return sendJson(res, 404, { error: 'Frontend not built yet. Run npm run build in web/.' });
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({
    type: 'hello',
    sdkVersion: SmartSpectraSDK.version,
    platform: `${process.platform}-${process.arch}`,
    activeSource,
    consentGranted,
    telemetryOptIn,
  }));

  ws.on('message', (data, isBinary) => {
    // Binary frame format for WebRTC browser camera -> SmartSpectra useCustomInput():
    // [uint16 width][uint16 height][RGB24 bytes...]
    if (isBinary && activeSdk && activeSource === 'smartspectra-custom-webrtc') {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (buf.length < 8) return;
      const width = buf.readUInt16LE(0);
      const height = buf.readUInt16LE(2);
      const rgb = buf.subarray(4);
      const stride = width * 3;
      if (rgb.length < stride * height) return;
      customFrameSeq += 1;
      const tsUs = customFrameStartUs + customFrameSeq * 33333;
      try {
        activeSdk.sendFrame(rgb, width, height, stride, PixelFormat.kRGB, tsUs);
      } catch {}
    }
  });
});

process.on('SIGINT', async () => {
  await stopActiveSdk(wss, true);
  process.exit(0);
});

server.listen(PORT, HOST, () => {
  console.log(`[BreathWeave] SmartSpectra v${SmartSpectraSDK.version} bridge listening at http://${HOST}:${PORT}`);
});
