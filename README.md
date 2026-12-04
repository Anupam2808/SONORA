# SONORA — Interactive Acoustic Engineering & Audio Simulation Studio

> **Design Spaces. Shape Sound. Understand Acoustics.**

SONORA is a full-stack, browser-based acoustic engineering platform combining:
- **2D Floor-Plan & 3D Architectural Room Editor** (React Three Fiber, Three.js, SVG floor plan)
- **Physical Room Acoustics Engine** (Python, FastAPI, NumPy, SciPy, Pyroomacoustics)
- **Web Audio & AudioWorklet DSP Laboratory** (EQ, Noise Gate, Compressor, Algorithmic Reverb, Delay, Limiter, Saturation, Chorus/Flanger, De-Esser, synchronized A/B comparison)
- **Room + DSP Convolution Auditioning** (hear real speech/audio inside simulated rooms)
- **Real-World Microphone Measurement Lab** (live FFT/RMS/Peak, test signal generator, Farina exponential sweep deconvolution)
- **Natural-Language Room Generator & Multi-Candidate Acoustic Optimizer**

---

## Project Structure

```
SOUND ENG/
├── backend/
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py              # FastAPI server
│   │   ├── db.py                # SQLite / SQLAlchemy persistence & revision history
│   │   ├── models/              # Unified Pydantic schemas, materials, 12 room presets
│   │   ├── acoustics/           # Atmosphere, geometry, RT60, modes, propagation, RIR, measurement, generator
│   │   └── api/                 # REST endpoints
│   └── tests/                   # Physics & API automated tests (pytest)
├── frontend/
│   ├── package.json
│   └── src/
│       ├── api/                 # Typed API client with cancellation
│       ├── audio/               # Web Audio + AudioWorklet DSP & room testing engines
│       ├── components/          # TopNav, AssetLibrary, 2D/3D Viewports, Inspector, AnalysisLab, Modals
│       ├── store/               # Zustand state store with Undo/Redo
│       └── workers/             # Web Worker for fast SPL previews
└── docs/
    └── ACOUSTICS_ASSUMPTIONS.md # Documented equations, approximations, and limitations
```

---

## Installation & Running Locally

### 1. Backend (FastAPI + Pyroomacoustics)

```bash
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

### 2. Frontend (React + Vite + Three.js)

```bash
cd frontend
npm install
npm run dev
```

Open **http://127.0.0.1:5173** in your browser. Vite proxies `/api/*` requests directly to `http://127.0.0.1:8000`.

### 3. Running Automated Tests

Backend physics & API tests:
```bash
cd backend
python -m pytest -v tests/
```

Frontend DSP & unit tests:
```bash
cd frontend
npm test
```

### 4. Production Build

```bash
cd frontend
npm run build
```

Serve `frontend/dist/` behind Nginx or a static file server proxying `/api` to `uvicorn app.main:app --host 0.0.0.0 --port 8000`.
