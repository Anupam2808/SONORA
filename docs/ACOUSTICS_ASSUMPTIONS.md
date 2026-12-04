# SONORA — Acoustic Equations, Assumptions & Engineering Limitations

SONORA strictly distinguishes between **analytical predictions**, **geometric acoustic simulations**, **physically simulated audio**, and **uncalibrated real-world browser measurements**.

## 1. Atmospheric Sound Propagation
- **Speed of Sound**: Calculated dynamically from temperature $T$ (°C), relative humidity $RH$ (%), and atmospheric pressure $p$ (kPa) using a dry-air thermodynamic model adjusted for water vapor mole fraction $x_v$:
  $$c = 331.3 \sqrt{\frac{T + 273.15}{273.15}} \cdot (1 + 0.16\,x_v)$$
- **Air Absorption**: Computed per ISO 9613-1 using oxygen and nitrogen vibrational relaxation frequencies as a function of $f, T, RH, p$.
- **Free-Field Spreading**: Spherical point-source spreading follows $\text{SPL}(r) = \text{SPL}_{1\text{m}} - 20\log_{10}(r) - \alpha_{\text{air}}(f)r$. In enclosed spaces, the steady-state diffuse reverberant field is summed energetically using the room constant $R = S\bar{\alpha}/(1-\bar{\alpha})$.

## 2. Reverberation Time (Sabine & Eyring)
- **Sabine Equation**: $RT_{60}(f) = \frac{24 \ln(10)}{c} \frac{V}{A(f) + 4m(f)V}$, where $A(f) = \sum S_i \alpha_i(f)$.
- **Eyring Equation**: $RT_{60}(f) = \frac{24 \ln(10)}{c} \frac{V}{-S \ln(1 - \bar{\alpha}(f)) + 4m(f)V}$.
- **Limitations**: Both assume a spatially uniform diffuse sound field. Rooms with highly localized absorption (e.g., absorptive ceiling over concrete floor), focusing curved walls, or coupled sub-volumes (L-shaped halls) can exhibit non-exponential decay and flutter echoes not captured by Sabine/Eyring.

## 3. Room Modes & Standing Waves
- **Rectangular Modal Solution**:
  $$f_{n_x,n_y,n_z} = \frac{c}{2}\sqrt{\left(\frac{n_x}{L_x}\right)^2 + \left(\frac{n_y}{L_y}\right)^2 + \left(\frac{n_z}{L_z}\right)^2}$$
- **Non-Rectangular Rooms**: L-shaped, circular, and irregular polygons are evaluated using their equivalent bounding-box dimensions and explicitly labeled as `bounding_box_modal_approximation`. Exact modal solutions for arbitrary shapes require Finite Element (FEM) or Boundary Element (BEM) solvers.

## 4. Reflection Paths, Diffraction & RIR Convolution
- **Image Source Method (ISM)**: Traces exact specular reflections (1st and 2nd order) against planar wall, floor, and ceiling surfaces, weighted by angle-dependent speaker directivity, microphone polar pickup, surface absorption, and scattering loss.
- **Diffraction**: Direct-path occlusion by structural obstacles (pillars, stages, balconies) uses a simplified single-edge Maekawa Fresnel path-difference approximation.
- **Room Impulse Response (RIR)**: Generated via `pyroomacoustics` hybrid ISM + stochastic ray tracing using octave-band material absorption. Schroeder backward integration derives EDT, T20, and T30 from the synthesized RIR.

## 5. Speaker Directivity, Microphone Polar Patterns & Feedback Risk
- **Directivity**: Uses a simplified frequency-dependent coverage-cone attenuation model unless measured GLL/CLF polar balloons are supplied.
- **Microphones**: Models first-order gradient polar patterns $G(\theta) = |(1-B) + B\cos\theta|$ plus a simplified low-frequency proximity-effect approximation under $0.6\text{ m}$.
- **Feedback Risk**: Estimates acoustic loop coupling magnitude from direct + reverberant transfer and transducer EQ/gains. Exact howling frequencies depend on unmodeled electro-acoustic phase response and amplifier headroom.

## 6. Real-World Browser Microphone Measurements
- Browser `getUserMedia` captures are **uncalibrated** for absolute dB SPL.
- Operating-system audio drivers (AGC, echo cancellation, noise suppression) and uncalibrated transducer responses can distort measured frequency response and decay curves. Always verify critical spaces with a calibrated Class 1/2 SPL meter and external audio interface.

## 7. Live Acoustic Auditioning & Partitioned FFT Convolution
- **Real-Time Partitioned Convolution**: The `sonora-partitioned-convolver` AudioWorklet runs a 128-sample block / 256-point radix-2 overlap-save uniformly partitioned FFT convolver (`MAX_PARTITIONS = 1500`, up to ~4.35 s at 44.1 kHz).
- **Double-Buffered Crossfading**: Impulse responses load into an inactive spectral bank (`Bank A` / `Bank B`) and crossfade over 64 ms using an equal-power $\sin/\cos$ fade to eliminate clicks during live speaker/material edits.
- **Multi-Speaker & Panel Integration**: Enabled speakers are superposed at the active listening microphone with individual propagation delays, off-axis directivity, and transducer EQ shaping. Participating acoustic objects (panels, bass traps, curtains, seating) augment boundary octave-band absorption on an area-weighted basis.
- **Adaptive Quality & Worker Fallback**:
  - `FAST`: 1st-order ISM + 3-band Eyring exponential tail synthesized off-thread in the Web Worker (~10–25 ms).
  - `BALANCED` / `ACCURATE` / `HIGH QUALITY`: Computed asynchronously by the Python Pyroomacoustics engine (`/api/simulate/rir/live`) with LRU caching and automatic fallback to the Web Worker if the backend is unavailable.
- **Loudness Compensation & Clipping Protection**: RMS energy normalization ($\text{gain} = \text{clamp}(1.35 / \sqrt{\sum h[n]^2},\, 0.15,\, 3.5)$) keeps A/B comparisons loudness-matched, followed by a soft-knee `tanh` safety limiter at `0.985` peak.

