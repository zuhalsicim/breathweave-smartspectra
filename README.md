# BREATHWEAVE — Hands-Free Biometric Glassblowing Studio

> **Built for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09)**
> Eligible for **Best Overall Human-Sensing App**, **Best Game or Interactive Experience**, and **Best Accessibility or Wellbeing Use**.

**BREATHWEAVE** turns a standard webcam into a **zero-hand Venetian Murano glassblowing studio and breath-coherence sanctuary** powered natively on-device by **`@smartspectra/node-sdk` v3.5.0**.

Instead of reducing physiology to static numbers, BreathWeave maps **four live SmartSpectra signal families simultaneously** onto a 60fps procedural rotational glass crucible:

| Live SmartSpectra v3.5.0 Signal | Protobuf Field (`@smartspectra/node-sdk/messages`) | Real-Time Effect in BreathWeave |
|---|---|---|
| **Chest vs. Abdomen Breathing Traces** | `breathing.upperTrace`, `breathing.lowerTrace`, `breathing.rate` | Inhaling gathers molten plasma up the blowpipe; steady exhaling inflates and sculpts the glowing vessel toward golden filigree targets. Higher abdominal-to-chest RMS ratio shifts the glass shader from **crackling amber (shallow chest)** to **crystalline emerald-cyan (deep diaphragmatic coherence)**. |
| **Cardio Pulse & Arterial Waveform** | `cardio.pulseRate`, `cardio.arterialPressureTrace`, `cardio.hrv` (`rmssd`, `sdnn`, `baevsky`) | Arterial pressure waves ripple concentric rotational lathe rings across the molten glass, synchronize optional WebAudio pentatonic glass-harp chimes to live BPM, and inform annealing steadiness. |
| **Hands-Free Blink Accessibility Switch** | `face.blinking` (`IDetectionStatus`) | A deliberate **double-blink** within 1.6s (with 2.2s refractory cooldown and visual ring feedback) triggers **Anneal & Cut** — letting people with upper-limb motor impairments or RSI craft, score, and export glasswork with zero keyboard or mouse input. |
| **Expression & Voice Resonance** | `face.expression` (`ExpressionType.HAPPY`), `face.talking` | Smiling applies an iridescent **Prism Glaze** shimmer; humming or speaking sends acoustic flute ripples along the vessel wall. |

---

## Architecture

```mermaid
flowchart LR
    CAM["Webcam (useCamera) / Browser WebRTC (useCustomInput) / MP4 (useFile)"] --> SDK["@smartspectra/node-sdk v3.5.0<br/>On-Device C++/koffi Pipeline<br/>enableTelemetry: false (default)"]
    SDK -->|TLS API Key Gating Only| PRESAGE["Presage Auth & Credits Gate"]
    SDK -->|Decoded protobuf IMetrics| ENG["BioSignalProcessor<br/>Chest vs Abdomen RMS · Double-Blink Debouncer"]
    ENG -->|Local WebSocket /ws| UI["React 19 + 60fps Murano Crucible Canvas<br/>Kiln Challenge · Motor-Access Sanctuary · WCAG AAA"]
```

---

## Quickstart (Run Locally with Live SmartSpectra SDK v3.5.0)

### Prerequisites
- **Node.js >= 20** (Windows x64, macOS Apple Silicon, Linux x64/ARM64 — `@smartspectra/node-sdk@3.5.0` bundles the prebuilt native runtime via `koffi`, with zero C++ compilation needed).
- A free Presage SmartSpectra API key from [physiology.presagetech.com](https://physiology.presagetech.com/auth/register).

### 1. Build the Frontend & Install the Native SmartSpectra Bridge
```bash
cd web
npm install
npm run build

cd ../server
npm install
```

### 2. Start BreathWeave Locally
```bash
# PowerShell (Windows):
$env:SMARTSPECTRA_API_KEY="YOUR_PRESAGE_API_KEY"
npm start

# macOS / Linux:
export SMARTSPECTRA_API_KEY="YOUR_PRESAGE_API_KEY"
npm start
```
Open **`http://127.0.0.1:8788`**, review the **Camera Consent & Privacy Disclosure**, tick consent, and click **Consent & Enter Crucible**.

### 3. Run Automated Unit Tests & Headless SmartSpectra Video Smoke Test
```bash
cd server
npm test                                               # Protobuf + diaphragmatic + double-blink unit tests
node tests/smartspectra-smoke.mjs path/to/face.mp4     # Full headless useFile() SmartSpectra v3.5.0 run
```

---

## Consent, Privacy & Data Handling

- **Explicit Opt-In Consent Gate**: No camera stream or SmartSpectra pipeline starts until the user explicitly confirms camera consent in the startup modal.
- **On-Device Computation Only**: All frame analysis and physiological signal extraction run locally inside `@smartspectra/node-sdk`. Zero raw video frames are saved to disk or transmitted off-device.
- **Presage Authentication Gating**: Live sessions connect over TLS solely to Presage to validate the API key and credit quota.
- **SDK Telemetry Opt-Out by Default**: BreathWeave passes `enableTelemetry: false` to `SmartSpectraSDK` by default (matching [Presage SDK Telemetry & Privacy](https://smartspectra.presagetech.com/docs/telemetry-and-privacy)). Users may explicitly opt in via the consent modal; if opted in, Presage receives aggregate session summaries and device readiness diagnostics (no raw frames or vitals, authenticated to the API key).
- **Zero External AI & 1-Click Session Wipe**: No third-party LLM/analytics SDKs are used. Clicking **Stop & Wipe RAM** halts capture, calls `sdk.stopAsync()` + `sdk.destroy()`, and clears all in-memory signal buffers immediately.
- **Non-Medical Disclaimer**: BreathWeave is an interactive art, game, and general wellness/accessibility experience only. SmartSpectra SDK metrics are not FDA-cleared and must never be used for medical diagnosis, treatment, or clinical decision-making.

---

## License

MIT License — see [LICENSE](LICENSE).
