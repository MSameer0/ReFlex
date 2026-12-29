// ff-wrapped.js — Interactive Spotify Wrapped-style story experience for ReFlex
// Depends on: ff-wrapped-stats.js (window.FFWrappedStats)
(function () {
    'use strict';

    const SLIDE_COUNT = 8;
    const SLIDE_DURATION_MS = 13000;
    const _ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, ch => _ESC_MAP[ch]);

    const _attCache = new Map();
    const ATT_CACHE_TTL_MS = 5 * 60 * 1000;

    // ── Inline SVG Icon Library (consistent 2px stroke, zero emoji icons) ──
    const ICONS = {
        close: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>`,
        play: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>`,
        pause: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`,
        soundOn: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
        soundOff: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
        download: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
        copy: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
        check: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
        replay: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>`,
        arrowRight: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>`,
        arrowLeft: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>`
    };

    // ── Persistent 3D Dimensional Background Worlds (morphs across slides) ──
    function buildDimensionalBgStage() {
        return `<div class="ff-wr-bg-stage" aria-hidden="true">
            <div class="ff-wr-bg-wash"></div>
            <div class="ff-wr-bg-grain"></div>
            <div class="ff-wr-bg-worlds">
                <div class="ff-wr-world" data-world="0">
                    <div class="ff-wr-horizon-glow"></div>
                    <div class="ff-wr-grid-floor-wrap"><div class="ff-wr-grid-floor"></div></div>
                    <div class="ff-wr-depth-slab ff-wr-w0-slab-a"></div>
                    <div class="ff-wr-depth-slab ff-wr-w0-slab-b"></div>
                </div>
                <div class="ff-wr-world" data-world="1">
                    <div class="ff-wr-iso-grid"></div>
                    <div class="ff-wr-iso-ribbon ff-wr-w1-rib-a"></div>
                    <div class="ff-wr-iso-ribbon ff-wr-w1-rib-b"></div>
                    <div class="ff-wr-iso-ribbon ff-wr-w1-rib-c"></div>
                </div>
                <div class="ff-wr-world" data-world="2">
                    <svg class="ff-wr-wave-plane ff-wr-wave-back" viewBox="0 0 600 220" preserveAspectRatio="none"><path d="M0 120 Q150 40 300 120 T600 120 L600 220 L0 220 Z" fill="currentColor"/></svg>
                    <svg class="ff-wr-wave-plane ff-wr-wave-mid" viewBox="0 0 600 220" preserveAspectRatio="none"><path d="M0 138 Q150 72 300 138 T600 138 L600 220 L0 220 Z" fill="currentColor"/></svg>
                    <svg class="ff-wr-wave-plane ff-wr-wave-front" viewBox="0 0 600 220" preserveAspectRatio="none"><path d="M0 156 Q150 100 300 156 T600 156 L600 220 L0 220 Z" fill="currentColor"/></svg>
                    <div class="ff-wr-depth-grid-back"></div>
                </div>
                <div class="ff-wr-world" data-world="3">
                    <div class="ff-wr-tunnel-wrap">
                        <span class="ff-wr-tunnel-ring ff-wr-tr-1"></span>
                        <span class="ff-wr-tunnel-ring ff-wr-tr-2"></span>
                        <span class="ff-wr-tunnel-ring ff-wr-tr-3"></span>
                        <span class="ff-wr-tunnel-ring ff-wr-tr-4"></span>
                    </div>
                </div>
                <div class="ff-wr-world" data-world="4">
                    <div class="ff-wr-chevron-wrap">
                        <span class="ff-wr-chevron ff-wr-chev-a"></span>
                        <span class="ff-wr-chevron ff-wr-chev-b"></span>
                        <span class="ff-wr-chevron ff-wr-chev-c"></span>
                    </div>
                </div>
                <div class="ff-wr-world" data-world="5">
                    <div class="ff-wr-monolith ff-wr-mono-1"></div>
                    <div class="ff-wr-monolith ff-wr-mono-2"></div>
                    <div class="ff-wr-monolith ff-wr-mono-3"></div>
                    <div class="ff-wr-monolith ff-wr-mono-4"></div>
                </div>
                <div class="ff-wr-world" data-world="6">
                    <div class="ff-wr-cage-wrap">
                        <span class="ff-wr-cage-ring ff-wr-cg-1"></span>
                        <span class="ff-wr-cage-ring ff-wr-cg-2"></span>
                        <span class="ff-wr-cage-ring ff-wr-cg-3"></span>
                    </div>
                </div>
                <div class="ff-wr-world" data-world="7">
                    <div class="ff-wr-studio-cone"></div>
                    <div class="ff-wr-studio-floor"></div>
                </div>
            </div>
        </div>`;
    }

    // ── Bespoke Retro Geometric Persona Emblems (zero emojis) ──────────────
    function getPersonaEmblemSvg(type) {
        const inner = {
            crown: `<path d="M34 78L42 46L60 62L78 46L86 78Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/><line x1="34" y1="86" x2="86" y2="86" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/><circle cx="42" cy="42" r="4" fill="currentColor"/><circle cx="60" cy="56" r="4" fill="currentColor"/><circle cx="78" cy="42" r="4" fill="currentColor"/>`,
            bolt: `<polygon points="65,24 38,64 58,64 53,96 82,54 62,54" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/>`,
            balance: `<line x1="60" y1="28" x2="60" y2="88" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/><line x1="30" y1="44" x2="90" y2="44" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/><path d="M30 44L22 68H38L30 44Z" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"/><path d="M90 44L82 68H98L90 44Z" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"/><line x1="42" y1="88" x2="78" y2="88" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/>`,
            shield: `<path d="M60 24L88 35V60C88 77 75 89 60 96C45 89 32 77 32 60V35L60 24Z" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/><polyline points="48 60 56 68 74 50" fill="none" stroke="currentColor" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"/>`,
            target: `<circle cx="60" cy="60" r="30" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="60" cy="60" r="18" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="60" cy="60" r="7" fill="currentColor"/><line x1="60" y1="20" x2="60" y2="34" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><line x1="60" y1="86" x2="60" y2="100" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>`,
            blocks: `<rect x="30" y="56" width="24" height="32" rx="3" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="3"/><rect x="66" y="56" width="24" height="32" rx="3" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="3"/><rect x="48" y="30" width="24" height="26" rx="3" fill="currentColor" fill-opacity="0.32" stroke="currentColor" stroke-width="3"/>`,
            stairs: `<path d="M26 88H94V34H74V52H52V70H26Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/>`,
            compass: `<polygon points="60,24 72,60 60,96 48,60" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><polygon points="24,60 60,48 96,60 60,72" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><circle cx="60" cy="60" r="5" fill="currentColor"/>`
        }[type] || `<polygon points="60,24 72,60 60,96 48,60" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="3"/>`;

        return `<svg class="ff-wr-emblem-svg" viewBox="0 0 120 120" width="120" height="120" aria-hidden="true">
            <circle class="ff-wr-orbit-ring" cx="60" cy="60" r="53" fill="none" stroke="currentColor" stroke-opacity="0.38" stroke-width="1.8" stroke-dasharray="6 8"/>
            <g class="ff-wr-orbit-dot"><circle cx="60" cy="7" r="4.5" fill="currentColor"/></g>
            ${inner}
        </svg>`;
    }

    // ── Retro Animated Geometric Shape Overlays (Neutral Bauhaus / Arcade Geometry) ──
    function getSlideRetroDecor(slideIdx) {
        if (slideIdx === 0) {
            return `<div class="ff-wr-retro" aria-hidden="true">
                <svg class="ff-wr-geo ff-wr-geo-rings" viewBox="0 0 220 220"><circle cx="110" cy="110" r="98" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="14 10"/><circle cx="110" cy="110" r="72" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="110" cy="110" r="46" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="6 6"/></svg>
                <svg class="ff-wr-geo ff-wr-geo-star ff-wr-s1-star" viewBox="0 0 64 64"><path d="M32 2 L38 26 L62 32 L38 38 L32 62 L26 38 L2 32 L26 26 Z" fill="currentColor"/></svg>
                <svg class="ff-wr-geo ff-wr-geo-halfmoon" viewBox="0 0 100 50"><path d="M0 50 A50 50 0 0 1 100 50 Z" fill="currentColor"/></svg>
                <div class="ff-wr-pixel-steps ff-wr-s1-steps"><span></span><span></span><span></span><span></span></div>
            </div>`;
        }
        if (slideIdx === 1) {
            return `<div class="ff-wr-retro" aria-hidden="true">
                <div class="ff-wr-checker-strip"></div>
                <svg class="ff-wr-geo ff-wr-geo-diamond" viewBox="0 0 80 80"><rect x="18" y="18" width="44" height="44" fill="none" stroke="currentColor" stroke-width="3" transform="rotate(45 40 40)"/><rect x="28" y="28" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" transform="rotate(45 40 40)"/></svg>
                <svg class="ff-wr-geo ff-wr-geo-star ff-wr-s2-star" viewBox="0 0 48 48"><path d="M24 2 L28.5 19.5 L46 24 L28.5 28.5 L24 46 L19.5 28.5 L2 24 L19.5 19.5 Z" fill="currentColor"/></svg>
                <div class="ff-wr-pixel-steps ff-wr-s2-steps"><span></span><span></span><span></span><span></span><span></span></div>
            </div>`;
        }
        if (slideIdx === 2) {
            return `<div class="ff-wr-retro" aria-hidden="true">
                <svg class="ff-wr-geo ff-wr-geo-grid-dots" viewBox="0 0 120 120">${Array.from({ length: 16 }, (_, i) => `<circle cx="${16 + (i % 4) * 28}" cy="${16 + Math.floor(i / 4) * 28}" r="3.5" fill="currentColor"/>`).join('')}</svg>
                <svg class="ff-wr-geo ff-wr-geo-arc" viewBox="0 0 160 160"><path d="M20 140 A120 120 0 0 1 140 20" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="10 8"/></svg>
            </div>`;
        }
        if (slideIdx === 3) {
            return `<div class="ff-wr-retro" aria-hidden="true">
                <svg class="ff-wr-geo ff-wr-geo-concentric" viewBox="0 0 200 200"><circle cx="100" cy="100" r="90" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="100" cy="100" r="68" fill="none" stroke="currentColor" stroke-width="4" stroke-dasharray="18 14"/><circle cx="100" cy="100" r="46" fill="none" stroke="currentColor" stroke-width="2"/></svg>
                <svg class="ff-wr-geo ff-wr-geo-star ff-wr-s4-star" viewBox="0 0 56 56"><path d="M28 2 L33 23 L54 28 L33 33 L28 54 L23 33 L2 28 L23 23 Z" fill="currentColor"/></svg>
                <div class="ff-wr-stripe-band"></div>
            </div>`;
        }
        if (slideIdx === 4) {
            return `<div class="ff-wr-retro" aria-hidden="true">
                <svg class="ff-wr-geo ff-wr-geo-star ff-wr-s4-star" viewBox="0 0 56 56"><path d="M28 2 L33 23 L54 28 L33 33 L28 54 L23 33 L2 28 L23 23 Z" fill="currentColor"/></svg>
                <div class="ff-wr-pixel-steps ff-wr-s1-steps"><span></span><span></span><span></span><span></span></div>
            </div>`;
        }
        if (slideIdx === 5) {
            return `<div class="ff-wr-retro" aria-hidden="true">
                <div class="ff-wr-checker-strip ff-wr-checker-emerald"></div>
                <svg class="ff-wr-geo ff-wr-geo-diamond ff-wr-s5-diamond" viewBox="0 0 70 70"><rect x="16" y="16" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.5" transform="rotate(45 35 35)"/></svg>
            </div>`;
        }
        if (slideIdx === 6) {
            return `<div class="ff-wr-retro" aria-hidden="true">
                <svg class="ff-wr-geo ff-wr-geo-rings ff-wr-s6-rings" viewBox="0 0 260 260"><circle cx="130" cy="130" r="120" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="12 12"/><circle cx="130" cy="130" r="96" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
                <svg class="ff-wr-geo ff-wr-geo-star ff-wr-s6-star-a" viewBox="0 0 40 40"><path d="M20 2 L24 16 L38 20 L24 24 L20 38 L16 24 L2 20 L16 16 Z" fill="currentColor"/></svg>
                <svg class="ff-wr-geo ff-wr-geo-star ff-wr-s6-star-b" viewBox="0 0 32 32"><path d="M16 2 L19 13 L30 16 L19 19 L16 30 L13 19 L2 16 L13 13 Z" fill="currentColor"/></svg>
                <div class="ff-wr-pixel-steps ff-wr-s6-steps"><span></span><span></span><span></span></div>
            </div>`;
        }
        return '';
    }

    // ── Synthesized Web Audio Soundtrack & SFX Engine (zero external files) ──
    const WrappedAudio = (function () {
        let ctx = null;
        let master = null;
        let muted = false;
        const activeNodes = new Set();
        let motifTimer = null;

        // Distinct musical motifs (frequencies in Hz, duration, waveform) per slide
        const SLIDE_MOTIFS = [
            // Slide 1: Warm synthwave opening arpeggio (C maj9)
            { wave: 'triangle', filter: 1400, step: 0.14, notes: [261.63, 329.63, 392.0, 493.88, 587.33], bass: 130.81 },
            // Slide 2: Playful retro square blip run (F lydian)
            { wave: 'square', filter: 1100, step: 0.11, notes: [349.23, 440.0, 493.88, 523.25, 659.25], bass: 174.61 },
            // Slide 3: Rising triumphant fifths (G maj)
            { wave: 'triangle', filter: 1600, step: 0.13, notes: [293.66, 392.0, 493.88, 587.33, 783.99], bass: 146.83 },
            // Slide 4: Punchy brass-ish saw motif (D min -> F)
            { wave: 'sawtooth', filter: 980, step: 0.12, notes: [293.66, 349.23, 440.0, 523.25, 659.25], bass: 146.83 },
            // Slide 5: Plot Twist syncopated retro riff (F -> G -> A -> C)
            { wave: 'square', filter: 1050, step: 0.11, notes: [349.23, 392.0, 440.0, 523.25, 440.0], bass: 174.61 },
            // Slide 6: Steady emerald pulse (E min7)
            { wave: 'triangle', filter: 1300, step: 0.13, notes: [329.63, 392.0, 493.88, 587.33, 659.25], bass: 164.81 },
            // Slide 7: Heroic reveal fanfare (A min -> C -> E)
            { wave: 'sawtooth', filter: 1150, step: 0.15, notes: [220.0, 329.63, 440.0, 523.25, 659.25, 880.0], bass: 110.0 },
            // Slide 8: Chill outro chord pad (C maj7)
            { wave: 'sine', filter: 1800, step: 0.18, notes: [261.63, 329.63, 392.0, 493.88], bass: 130.81 }
        ];

        function ensureContext() {
            if (typeof window === 'undefined') return null;
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return null;
            if (!ctx) {
                try {
                    ctx = new Ctx();
                    master = ctx.createGain();
                    master.gain.value = muted ? 0 : 0.13;
                    master.connect(ctx.destination);
                } catch (e) {
                    return null;
                }
            }
            if (ctx.state === 'suspended' && !muted) {
                ctx.resume().catch(() => {});
            }
            return ctx;
        }

        function stopAll() {
            clearTimeout(motifTimer);
            motifTimer = null;
            activeNodes.forEach(n => {
                try { if (typeof n.stop === 'function') n.stop(); } catch (e) {}
                try { n.disconnect(); } catch (e) {}
            });
            activeNodes.clear();
        }

        function suspend() {
            stopAll();
            if (ctx && ctx.state === 'running') {
                ctx.suspend().catch(() => {});
            }
        }

        function playTone(freq, startAt, dur, wave, peakGain, filterFreq) {
            if (muted || !ctx || !master) return;
            try {
                const osc = ctx.createOscillator();
                const filt = ctx.createBiquadFilter();
                const gain = ctx.createGain();
                osc.type = wave || 'triangle';
                osc.frequency.setValueAtTime(freq, startAt);

                filt.type = 'lowpass';
                filt.frequency.setValueAtTime(filterFreq || 1400, startAt);

                gain.gain.setValueAtTime(0.0001, startAt);
                gain.gain.linearRampToValueAtTime(peakGain, startAt + 0.025);
                gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);

                osc.connect(filt);
                filt.connect(gain);
                gain.connect(master);
                osc.onended = () => {
                    activeNodes.delete(osc);
                    try { osc.disconnect(); } catch (e) {}
                    try { filt.disconnect(); } catch (e) {}
                    try { gain.disconnect(); } catch (e) {}
                };
                osc.start(startAt);
                osc.stop(startAt + dur + 0.03);
                activeNodes.add(osc);
            } catch (e) {}
        }

        function playSlide(slideIdx) {
            if (muted) return;
            const c = ensureContext();
            if (!c) return;
            stopAll();

            const m = SLIDE_MOTIFS[Math.max(0, Math.min(SLIDE_MOTIFS.length - 1, slideIdx))];
            const now = c.currentTime + 0.02;

            // Warm bass foundation
            playTone(m.bass, now, Math.max(0.9, m.notes.length * m.step + 0.5), 'triangle', 0.34, 480);

            // Ascending motif notes
            const noteGain = m.wave === 'square' ? 0.14 : (m.wave === 'sawtooth' ? 0.16 : 0.24);
            m.notes.forEach((freq, i) => {
                playTone(freq, now + i * m.step, 0.36 + (i === m.notes.length - 1 ? 0.55 : 0), m.wave, noteGain, m.filter);
            });

            // Subtle looping retro shimmer pulse after arrival (except share slide)
            if (slideIdx < SLIDE_COUNT - 1) {
                motifTimer = setTimeout(() => {
                    if (muted || !ctx || ctx.state !== 'running') return;
                    const t = ctx.currentTime + 0.02;
                    playTone(m.notes[0] * 2, t, 0.35, 'sine', 0.09, 1800);
                    playTone(m.notes[m.notes.length - 1], t + 0.18, 0.45, 'sine', 0.08, 1600);
                }, 2200);
            }
        }

        function playTap() {
            if (muted) return;
            const c = ensureContext();
            if (!c) return;
            const t = c.currentTime;
            playTone(620, t, 0.055, 'triangle', 0.16, 2000);
            playTone(880, t + 0.022, 0.045, 'sine', 0.1, 2400);
        }

        function playSuccess() {
            if (muted) return;
            const c = ensureContext();
            if (!c) return;
            const t = c.currentTime;
            playTone(523.25, t, 0.18, 'triangle', 0.24, 2200);
            playTone(659.25, t + 0.09, 0.22, 'triangle', 0.24, 2400);
            playTone(783.99, t + 0.18, 0.45, 'triangle', 0.28, 2600);
        }

        function playOngoing() {
            if (muted) return;
            const c = ensureContext();
            if (!c) return;
            stopAll();
            const t = c.currentTime + 0.03;
            // Calm, bittersweet twilight chord (A min9 descending gently)
            playTone(110.0, t, 1.5, 'triangle', 0.26, 520);
            playTone(329.63, t + 0.08, 0.9, 'sine', 0.18, 1200);
            playTone(293.66, t + 0.24, 0.95, 'sine', 0.16, 1100);
            playTone(246.94, t + 0.42, 1.2, 'triangle', 0.16, 980);
        }

        function setMuted(val) {
            muted = Boolean(val);
            if (master && ctx) {
                master.gain.setTargetAtTime(muted ? 0 : 0.13, ctx.currentTime, 0.03);
            }
            if (muted) {
                suspend();
            } else if (ctx && ctx.state === 'suspended') {
                ctx.resume().catch(() => {});
            }
        }

        function isMuted() {
            return muted;
        }

        function unlock() {
            ensureContext();
        }

        return { unlock, playSlide, playOngoing, playTap, playSuccess, stopAll, suspend, setMuted, isMuted };
    })();

    // ── Background Attendance Fetcher ──────────────────────────────────────
    async function fetchTextWithTimeout(url, options) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        try {
            const res = await fetch(url, { ...options, credentials: 'include', signal: controller.signal });
            if (!res || !res.ok) return { ok: false, html: '' };
            if (res.redirected && res.url && res.url.toLowerCase().includes('/login')) {
                return { ok: false, auth: true, html: '' };
            }
            const html = await res.text();
            if (/m-login|cf-turnstile|just a moment/i.test(html) && !/presence/i.test(html)) {
                return { ok: false, auth: true, html: '' };
            }
            return { ok: true, html };
        } catch (e) {
            return { ok: false, html: '' };
        } finally {
            clearTimeout(timer);
        }
    }

    async function fetchAttendanceForSemester(semName, studentId) {
        if (!semName || !window.FFWrappedStats) return null;
        const normKey = String(semName).toLowerCase().replace(/\s+/g, ' ').trim();
        const cacheKey = `${studentId || 'default'}::${normKey}`;
        const cached = _attCache.get(cacheKey);
        if (cached && (Date.now() - cached.ts) < ATT_CACHE_TTL_MS) {
            return cached.enrichment;
        }
        if (typeof window.ffDeriveSemIdFromName !== 'function') return null;
        const semId = window.ffDeriveSemIdFromName(semName);
        if (!semId) return null;

        try {
            const postUrl = 'https://flexstudent.nu.edu.pk/Student/StudentAttendance';
            const body = new URLSearchParams();
            body.append('SemId', String(semId));
            let res = await fetchTextWithTimeout(postUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: body.toString()
            });
            let parsed = res.ok ? window.FFWrappedStats.parseAttendanceHtml(res.html) : [];
            if ((!parsed || parsed.length === 0) && !res.auth) {
                const init = await fetchTextWithTimeout('https://flexstudent.nu.edu.pk/Student/Attendance', { method: 'GET' });
                if (init.ok && init.html) {
                    const mTok = init.html.match(/name=["']__RequestVerificationToken["'][^>]+value=["']([^"']+)["']/i);
                    const b2 = new URLSearchParams();
                    b2.append('SemId', String(semId));
                    if (mTok && mTok[1]) b2.append('__RequestVerificationToken', mTok[1]);
                    res = await fetchTextWithTimeout(postUrl, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: b2.toString()
                    });
                    if (res.ok) parsed = window.FFWrappedStats.parseAttendanceHtml(res.html);
                }
            }
            const enrichment = window.FFWrappedStats.computeAttendanceEnrichment(parsed);
            if (enrichment) {
                _attCache.set(cacheKey, { ts: Date.now(), enrichment });
            }
            return enrichment;
        } catch (e) {
            return null;
        }
    }

    // ── Canvas 1080×1920 Share Card Renderer (Zero Dependencies) ───────────
    const SHARE_THEMES = {
        navy: {
            label: 'Navy',
            bg: '#0B1324',
            panel: '#13203C',
            border: '#253960',
            ink: '#F5EFE2',
            muted: '#B8C5DF',
            accent: '#38BDF8',
            accentText: '#081224',
            geo: 'rgba(56, 189, 248, 0.16)'
        },
        acid: {
            label: 'Acid',
            bg: '#D9F99D',
            panel: '#C7EE84',
            border: '#84B83A',
            ink: '#0F172A',
            muted: '#2C4214',
            accent: '#0F172A',
            accentText: '#D9F99D',
            geo: 'rgba(15, 23, 42, 0.10)'
        },
        cream: {
            label: 'Cream',
            bg: '#FAF5EA',
            panel: '#EFE7D6',
            border: '#D5C7AD',
            ink: '#171E2E',
            muted: '#52596B',
            accent: '#E11D48',
            accentText: '#FFF7ED',
            geo: 'rgba(225, 29, 72, 0.12)'
        },
        receipt: {
            label: 'Receipt'
        }
    };

    function drawRoundRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r);
        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
    }

    function drawFittedText(ctx, text, x, y, maxWidth) {
        let str = String(text || '');
        if (ctx.measureText(str).width <= maxWidth) {
            ctx.fillText(str, x, y);
            return;
        }
        while (str.length > 3 && ctx.measureText(str + '…').width > maxWidth) {
            str = str.slice(0, -1);
        }
        ctx.fillText(str + '…', x, y);
    }

    function renderReceiptShareCard(canvas, stats, studentName) {
        const W = 1080;
        const H = 1920;
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');
        const isJourney = stats.mode === 'journey';
        const mono = "'Courier New', ui-monospace, Menlo, monospace";

        // Dark backing behind serrated thermal paper
        ctx.fillStyle = '#18181B';
        ctx.fillRect(0, 0, W, H);

        const padX = 86;
        const topY = 92;
        const botY = H - 92;
        const rw = W - padX * 2;
        const toothW = 28;
        const toothH = 18;

        // Serrated zig-zag thermal paper path
        ctx.beginPath();
        ctx.moveTo(padX, topY + toothH);
        for (let x = padX; x < padX + rw; x += toothW) {
            const nx = Math.min(padX + rw, x + toothW);
            ctx.lineTo((x + nx) / 2, topY);
            ctx.lineTo(nx, topY + toothH);
        }
        ctx.lineTo(padX + rw, botY - toothH);
        for (let x = padX + rw; x > padX; x -= toothW) {
            const nx = Math.max(padX, x - toothW);
            ctx.lineTo((x + nx) / 2, botY);
            ctx.lineTo(nx, botY - toothH);
        }
        ctx.closePath();
        ctx.fillStyle = '#F7F5EE';
        ctx.fill();

        const ink = '#1A1A1A';
        const muted = '#57534E';
        const L = padX + 64;
        const R = padX + rw - 64;
        const dash = (y) => {
            ctx.strokeStyle = '#A8A29E';
            ctx.lineWidth = 2.5;
            ctx.setLineDash([12, 9]);
            ctx.beginPath();
            ctx.moveTo(L, y);
            ctx.lineTo(R, y);
            ctx.stroke();
            ctx.setLineDash([]);
        };

        // Header
        ctx.fillStyle = ink;
        ctx.textAlign = 'center';
        ctx.font = `700 44px ${mono}`;
        ctx.fillText('*** REFLEX WRAPPED ***', W / 2, 212);
        ctx.font = `700 28px ${mono}`;
        ctx.fillStyle = muted;
        ctx.fillText('FAST-NUCES  •  FLEXSTUDENT', W / 2, 260);
        ctx.fillText(String(stats.spanLabel || stats.title).toUpperCase(), W / 2, 304);

        dash(348);

        ctx.textAlign = 'left';
        ctx.fillStyle = ink;
        ctx.font = `700 28px ${mono}`;
        drawFittedText(ctx, `STUDENT: ${String(studentName && studentName !== 'Student' ? studentName : 'FAST STUDENT').toUpperCase()}`, L, 404, R - L);
        ctx.fillStyle = muted;
        ctx.font = `600 24px ${mono}`;
        ctx.fillText(`MODE: ${isJourney ? 'FULL JOURNEY' : 'SEMESTER RECAP'}`, L, 448);

        dash(488);

        // Column Headers
        ctx.fillStyle = muted;
        ctx.font = `700 24px ${mono}`;
        ctx.fillText('QTY  COURSE', L, 538);
        ctx.textAlign = 'right';
        ctx.fillText('GRADE', R, 538);
        ctx.textAlign = 'left';

        let y = 600;
        const items = (stats.topCourses || []).slice(0, 5);
        if (items.length === 0) {
            ctx.fillStyle = ink;
            ctx.font = `700 30px ${mono}`;
            ctx.fillText('1x   SEMESTER IN PROGRESS', L, y);
            y += 64;
        } else {
            items.forEach((c) => {
                const label = `${c.crhrs}cr  ${c.code ? c.code + ' ' : ''}${c.name}`.toUpperCase();
                ctx.fillStyle = ink;
                ctx.font = `700 28px ${mono}`;
                drawFittedText(ctx, label, L, y, R - L - 110);
                ctx.textAlign = 'right';
                ctx.fillText(String(c.grade), R, y);
                ctx.textAlign = 'left';
                y += 60;
            });
        }

        // Repeat Redemption item line
        if (Array.isArray(stats.repeatRedemptions) && stats.repeatRedemptions.length > 0) {
            const red = stats.repeatRedemptions[0];
            y += 14;
            ctx.fillStyle = '#B45309';
            ctx.font = `700 26px ${mono}`;
            drawFittedText(ctx, `REDEEM ${red.code || red.name}: ${red.fromGrade} -> ${red.toGrade}`, L, y, R - L);
            y += 46;
        }

        dash(Math.max(y + 18, 920));
        y = Math.max(y + 72, 974);

        const row = (label, val, bold) => {
            ctx.fillStyle = bold ? ink : muted;
            ctx.font = `${bold ? '700' : '600'} ${bold ? 32 : 27}px ${mono}`;
            ctx.fillText(label, L, y);
            ctx.textAlign = 'right';
            ctx.fillStyle = ink;
            ctx.fillText(val, R, y);
            ctx.textAlign = 'left';
            y += bold ? 58 : 48;
        };

        row('CREDITS', String(isJourney ? stats.totalCredits : stats.semCredits), false);
        row('COURSES', String(stats.totalCourses), false);
        row(stats.aCount > 0 ? 'A+ / A COUNT' : 'TOP GRADE', stats.aCount > 0 ? String(stats.aCount) : (stats.topGrade || 'LIVE'), false);
        if (stats.attendance) {
            row('ATTENDANCE', `${stats.attendance.overallPct.toFixed(1)}%`, false);
        }
        if (stats.marks && stats.marks.beatClassAvgPct !== null) {
            row('BEAT CLASS AVG', `${stats.marks.beatClassAvgPct}%`, false);
        }

        y += 10;
        dash(y);
        y += 78;

        // Big Total GPA
        ctx.fillStyle = ink;
        ctx.font = `700 42px ${mono}`;
        ctx.fillText(isJourney ? 'TOTAL CGPA' : 'TOTAL SGPA', L, y);
        ctx.textAlign = 'right';
        ctx.font = `700 72px ${mono}`;
        const totalGpa = isJourney
            ? (stats.cgpa !== null ? stats.cgpa.toFixed(2) : '—')
            : (stats.sgpa !== null ? stats.sgpa.toFixed(2) : 'LIVE');
        ctx.fillText(totalGpa, R, y + 6);
        ctx.textAlign = 'left';
        y += 78;

        ctx.fillStyle = muted;
        ctx.font = `700 26px ${mono}`;
        drawFittedText(ctx, `ARCHETYPE: ${stats.persona.title.toUpperCase()}`, L, y, R - L);
        y += 46;
        dash(y);

        // Deterministic vector barcode at bottom
        const codeStr = `${stats.title}_${totalGpa}_${stats.totalCourses}`;
        let seed = 2166136261;
        for (let i = 0; i < codeStr.length; i++) {
            seed ^= codeStr.charCodeAt(i);
            seed = Math.imul(seed, 16777619);
        }
        const barStart = L + 34;
        const barEnd = R - 34;
        const barY = botY - 260;
        const barH = 128;
        ctx.fillStyle = ink;
        let bx = barStart;
        while (bx < barEnd) {
            seed = Math.imul(seed ^ (seed >>> 13), 1597334677);
            const w = ((seed >>> 0) % 4) * 3 + 3;
            const gap = ((seed >>> 4) % 3) * 3 + 3;
            if (bx + w <= barEnd) ctx.fillRect(bx, barY, w, barH);
            bx += w + gap;
        }

        ctx.textAlign = 'center';
        ctx.fillStyle = muted;
        ctx.font = `700 24px ${mono}`;
        ctx.fillText('THANK YOU FOR SURVIVING FAST', W / 2, botY - 94);
        ctx.fillText('flexstudent.nu.edu.pk', W / 2, botY - 58);
        ctx.textAlign = 'left';
    }

    function renderShareCardCanvas(canvas, stats, themeKey, studentName) {
        if (themeKey === 'receipt') {
            renderReceiptShareCard(canvas, stats, studentName);
            return;
        }
        const W = 1080;
        const H = 1920;
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');
        const t = SHARE_THEMES[themeKey] || SHARE_THEMES.navy;
        const isJourney = stats.mode === 'journey';
        const font = "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";

        // Background
        ctx.fillStyle = t.bg;
        ctx.fillRect(0, 0, W, H);

        // Retro neutral geometric motifs
        ctx.save();
        ctx.strokeStyle = t.geo;
        ctx.lineWidth = 5;
        ctx.beginPath(); ctx.arc(920, 260, 260, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(920, 260, 190, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = t.geo;
        for (let r = 0; r < 4; r++) {
            const bw = 42 + r * 32;
            ctx.fillRect(W - 56 - bw, 468 + r * 28, bw, 18);
        }
        // 4-point star
        ctx.save();
        ctx.translate(150, 310);
        ctx.beginPath();
        ctx.moveTo(0, -48); ctx.lineTo(12, -12); ctx.lineTo(48, 0); ctx.lineTo(12, 12);
        ctx.lineTo(0, 48); ctx.lineTo(-12, 12); ctx.lineTo(-48, 0); ctx.lineTo(-12, -12);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        ctx.restore();

        // Outer hairline frame
        ctx.strokeStyle = t.border;
        ctx.lineWidth = 3;
        drawRoundRect(ctx, 56, 56, W - 112, H - 112, 44);
        ctx.stroke();

        // Top Brand Pill
        ctx.fillStyle = t.accent;
        drawRoundRect(ctx, 110, 118, 350, 62, 31);
        ctx.fill();
        ctx.fillStyle = t.accentText;
        ctx.font = `700 24px ${font}`;
        ctx.fillText('REFLEX WRAPPED', 152, 158);

        // Scope Label
        ctx.fillStyle = t.muted;
        ctx.font = `600 28px ${font}`;
        ctx.textAlign = 'right';
        ctx.fillText(String(stats.spanLabel || stats.title).toUpperCase(), W - 110, 159);
        ctx.textAlign = 'left';

        // Student Greeting & Hero GPA
        const cleanStudent = studentName && studentName !== 'Student' ? studentName : 'FAST Student';
        ctx.fillStyle = t.muted;
        ctx.font = `500 38px ${font}`;
        drawFittedText(ctx, cleanStudent, 110, 290, W - 220);

        const gpaLabel = isJourney ? 'CGPA' : (stats.isPending ? 'STATUS' : 'SGPA');
        const gpaVal = isJourney
            ? (stats.cgpa !== null ? stats.cgpa.toFixed(2) : '—')
            : (stats.isPending ? 'LIVE' : stats.sgpa.toFixed(2));

        ctx.fillStyle = t.ink;
        ctx.font = `700 218px ${font}`;
        ctx.fillText(gpaVal, 102, 520);

        ctx.fillStyle = t.accent;
        ctx.font = `700 42px ${font}`;
        ctx.fillText(gpaLabel, 112, 588);

        if (stats.sgpaDelta !== null && stats.sgpaDelta !== undefined && Math.abs(stats.sgpaDelta) >= 0.01) {
            const up = stats.sgpaDelta > 0;
            const dText = `${up ? '+' : ''}${stats.sgpaDelta.toFixed(2)} ${isJourney ? 'PEAK JUMP' : 'VS PREV'}`;
            ctx.fillStyle = t.panel;
            drawRoundRect(ctx, 270, 542, 290, 62, 31);
            ctx.fill();
            ctx.strokeStyle = t.border;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.fillStyle = t.ink;
            ctx.font = `700 26px ${font}`;
            ctx.fillText(dText, 304, 582);
        }

        // Persona Panel
        drawRoundRect(ctx, 110, 680, W - 220, 270, 32);
        ctx.fillStyle = t.panel;
        ctx.fill();
        ctx.strokeStyle = t.border;
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.fillStyle = t.muted;
        ctx.font = `600 24px ${font}`;
        ctx.fillText('ARCHETYPE', 160, 742);

        ctx.fillStyle = t.ink;
        ctx.font = `700 56px ${font}`;
        drawFittedText(ctx, stats.persona.title, 160, 818, W - 320);

        ctx.fillStyle = t.muted;
        ctx.font = `500 28px ${font}`;
        drawFittedText(ctx, stats.persona.evidence.slice(0, 2).join('  •  '), 160, 888, W - 320);

        // Stat Trio Row
        const trioY = 1020;
        const cardW = 266;
        const gap = 31;
        const metrics = [
            { k: isJourney ? 'CREDITS' : 'SEM CR', v: String(isJourney ? stats.totalCredits : stats.semCredits) },
            { k: 'COURSES', v: String(stats.totalCourses) },
            stats.aCount > 0
                ? { k: 'A+ / A', v: String(stats.aCount) }
                : { k: 'TOP GRADE', v: stats.topGrade || (stats.isPending ? 'LIVE' : '—') }
        ];
        metrics.forEach((m, i) => {
            const x = 110 + i * (cardW + gap);
            drawRoundRect(ctx, x, trioY, cardW, 180, 26);
            ctx.fillStyle = t.panel;
            ctx.fill();
            ctx.strokeStyle = t.border;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.fillStyle = t.ink;
            ctx.font = `700 68px ${font}`;
            ctx.fillText(m.v, x + 32, trioY + 98);
            ctx.fillStyle = t.muted;
            ctx.font = `600 22px ${font}`;
            ctx.fillText(m.k, x + 34, trioY + 144);
        });

        // Top Courses List
        ctx.fillStyle = t.muted;
        ctx.font = `700 24px ${font}`;
        ctx.fillText(isJourney ? 'TOP COURSES ON RECORD' : 'TOP COURSES THIS TERM', 110, 1295);

        const list = (stats.topCourses || []).slice(0, 3);
        if (list.length === 0) {
            ctx.fillStyle = t.ink;
            ctx.font = `600 36px ${font}`;
            ctx.fillText('Grades are still being finalized', 110, 1370);
        } else {
            list.forEach((c, idx) => {
                const ry = 1330 + idx * 112;
                drawRoundRect(ctx, 110, ry, W - 220, 92, 20);
                ctx.fillStyle = t.panel;
                ctx.fill();
                ctx.fillStyle = t.ink;
                ctx.font = `600 32px ${font}`;
                drawFittedText(ctx, `${c.code ? c.code + '  ' : ''}${c.name}`, 144, ry + 58, W - 400);
                ctx.fillStyle = t.accent;
                ctx.font = `700 34px ${font}`;
                ctx.textAlign = 'right';
                ctx.fillText(c.grade, W - 144, ry + 58);
                ctx.textAlign = 'left';
            });
        }

        // Enrichment Highlight Line (Repeat Redemption, Attendance or Marks)
        let bonusLine = '';
        if (Array.isArray(stats.repeatRedemptions) && stats.repeatRedemptions.length > 0 && isJourney) {
            const red = stats.repeatRedemptions[0];
            bonusLine = `Redeemed ${red.code || red.name}: ${red.fromGrade} → ${red.toGrade} (+${red.gain.toFixed(2)})`;
        } else if (stats.attendance) {
            bonusLine = `${stats.attendance.overallPct.toFixed(1)}% Attendance  •  ${stats.attendance.totalPresentHours}h Attended`;
        } else if (stats.marks && stats.marks.beatClassAvgPct !== null) {
            bonusLine = `Beat Class Average ${stats.marks.beatClassAvgPct}% of the Time`;
        } else if (Array.isArray(stats.repeatRedemptions) && stats.repeatRedemptions.length > 0) {
            const red = stats.repeatRedemptions[0];
            bonusLine = `Redeemed ${red.code || red.name}: ${red.fromGrade} → ${red.toGrade}`;
        } else if (isJourney && stats.bestSemester) {
            bonusLine = `Peak Semester: ${stats.bestSemester.name} (${stats.bestSemester.sgpa.toFixed(2)})`;
        }
        if (bonusLine) {
            ctx.fillStyle = t.accent;
            ctx.font = `700 29px ${font}`;
            drawFittedText(ctx, bonusLine, 110, 1732, W - 220);
        }

        // Footer
        ctx.fillStyle = t.muted;
        ctx.font = `600 24px ${font}`;
        ctx.fillText('ReFlex • FAST-NUCES', 110, 1812);
        ctx.textAlign = 'right';
        ctx.fillText('flexstudent.nu.edu.pk', W - 110, 1812);
        ctx.textAlign = 'left';
    }

    // ── Controller State ───────────────────────────────────────────────────
    const state = {
        open: false,
        semesters: [],
        activeSemIdx: 0,
        mode: 'semester',
        studentName: 'Student',
        studentId: 'default',
        slideIdx: 0,
        dir: 'next',
        paused: false,
        shareTheme: 'navy',
        stats: null,
        marksEnrichment: null,
        attendanceEnrichment: null,
        // Interactive slide sub-states
        s2MetricIdx: 0,
        s3GpaView: 'sgpa',
        s3TrendIdx: 0,
        s4CourseIdx: 0,
        sPlotTab: 0,
        s5Tab: 'auto', // 'attendance' | 'grades' | 'auto'
        s5GradeIdx: 0,
        s5CourseIdx: 0,
        s6EvidenceIdx: 0
    };

    let _backdrop = null;
    let _stage = null;
    let _bgWorlds = null;
    let _morphTimer = null;
    let _slideHost = null;
    let _progressFills = [];
    let _autoTimer = null;
    let _slideStartMs = 0;
    let _remainingMs = SLIDE_DURATION_MS;
    let _counterRaf = null;
    let _keyHandler = null;
    let _visHandler = null;
    let _parallaxHandler = null;
    let _parallaxLeaveHandler = null;
    let _parallaxEnterHandler = null;
    let _resizeHandler = null;
    let _stageRect = null;
    let _parallaxRaf = null;
    let _parallaxPending = null;
    let _lastTriggerEl = null;
    let _touchStartX = 0;
    let _touchStartY = 0;
    let _holdPaused = false;
    let _fetchToken = 0;
    let _previewCanvas = null;

    function clearTimers() {
        clearTimeout(_autoTimer);
        _autoTimer = null;
        if (_counterRaf) {
            cancelAnimationFrame(_counterRaf);
            _counterRaf = null;
        }
    }

    function computeCurrentStats() {
        const S = window.FFWrappedStats;
        if (!S) return null;
        const opts = {
            marks: state.marksEnrichment,
            attendance: state.attendanceEnrichment
        };
        if (state.mode === 'journey' && state.semesters.length > 0) {
            return S.computeJourneyWrappedStats(state.semesters, opts);
        }
        return S.computeSemesterWrappedStats(state.semesters, state.activeSemIdx, opts);
    }

    function animateCounters(container) {
        if (!container) return;
        const els = Array.from(container.querySelectorAll('[data-count-to]'));
        if (els.length === 0) return;

        const targets = els.map(el => ({
            el,
            to: parseFloat(el.dataset.countTo || '0'),
            dec: parseInt(el.dataset.countDec || '0', 10),
            prefix: el.dataset.countPrefix || '',
            suffix: el.dataset.countSuffix || ''
        }));

        const start = performance.now();
        const dur = 540;

        function tick(now) {
            const p = Math.min(1, (now - start) / dur);
            // Exponential ease-out (always active, never suppressed by OS settings)
            const eased = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
            targets.forEach(t => {
                if (!t.el.isConnected) return;
                const val = t.to * eased;
                t.el.textContent = `${t.prefix}${val.toFixed(t.dec)}${t.suffix}`;
            });
            if (p < 1 && state.open) {
                _counterRaf = requestAnimationFrame(tick);
            }
        }
        _counterRaf = requestAnimationFrame(tick);
    }

    function syncProgressBars(resetActive) {
        _progressFills.forEach((fill, idx) => {
            fill.style.transition = 'none';
            if (idx < state.slideIdx) {
                fill.style.transform = 'scaleX(1)';
            } else if (idx > state.slideIdx) {
                fill.style.transform = 'scaleX(0)';
            } else if (resetActive) {
                fill.style.transform = 'scaleX(0)';
            }
        });

        if (state.slideIdx >= SLIDE_COUNT - 1) {
            // Keep Share Studio paused so students can explore themes and download comfortably
            const activeFill = _progressFills[state.slideIdx];
            if (activeFill) activeFill.style.transform = 'scaleX(1)';
            return;
        }

        if (!state.paused && !_holdPaused && state.open) {
            const activeFill = _progressFills[state.slideIdx];
            if (activeFill) {
                void activeFill.offsetWidth; // flush layout
                activeFill.style.transition = `transform ${_remainingMs}ms linear`;
                activeFill.style.transform = 'scaleX(1)';
            }
        }
    }

    function startSlideTimer(ms) {
        clearTimeout(_autoTimer);
        if ((state.stats && state.stats.isOngoing) || state.slideIdx >= SLIDE_COUNT - 1 || state.paused || _holdPaused || !state.open) {
            syncProgressBars(false);
            return;
        }
        _remainingMs = typeof ms === 'number' ? ms : SLIDE_DURATION_MS;
        _slideStartMs = performance.now();
        syncProgressBars(ms === undefined);
        _autoTimer = setTimeout(() => {
            if (state.slideIdx < SLIDE_COUNT - 1) {
                goToSlide(state.slideIdx + 1);
            }
        }, _remainingMs);
    }

    function pauseTimer() {
        if (!_autoTimer) return;
        const elapsed = performance.now() - _slideStartMs;
        _remainingMs = Math.max(200, _remainingMs - elapsed);
        clearTimeout(_autoTimer);
        _autoTimer = null;
        const activeFill = _progressFills[state.slideIdx];
        if (activeFill) {
            const frac = 1 - (_remainingMs / SLIDE_DURATION_MS);
            activeFill.style.transition = 'none';
            activeFill.style.transform = `scaleX(${Math.max(0, Math.min(1, frac)).toFixed(4)})`;
        }
    }

    function updateControlButtons() {
        if (!_stage) return;
        const pauseBtn = _stage.querySelector('[data-wr-action="toggle-pause"]');
        if (pauseBtn) {
            pauseBtn.innerHTML = state.paused ? ICONS.play : ICONS.pause;
            pauseBtn.setAttribute('aria-label', state.paused ? 'Resume auto-advance' : 'Pause auto-advance');
            pauseBtn.setAttribute('title', state.paused ? 'Resume (Space)' : 'Pause (Space)');
        }
        const muteBtn = _stage.querySelector('[data-wr-action="toggle-mute"]');
        if (muteBtn) {
            const m = WrappedAudio.isMuted();
            muteBtn.innerHTML = m ? ICONS.soundOff : ICONS.soundOn;
            muteBtn.setAttribute('aria-label', m ? 'Unmute audio' : 'Mute audio');
            muteBtn.setAttribute('title', m ? 'Unmute' : 'Mute');
        }
        _stage.querySelectorAll('[data-wr-mode]').forEach(btn => {
            const active = btn.dataset.wrMode === state.mode;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        const prevEdge = _stage.querySelector('.ff-wr-edge-btn[data-wr-action="prev"]');
        const nextEdge = _stage.querySelector('.ff-wr-edge-btn[data-wr-action="next"]');
        if (prevEdge) prevEdge.classList.toggle('is-hidden', state.slideIdx === 0);
        if (nextEdge) nextEdge.classList.toggle('is-hidden', state.slideIdx >= SLIDE_COUNT - 1);
    }

    function getOfficialLogoUrl() {
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
                return chrome.runtime.getURL('assets/icons/reflex-icon-128.png');
            }
        } catch (e) {}
        return '/icons/reflex-icon-128.png';
    }

    // ── Slide HTML Builders (ZERO eyebrow/kicker labels, crisp SVGs) ───────
    function buildSlide1() {
        const s = state.stats;
        const isJourney = s.mode === 'journey';
        const title = isJourney ? 'Your FAST Journey' : s.title;
        const subtitle = isJourney
            ? `${s.totalSemesters} semesters. ${s.totalCourses} courses. One story.`
            : `${s.totalCourses} courses wrapped. Let us run the tape.`;
        const canSwitch = state.semesters.length > 1;
        return `
            <div class="ff-wr-slide ff-wr-theme-navy">
                <div class="ff-wr-title-logo ff-wr-rise" title="ReFlex"><img src="${esc(getOfficialLogoUrl())}" alt="ReFlex" class="ff-wr-title-logo-img" /></div>
                ${getSlideRetroDecor(0)}
                <div class="ff-wr-content ff-wr-center">
                    <h1 class="ff-wr-hero-title ff-wr-rise">${esc(title)}</h1>
                    <p class="ff-wr-lead ff-wr-rise ff-wr-d1">${esc(subtitle)}</p>
                    ${canSwitch ? `
                        <div class="ff-wr-pill-row ff-wr-rise ff-wr-d2" role="group" aria-label="Wrapped scope">
                            <button type="button" class="ff-wr-pill ${state.mode === 'semester' ? 'is-active' : ''}" data-wr-mode="semester">This Semester</button>
                            <button type="button" class="ff-wr-pill ${state.mode === 'journey' ? 'is-active' : ''}" data-wr-mode="journey">Full Journey</button>
                        </div>
                    ` : ''}
                    <button type="button" class="ff-wr-cta ff-wr-rise ff-wr-d3" data-wr-action="next">
                        <span>Start Wrapped</span>${ICONS.arrowRight}
                    </button>
                </div>
            </div>`;
    }

    function morphNumber(el, toVal, dec, prefix, suffix) {
        if (!el) return;
        const pfx = prefix || '';
        const sfx = suffix || '';
        const target = Number.isFinite(toVal) ? toVal : 0;
        const parsedCur = parseFloat(String(el.textContent || '').replace(/[^0-9.-]/g, ''));
        const fromVal = Number.isFinite(parsedCur) ? parsedCur : target;

        if (_counterRaf) {
            cancelAnimationFrame(_counterRaf);
            _counterRaf = null;
        }
        if (Math.abs(target - fromVal) < 1e-6) {
            el.textContent = `${pfx}${target.toFixed(dec)}${sfx}`;
            return;
        }

        const start = performance.now();
        const dur = 400;
        function tick(now) {
            const p = Math.min(1, (now - start) / dur);
            const eased = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
            if (!el.isConnected) return;
            const cur = fromVal + (target - fromVal) * eased;
            el.textContent = `${pfx}${cur.toFixed(dec)}${sfx}`;
            if (p < 1 && state.open) {
                _counterRaf = requestAnimationFrame(tick);
            } else {
                _counterRaf = null;
            }
        }
        _counterRaf = requestAnimationFrame(tick);
    }

    function morphSlot(el, nextVal, isHtml) {
        if (!el) return;
        if (isHtml) el.innerHTML = nextVal;
        else el.textContent = nextVal;
        el.classList.remove('ff-wr-slot-morph');
        void el.offsetWidth;
        el.classList.add('ff-wr-slot-morph');
    }

    function updatePillActive(container, selector, activeVal, dataAttr, ariaAttr) {
        if (!container) return;
        const attr = ariaAttr || 'aria-selected';
        container.querySelectorAll(selector).forEach((btn) => {
            const val = btn.dataset[dataAttr];
            const isActive = String(val) === String(activeVal);
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute(attr, isActive ? 'true' : 'false');
        });
    }

    function getSlide2Items(s) {
        const isJourney = s.mode === 'journey';
        return [
            {
                key: 'courses',
                label: 'Courses',
                value: s.totalCourses,
                dec: 0,
                caption: isJourney ? 'Distinct courses conquered across your degree.' : 'Courses on your timetable this semester.'
            },
            {
                key: 'credits',
                label: 'Credits',
                value: isJourney ? s.totalCredits : s.semCredits,
                dec: Number.isInteger(isJourney ? s.totalCredits : s.semCredits) ? 0 : 1,
                caption: isJourney ? 'Cumulative credit hours stacked on your transcript.' : 'Credit hours carried in this single term.'
            },
            isJourney
                ? {
                    key: 'sems',
                    label: 'Semesters',
                    value: s.totalSemesters,
                    dec: 0,
                    caption: s.gradedSemesters === s.totalSemesters
                        ? `${s.totalSemesters} graded semesters recorded on Flex.`
                        : `${s.totalSemesters} semesters total — ${s.gradedSemesters} fully graded.`
                }
                : s.marks && s.marks.totalAssessments > 0
                    ? {
                        key: 'items',
                        label: 'Assessments',
                        value: s.marks.totalAssessments,
                        dec: 0,
                        caption: 'Quizzes, assignments, labs, and exams graded.'
                    }
                    : s.aCount > 0
                        ? {
                            key: 'as',
                            label: 'A+ / A',
                            value: s.aCount,
                            dec: 0,
                            caption: 'Top-tier finishes locked in this term.'
                        }
                        : {
                            key: 'gpaCourses',
                            label: 'Graded',
                            value: s.gpaCourses || s.totalCourses,
                            dec: 0,
                            caption: s.topGrade ? `Top grade locked in: ${s.topGrade}.` : 'Every course builds toward the next peak.'
                        }
        ];
    }

    function getSlide2BarPct(item, isJourney) {
        return Math.min(100, Math.max(22, item.key === 'credits' ? (item.value / (isJourney ? 132 : 21)) * 100 : (item.value / (isJourney ? 40 : 10)) * 100));
    }

    function buildSlide2() {
        const s = state.stats;
        const isJourney = s.mode === 'journey';
        const items = getSlide2Items(s);
        const activeIdx = Math.min(state.s2MetricIdx, items.length - 1);
        const cur = items[activeIdx];
        const barPct = getSlide2BarPct(cur, isJourney);

        return `
            <div class="ff-wr-slide ff-wr-theme-acid">
                ${getSlideRetroDecor(1)}
                <div class="ff-wr-content ff-wr-center">
                    <h2 class="ff-wr-slide-title ff-wr-rise">The ground you covered</h2>
                    <div class="ff-wr-big-num ff-wr-rise ff-wr-d1" data-count-to="${cur.value}" data-count-dec="${cur.dec}">${cur.value.toFixed(cur.dec)}</div>
                    <p class="ff-wr-caption ff-wr-rise ff-wr-d2">${esc(cur.caption)}</p>
                    <div class="ff-wr-meter ff-wr-rise ff-wr-d2" aria-hidden="true">
                        <div class="ff-wr-meter-fill" style="width:${barPct.toFixed(1)}%"></div>
                    </div>
                    <div class="ff-wr-pill-row ff-wr-rise ff-wr-d3" role="tablist" aria-label="Scale metrics">
                        ${items.map((it, i) => `
                            <button type="button" role="tab" aria-selected="${i === activeIdx}" class="ff-wr-pill ${i === activeIdx ? 'is-active' : ''}" data-wr-s2="${i}">${esc(it.label)}</button>
                        `).join('')}
                    </div>
                </div>
            </div>`;
    }

    function buildSlide3() {
        const s = state.stats;
        const isJourney = s.mode === 'journey';

        if (isJourney && s.trendPoints && s.trendPoints.length >= 2) {
            const pts = s.trendPoints;
            const activeIdx = Math.min(state.s3TrendIdx, pts.length - 1);
            const active = pts[activeIdx];
            const W = 320;
            const H = 156;
            const padX = 24;
            const padY = 22;
            const vals = pts.map(p => p.sgpa);
            const minV = Math.max(0, Math.min(...vals) - 0.35);
            const maxV = Math.min(4.05, Math.max(...vals) + 0.25);
            const span = Math.max(0.5, maxV - minV);

            const coords = pts.map((p, i) => ({
                x: padX + (i / (pts.length - 1)) * (W - padX * 2),
                y: padY + (1 - (p.sgpa - minV) / span) * (H - padY * 2),
                p,
                i
            }));
            const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');

            const activeCoord = coords[activeIdx] || coords[0];
            return `
                <div class="ff-wr-slide ff-wr-theme-cobalt">
                    ${getSlideRetroDecor(2)}
                    <div class="ff-wr-content ff-wr-center">
                        <h2 class="ff-wr-slide-title ff-wr-rise">Your GPA trajectory</h2>
                        <div class="ff-wr-big-num ff-wr-gpa-num ff-wr-rise ff-wr-d1" data-count-to="${active.sgpa.toFixed(2)}" data-count-dec="2">${active.sgpa.toFixed(2)}</div>
                        <p class="ff-wr-caption ff-wr-rise ff-wr-d1">${esc(active.name)} SGPA &bull; CGPA ${active.cgpa !== null ? active.cgpa.toFixed(2) : '—'}</p>
                        <svg class="ff-wr-sparkline ff-wr-rise ff-wr-d2" viewBox="0 0 ${W} ${H}" role="img" aria-label="Semester SGPA trend line">
                            <path class="ff-wr-spark-path" d="${linePath}" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" pathLength="100"/>
                            ${coords.map(c => `
                                <g class="ff-wr-spark-node ${c.i === activeIdx ? 'is-active' : ''}" data-wr-s3-node="${c.i}" data-x="${c.x.toFixed(1)}" data-y="${c.y.toFixed(1)}" tabindex="0" role="button" aria-label="${esc(c.p.name)}: ${c.p.sgpa.toFixed(2)}">
                                    <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="18" fill="transparent"/>
                                    <circle class="ff-wr-node-dot" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="5.5" fill="#FAF7F0" stroke="#1D4ED8" stroke-width="2.5"/>
                                    <text x="${c.x.toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="10.5" fill="currentColor" font-weight="${c.i === activeIdx ? '700' : '500'}">${esc(c.p.shortName)}</text>
                                </g>
                            `).join('')}
                            <g class="ff-wr-spark-cursor" style="transform: translate(${activeCoord.x.toFixed(1)}px, ${activeCoord.y.toFixed(1)}px)">
                                <circle cx="0" cy="0" r="14" fill="rgba(251,191,36,0.28)"/>
                                <circle cx="0" cy="0" r="8" fill="#FBBF24" stroke="#1D4ED8" stroke-width="2.5"/>
                            </g>
                        </svg>
                        <div class="ff-wr-pill-row ff-wr-rise ff-wr-d3">
                            ${pts.map((p, i) => `
                                <button type="button" class="ff-wr-pill ${i === activeIdx ? 'is-active' : ''}" data-wr-s3-node="${i}">${esc(p.shortName)}</button>
                            `).join('')}
                        </div>
                    </div>
                </div>`;
        }

        // Semester radial GPA gauge with interactive SGPA / CGPA toggle
        const showCgpa = state.s3GpaView === 'cgpa';
        const val = showCgpa ? s.cgpa : s.sgpa;
        const hasVal = val !== null && val !== undefined;
        const ringPct = hasVal ? Math.max(0, Math.min(100, (val / 4.0) * 100)) : 0;
        const deltaHtml = (!showCgpa && s.sgpaDelta !== null && Math.abs(s.sgpaDelta) >= 0.01)
            ? `<div class="ff-wr-delta-badge">${s.sgpaDelta > 0 ? '+' : ''}${s.sgpaDelta.toFixed(2)} vs ${esc(s.prevSemName || 'prev term')}</div>`
            : `<p class="ff-wr-caption">${hasVal ? (showCgpa ? 'Cumulative standing across all graded semesters.' : `${s.semCredits} credit hours weighted this term.`) : 'Final grades are still rolling in.'}</p>`;

        return `
            <div class="ff-wr-slide ff-wr-theme-cobalt">
                ${getSlideRetroDecor(2)}
                <div class="ff-wr-content ff-wr-center">
                    <h2 class="ff-wr-slide-title ff-wr-rise">${showCgpa ? 'Where it puts you' : 'The GPA readout'}</h2>
                    <div class="ff-wr-ring-wrap ff-wr-rise ff-wr-d1">
                        <svg class="ff-wr-ring-svg" viewBox="0 0 220 220" aria-hidden="true">
                            <circle cx="110" cy="110" r="92" fill="none" stroke="rgba(250,247,240,0.22)" stroke-width="16"/>
                            <circle class="ff-wr-ring-arc" cx="110" cy="110" r="92" fill="none" stroke="#FBBF24" stroke-width="16" stroke-linecap="round" pathLength="100" style="stroke-dasharray:${ringPct.toFixed(1)} 100" transform="rotate(-90 110 110)"/>
                        </svg>
                        <div class="ff-wr-ring-center">
                            <span class="ff-wr-ring-num" ${hasVal ? `data-count-to="${val.toFixed(2)}" data-count-dec="2"` : ''}>${hasVal ? val.toFixed(2) : 'LIVE'}</span>
                            <span class="ff-wr-ring-label">${showCgpa ? 'CGPA' : 'SGPA'}</span>
                        </div>
                    </div>
                    <div class="ff-wr-ring-sub ff-wr-rise ff-wr-d2">${deltaHtml}</div>
                    <div class="ff-wr-pill-row ff-wr-rise ff-wr-d3" role="tablist" aria-label="GPA view">
                        <button type="button" role="tab" aria-selected="${!showCgpa}" class="ff-wr-pill ${!showCgpa ? 'is-active' : ''}" data-wr-s3-view="sgpa">SGPA</button>
                        <button type="button" role="tab" aria-selected="${showCgpa}" class="ff-wr-pill ${showCgpa ? 'is-active' : ''}" data-wr-s3-view="cgpa">CGPA</button>
                    </div>
                </div>
            </div>`;
    }

    function buildSlide4() {
        const s = state.stats;
        const list = s.topCourses || [];
        const hasCourses = list.length > 0;
        const activeIdx = hasCourses ? Math.min(state.s4CourseIdx, list.length - 1) : 0;
        const c = hasCourses ? list[activeIdx] : null;
        const marks = s.marks;

        const detailText = c
            ? [
                c.code || '',
                `${c.crhrs} cr`,
                c.pct !== null ? `${c.pct}% total` : `${c.points.toFixed(2)} pts`,
                s.mode === 'journey' && c.semName ? c.semName : ''
            ].filter(Boolean).join(' · ')
            : (marks && marks.highestAssessment
                ? `${marks.highestAssessment.obtained}/${marks.highestAssessment.total} in ${marks.highestAssessment.courseName}`
                : 'Your standout courses will light up once grades post.');

        const beatStrip = marks && marks.beatClassAvgPct !== null
            ? `<div class="ff-wr-highlight-strip ff-wr-rise ff-wr-d3">Beat class avg in ${marks.beatClassAvgCount}/${marks.comparableAvgCount} assessments (${marks.beatClassAvgPct}%)</div>`
            : (marks && marks.highestAssessment
                ? `<div class="ff-wr-highlight-strip ff-wr-rise ff-wr-d3">Top score: ${esc(marks.highestAssessment.itemName)} (${marks.highestAssessment.pct}%)</div>`
                : '');

        return `
            <div class="ff-wr-slide ff-wr-theme-vermilion">
                ${getSlideRetroDecor(3)}
                <div class="ff-wr-content ff-wr-center">
                    <h2 class="ff-wr-slide-title ff-wr-rise">Your crown jewel</h2>
                    <div class="ff-wr-crown-grade ff-wr-rise ff-wr-d1">${c ? esc(c.grade) : (marks && marks.highestAssessment ? `${marks.highestAssessment.pct}%` : '—')}</div>
                    <div class="ff-wr-crown-name ff-wr-rise ff-wr-d2">${c ? esc(c.name) : (marks && marks.highestAssessment ? esc(marks.highestAssessment.itemName) : 'In Progress')}</div>
                    <p class="ff-wr-caption ff-wr-rise ff-wr-d2">${esc(detailText)}</p>
                    ${hasCourses && list.length > 1 ? `
                        <div class="ff-wr-pill-row ff-wr-rise ff-wr-d3" role="tablist" aria-label="Top courses">
                            ${list.map((tc, i) => `
                                <button type="button" role="tab" aria-selected="${i === activeIdx}" class="ff-wr-pill ${i === activeIdx ? 'is-active' : ''}" data-wr-s4="${i}">#${i + 1} ${esc(tc.code || tc.name.slice(0, 10))}</button>
                            `).join('')}
                        </div>
                    ` : ''}
                    ${beatStrip}
                </div>
            </div>`;
    }

    function getPlotTwistTabs(s) {
        const tabs = [];
        const marks = s.marks;
        const reds = Array.isArray(s.repeatRedemptions) ? s.repeatRedemptions : [];

        if (s.mode === 'semester' && marks) {
            if (marks.biggestWinVsClass) {
                const bw = marks.biggestWinVsClass;
                tabs.push({
                    label: 'Biggest Win',
                    headline: `${bw.yourPct.toFixed(1)}%`,
                    subject: bw.name,
                    sub: `${bw.code ? bw.code + ' · ' : ''}Highest marks`,
                    youPct: bw.yourPct,
                    classPct: bw.classAvgPct,
                    hasBars: true
                });
            }
            if (marks.hardestCourseSurvived) {
                const hc = marks.hardestCourseSurvived;
                tabs.push({
                    label: 'Hardest Class',
                    headline: `${hc.classAvgPct.toFixed(1)}%`,
                    subject: hc.name,
                    sub: `${hc.code ? hc.code + ' · ' : ''}Class avg · You held ${hc.yourPct.toFixed(1)}%`,
                    youPct: hc.yourPct,
                    classPct: hc.classAvgPct,
                    hasBars: true
                });
            }
        }
        if (reds.length > 0) {
            reds.slice(0, 2).forEach((r) => {
                tabs.push({
                    label: reds.length > 1 ? `Redeem ${r.code || 'Course'}` : 'Redemption',
                    fromGrade: r.fromGrade,
                    toGrade: r.toGrade,
                    subject: r.name,
                    sub: `${r.code ? r.code + ' · ' : ''}+${r.gain.toFixed(2)} grade point jump`,
                    hasRedeem: true
                });
            });
        }
        if (s.mode === 'journey' && s.biggestComeback) {
            tabs.push({
                label: 'Comeback',
                headline: `+${s.biggestComeback.delta.toFixed(2)}`,
                subject: 'Biggest SGPA surge',
                sub: `${s.biggestComeback.fromName} → ${s.biggestComeback.toName}`,
                hasBars: false
            });
        }
        if (tabs.length === 0) {
            const hasNoRepeats = (s.repeatCount || 0) === 0 && reds.length === 0;
            tabs.push({
                label: 'Clean Sheet',
                headline: hasNoRepeats ? '0 Repeats' : 'Locked In',
                subject: hasNoRepeats && s.mode === 'journey' ? 'No detours on record' : 'Steady through the noise',
                sub: hasNoRepeats && s.mode === 'journey'
                    ? 'Every single course cleared on the first run.'
                    : 'Survival mode completed — ready for what comes next.',
                hasBars: false
            });
        }
        return tabs;
    }

    function buildSlidePlotTwist() {
        const s = state.stats;
        const tabs = getPlotTwistTabs(s);
        const activeIdx = Math.min(state.sPlotTab, tabs.length - 1);
        const cur = tabs[activeIdx];
        const heroHtml = cur.hasRedeem
            ? `<div class="ff-wr-redeem-pair ff-wr-rise ff-wr-d1"><span class="ff-wr-redeem-from">${esc(cur.fromGrade)}</span><span class="ff-wr-redeem-arrow">&#8594;</span><span class="ff-wr-redeem-to">${esc(cur.toGrade)}</span></div>`
            : `<div class="ff-wr-crown-grade ff-wr-rise ff-wr-d1">${esc(cur.headline)}</div>`;
        const barsHtml = cur.hasBars
            ? `<div class="ff-wr-compare-bars ff-wr-rise ff-wr-d2">
                    <div class="ff-wr-compare-row">
                        <span class="ff-wr-compare-lbl">You</span>
                        <span class="ff-wr-compare-track"><span class="ff-wr-compare-fill is-you" style="width:${Math.max(4, cur.youPct).toFixed(1)}%"></span></span>
                        <span class="ff-wr-compare-val ff-wr-cmp-you-val">${cur.youPct.toFixed(1)}%</span>
                    </div>
                    <div class="ff-wr-compare-row">
                        <span class="ff-wr-compare-lbl">Class avg</span>
                        <span class="ff-wr-compare-track"><span class="ff-wr-compare-fill is-class" style="width:${Math.max(4, cur.classPct).toFixed(1)}%"></span></span>
                        <span class="ff-wr-compare-val ff-wr-cmp-cls-val">${cur.classPct.toFixed(1)}%</span>
                    </div>
               </div>`
            : '';

        return `
            <div class="ff-wr-slide ff-wr-theme-tangerine">
                ${getSlideRetroDecor(4)}
                <div class="ff-wr-content ff-wr-center">
                    <h2 class="ff-wr-slide-title ff-wr-rise">The plot twist</h2>
                    <div class="ff-wr-plot-hero">${heroHtml}</div>
                    <div class="ff-wr-crown-name ff-wr-plot-subj ff-wr-rise ff-wr-d2">${esc(cur.subject)}</div>
                    <p class="ff-wr-caption ff-wr-plot-sub ff-wr-rise ff-wr-d2">${esc(cur.sub)}</p>
                    <div class="ff-wr-plot-bars-slot">${barsHtml}</div>
                    ${tabs.length > 1 ? `
                        <div class="ff-wr-pill-row ff-wr-rise ff-wr-d3" role="tablist" aria-label="Plot twist highlights">
                            ${tabs.map((tb, i) => `
                                <button type="button" role="tab" aria-selected="${i === activeIdx}" class="ff-wr-pill ${i === activeIdx ? 'is-active' : ''}" data-wr-plot="${i}">${esc(tb.label)}</button>
                            `).join('')}
                        </div>
                    ` : ''}
                </div>
            </div>`;
    }

    function patchSlidePlotTwist() {
        const s = state.stats;
        if (!_slideHost || !s) return;
        const tabs = getPlotTwistTabs(s);
        const activeIdx = Math.min(state.sPlotTab, tabs.length - 1);
        const cur = tabs[activeIdx];
        const heroHtml = cur.hasRedeem
            ? `<div class="ff-wr-redeem-pair"><span class="ff-wr-redeem-from">${esc(cur.fromGrade)}</span><span class="ff-wr-redeem-arrow">&#8594;</span><span class="ff-wr-redeem-to">${esc(cur.toGrade)}</span></div>`
            : `<div class="ff-wr-crown-grade">${esc(cur.headline)}</div>`;
        morphSlot(_slideHost.querySelector('.ff-wr-plot-hero'), heroHtml, true);
        morphSlot(_slideHost.querySelector('.ff-wr-plot-subj'), cur.subject);
        morphSlot(_slideHost.querySelector('.ff-wr-plot-sub'), cur.sub);

        const barSlot = _slideHost.querySelector('.ff-wr-plot-bars-slot');
        if (barSlot && cur.hasBars) {
            const youFill = barSlot.querySelector('.ff-wr-compare-fill.is-you');
            const clsFill = barSlot.querySelector('.ff-wr-compare-fill.is-class');
            if (youFill && clsFill) {
                youFill.style.width = `${Math.max(4, cur.youPct).toFixed(1)}%`;
                clsFill.style.width = `${Math.max(4, cur.classPct).toFixed(1)}%`;
                morphNumber(barSlot.querySelector('.ff-wr-cmp-you-val'), cur.youPct, 1, '', '%');
                const clsVal = barSlot.querySelector('.ff-wr-cmp-cls-val');
                if (clsVal) clsVal.textContent = `${cur.classPct.toFixed(1)}%`;
            } else {
                morphSlot(barSlot, `<div class="ff-wr-compare-bars">
                    <div class="ff-wr-compare-row"><span class="ff-wr-compare-lbl">You</span><span class="ff-wr-compare-track"><span class="ff-wr-compare-fill is-you" style="width:${Math.max(4, cur.youPct).toFixed(1)}%"></span></span><span class="ff-wr-compare-val ff-wr-cmp-you-val">${cur.youPct.toFixed(1)}%</span></div>
                    <div class="ff-wr-compare-row"><span class="ff-wr-compare-lbl">Class avg</span><span class="ff-wr-compare-track"><span class="ff-wr-compare-fill is-class" style="width:${Math.max(4, cur.classPct).toFixed(1)}%"></span></span><span class="ff-wr-compare-val ff-wr-cmp-cls-val">${cur.classPct.toFixed(1)}%</span></div>
                </div>`, true);
            }
        } else if (barSlot) {
            barSlot.innerHTML = '';
        }
        updatePillActive(_slideHost, '[data-wr-plot]', activeIdx, 'wrPlot', 'aria-selected');
    }

    function buildSlide5() {
        const s = state.stats;
        const att = s.attendance;
        const canShowAtt = Boolean(att && att.courses && att.courses.length > 0 && state.mode === 'semester');
        const showAtt = canShowAtt && state.s5Tab !== 'grades';

        if (showAtt) {
            const list = att.courses;
            const activeIdx = Math.min(state.s5CourseIdx, list.length - 1);
            const cur = list[activeIdx];
            const isClose = cur.pct >= 80 && cur.pct <= 84;
            const isShort = cur.pct < 80;
            const statusText = cur.pct >= 99.9
                ? 'Perfect 100% streak. Zero missed classes.'
                : isShort
                    ? `Below the 80% line (${cur.absentHours}h absent of ${cur.totalHours}h).`
                    : isClose
                        ? `Living on the edge at ${cur.pct.toFixed(1)}%.`
                        : `${cur.presentHours}h attended out of ${cur.totalHours}h conducted.`;

            return `
                <div class="ff-wr-slide ff-wr-theme-emerald">
                    ${getSlideRetroDecor(5)}
                    <div class="ff-wr-content ff-wr-center">
                        <h2 class="ff-wr-slide-title ff-wr-rise">Attendance &amp; survival</h2>
                        <div class="ff-wr-big-num ff-wr-rise ff-wr-d1" data-count-to="${cur.pct.toFixed(1)}" data-count-dec="1" data-count-suffix="%">${cur.pct.toFixed(1)}%</div>
                        <div class="ff-wr-crown-name ff-wr-rise ff-wr-d2">${esc(cur.name)}</div>
                        <p class="ff-wr-caption ff-wr-rise ff-wr-d2">${esc(statusText)}</p>
                        <div class="ff-wr-pill-row ff-wr-wrap-pills ff-wr-rise ff-wr-d3">
                            ${list.slice(0, 6).map((c, i) => `
                                <button type="button" class="ff-wr-pill ${i === activeIdx ? 'is-active' : ''}" data-wr-s5-course="${i}">${esc(c.code || c.name.slice(0, 8))} ${Math.round(c.pct)}%</button>
                            `).join('')}
                        </div>
                        <button type="button" class="ff-wr-subtoggle ff-wr-rise ff-wr-d3" data-wr-s5-tab="grades">Switch to Grade Breakdown</button>
                    </div>
                </div>`;
        }

        // Interactive Grade Distribution bar chart
        const breakdown = s.gradeBreakdown || [];
        const maxCount = Math.max(1, ...breakdown.map(b => b.count));
        const activeIdx = breakdown.length > 0 ? Math.min(state.s5GradeIdx, breakdown.length - 1) : 0;
        const activeBucket = breakdown[activeIdx] || null;

        return `
            <div class="ff-wr-slide ff-wr-theme-emerald">
                ${getSlideRetroDecor(5)}
                <div class="ff-wr-content ff-wr-center">
                    <h2 class="ff-wr-slide-title ff-wr-rise">Your grade fingerprint</h2>
                    ${breakdown.length > 0 ? `
                        <div class="ff-wr-bars ff-wr-rise ff-wr-d1" role="tablist" aria-label="Grade tiers">
                            ${breakdown.slice(0, 7).map((b, i) => {
                                const h = Math.max(18, Math.round((b.count / maxCount) * 100));
                                return `
                                    <button type="button" role="tab" aria-selected="${i === activeIdx}" class="ff-wr-bar-col ${i === activeIdx ? 'is-active' : ''}" data-wr-s5-grade="${i}">
                                        <span class="ff-wr-bar-count">${b.count}</span>
                                        <span class="ff-wr-bar-track"><span class="ff-wr-bar-fill" style="--ff-wr-h:${h}%"></span></span>
                                        <span class="ff-wr-bar-label">${esc(b.label)}</span>
                                    </button>`;
                            }).join('')}
                        </div>
                        <div class="ff-wr-bucket-detail ff-wr-rise ff-wr-d2">
                            <strong>${esc(activeBucket.label)}</strong> &mdash; ${activeBucket.courses.slice(0, 4).map(c => esc(c.code || c.name)).join(', ')}${activeBucket.courses.length > 4 ? ` +${activeBucket.courses.length - 4} more` : ''}
                        </div>
                    ` : `<p class="ff-wr-caption ff-wr-rise ff-wr-d1">Grade distribution will populate as soon as courses are finalized.</p>`}
                    ${canShowAtt ? `<button type="button" class="ff-wr-subtoggle ff-wr-rise ff-wr-d3" data-wr-s5-tab="attendance">Switch to Attendance</button>` : ''}
                </div>
            </div>`;
    }

    function buildSlide6() {
        const p = state.stats.persona;
        const themeClass = p.paletteKey === 'saffron' ? 'ff-wr-theme-saffron' : 'ff-wr-theme-plum';
        const evList = p.evidence && p.evidence.length > 0 ? p.evidence : ['Verified FAST transcript'];
        const activeIdx = Math.min(state.s6EvidenceIdx, evList.length - 1);

        return `
            <div class="ff-wr-slide ${themeClass}">
                ${getSlideRetroDecor(6)}
                <div class="ff-wr-content ff-wr-center">
                    <div class="ff-wr-emblem-wrap ff-wr-rise">${getPersonaEmblemSvg(p.emblemType)}</div>
                    <h2 class="ff-wr-persona-title ff-wr-rise ff-wr-d1">${esc(p.title)}</h2>
                    <p class="ff-wr-lead ff-wr-rise ff-wr-d2">${esc(p.subtitle)}</p>
                    <div class="ff-wr-evidence-readout ff-wr-rise ff-wr-d2">${esc(evList[activeIdx])}</div>
                    <div class="ff-wr-pill-row ff-wr-rise ff-wr-d3" role="tablist" aria-label="Archetype proof">
                        ${evList.map((_, i) => `
                            <button type="button" role="tab" aria-selected="${i === activeIdx}" class="ff-wr-pill ${i === activeIdx ? 'is-active' : ''}" data-wr-s6="${i}">Proof ${i + 1}</button>
                        `).join('')}
                    </div>
                </div>
            </div>`;
    }

    function buildSlide7() {
        return `
            <div class="ff-wr-slide ff-wr-theme-studio">
                <div class="ff-wr-content ff-wr-share-layout">
                    <div class="ff-wr-poster-frame ff-wr-rise">
                        <canvas id="ff-wr-share-canvas" class="ff-wr-share-canvas" aria-label="Shareable ReFlex Wrapped summary card"></canvas>
                    </div>
                    <div class="ff-wr-pill-row ff-wr-rise ff-wr-d1" role="group" aria-label="Card theme">
                        ${Object.entries(SHARE_THEMES).map(([k, info]) => `
                            <button type="button" class="ff-wr-pill ${state.shareTheme === k ? 'is-active' : ''}" data-wr-card-theme="${k}">${esc(info.label)}</button>
                        `).join('')}
                    </div>
                    <div class="ff-wr-share-actions ff-wr-rise ff-wr-d2">
                        <button type="button" class="ff-wr-cta ff-wr-cta-primary" data-wr-action="download">
                            ${ICONS.download}<span>Download PNG</span>
                        </button>
                        <button type="button" class="ff-wr-action-btn" data-wr-action="copy" title="Copy Share Card image to clipboard">
                            ${ICONS.copy}<span>Copy Image</span>
                        </button>
                        <button type="button" class="ff-wr-action-btn" data-wr-action="replay" title="Replay Wrapped">
                            ${ICONS.replay}
                        </button>
                    </div>
                </div>
            </div>`;
    }

    function syncDimensionalBg(activeIdx, dir, personaPalette) {
        if (!_stage) return;
        _stage.dataset.wrSlide = String(activeIdx);
        _stage.dataset.wrDir = dir || 'next';
        _stage.dataset.wrPersona = personaPalette || 'plum';

        if (!_bgWorlds) return;
        const worlds = _bgWorlds.querySelectorAll('.ff-wr-world');
        worlds.forEach((w) => {
            const wIdx = parseInt(w.dataset.world, 10);
            w.classList.toggle('is-active', wIdx === activeIdx);
            w.classList.toggle('is-before', wIdx < activeIdx);
            w.classList.toggle('is-after', wIdx > activeIdx);
        });

        clearTimeout(_morphTimer);
        _bgWorlds.classList.remove('is-morphing-next', 'is-morphing-prev');
        void _bgWorlds.offsetWidth;
        _bgWorlds.classList.add(dir === 'prev' ? 'is-morphing-prev' : 'is-morphing-next');
        _morphTimer = setTimeout(() => {
            if (_bgWorlds) _bgWorlds.classList.remove('is-morphing-next', 'is-morphing-prev');
        }, 520);
    }

    function buildOngoingSlide() {
        const s = state.stats;
        const isJourney = s.mode === 'journey';
        const title = isJourney ? 'Story still loading' : `${s.title} isn't wrapped yet`;
        const badgeText = isJourney
            ? 'First semester in progress'
            : (s.pendingCount > 0 && s.totalCourses > 0 && s.pendingCount < s.totalCourses
                ? `${s.pendingCount} of ${s.totalCourses} courses pending`
                : `${s.totalCourses} ${s.totalCourses === 1 ? 'course' : 'courses'} awaiting finals`);
        const copy = isJourney
            ? 'Once your first set of final grades lands on Flex, your full academic story unlocks right here.'
            : (s.pendingCount > 0 && s.totalCourses > 0 && s.pendingCount < s.totalCourses
                ? 'A few final grades are still missing. Finish the wait and come back once every course is locked in.'
                : 'Classes, quizzes, and finals are still cooking. Survive the semester first — your Wrapped will be waiting right here.');

        const canJumpLast = !isJourney && s.lastCompletedSemIdx >= 0 && s.lastCompletedSemName;
        const hasAnyGraded = state.semesters.length > 1 && state.semesters.some((sem, idx) => idx !== state.activeSemIdx && Array.isArray(sem.courses) && sem.courses.some(c => /^(?:[A-D][+-]?|F|FA)$/i.test(String(c && c.grade || '').trim())));

        return `
            <div class="ff-wr-slide ff-wr-theme-ongoing ff-wr-enter-next">
                <div class="ff-wr-title-logo ff-wr-rise" title="ReFlex"><img src="${esc(getOfficialLogoUrl())}" alt="ReFlex" class="ff-wr-title-logo-img" /></div>
                <div class="ff-wr-content ff-wr-center">
                    <div class="ff-wr-ongoing-emblem ff-wr-rise" aria-hidden="true">
                        <svg viewBox="0 0 120 120" width="116" height="116">
                            <circle class="ff-wr-ongoing-ring" cx="60" cy="60" r="52" fill="none" stroke="rgba(148,163,184,0.34)" stroke-width="1.8" stroke-dasharray="6 9"/>
                            <g class="ff-wr-hourglass-group">
                                <line x1="38" y1="28" x2="82" y2="28" stroke="#FBBF24" stroke-width="4" stroke-linecap="round"/>
                                <line x1="38" y1="92" x2="82" y2="92" stroke="#FBBF24" stroke-width="4" stroke-linecap="round"/>
                                <path d="M44 28V42C44 51 54 56 60 60C66 56 76 51 76 42V28" fill="rgba(56,189,248,0.14)" stroke="#E2E8F0" stroke-width="3" stroke-linejoin="round"/>
                                <path d="M44 92V78C44 69 54 64 60 60C66 64 76 69 76 78V92" fill="rgba(56,189,248,0.10)" stroke="#E2E8F0" stroke-width="3" stroke-linejoin="round"/>
                                <path d="M49 38H71C70 46 65 51 60 54C55 51 50 46 49 38Z" fill="#FBBF24" fill-opacity="0.82"/>
                                <circle class="ff-wr-sand-drop" cx="60" cy="64" r="2.6" fill="#FBBF24"/>
                                <path d="M48 88H72C70 81 65 77 60 76C55 77 50 81 48 88Z" fill="#38BDF8" fill-opacity="0.65"/>
                            </g>
                        </svg>
                    </div>
                    <h1 class="ff-wr-ongoing-title ff-wr-rise ff-wr-d1">${esc(title)}</h1>
                    <div class="ff-wr-ongoing-badge ff-wr-rise ff-wr-d1">${esc(badgeText)}</div>
                    <p class="ff-wr-lead ff-wr-rise ff-wr-d2">${esc(copy)}</p>
                    <div class="ff-wr-ongoing-actions ff-wr-rise ff-wr-d3">
                        ${canJumpLast ? `<button type="button" class="ff-wr-cta ff-wr-cta-ongoing" data-wr-jump-sem="${s.lastCompletedSemIdx}"><span>Wrap ${esc(s.lastCompletedSemName)}</span>${ICONS.arrowRight}</button>` : ''}
                        ${hasAnyGraded && !isJourney ? `<button type="button" class="ff-wr-pill" data-wr-mode="journey">View Full Journey</button>` : ''}
                        ${!canJumpLast && !hasAnyGraded ? `<button type="button" class="ff-wr-cta ff-wr-cta-ongoing" data-wr-action="close"><span>Back to Transcript</span></button>` : ''}
                    </div>
                </div>
            </div>`;
    }

    function renderSlideContent(opts) {
        if (!_slideHost || !state.stats) return;
        const keepAnim = !(opts && opts.patchOnly);
        if (_counterRaf) {
            cancelAnimationFrame(_counterRaf);
            _counterRaf = null;
        }

        const isOngoing = Boolean(state.stats.isOngoing);
        if (_backdrop) _backdrop.dataset.wrOngoing = isOngoing ? '1' : '0';
        if (_stage) _stage.dataset.wrOngoing = isOngoing ? '1' : '0';

        if (isOngoing) {
            _previewCanvas = null;
            _slideHost.innerHTML = buildOngoingSlide();
            syncDimensionalBg(0, 'next', 'plum');
            return;
        }

        const builders = [buildSlide1, buildSlide2, buildSlide3, buildSlide4, buildSlidePlotTwist, buildSlide5, buildSlide6, buildSlide7];
        _slideHost.innerHTML = builders[state.slideIdx]();
        const inner = _slideHost.querySelector('.ff-wr-slide');
        if (inner) {
            if (!keepAnim) {
                inner.classList.add('is-patched');
            } else {
                inner.classList.add(state.dir === 'prev' ? 'ff-wr-enter-prev' : 'ff-wr-enter-next');
            }
        }

        // Update ambient backdrop tint & persistent 3D dimensional worlds (skip on in-slide tab toggles)
        const personaKey = state.stats && state.stats.persona ? state.stats.persona.paletteKey : 'plum';
        if (!(opts && opts.skipBg)) {
            if (_backdrop) {
                _backdrop.dataset.wrSlide = String(state.slideIdx);
                _backdrop.dataset.wrPersona = personaKey;
            }
            syncDimensionalBg(state.slideIdx, state.dir, personaKey);
        }

        if (state.slideIdx === SLIDE_COUNT - 1) {
            _previewCanvas = _slideHost.querySelector('#ff-wr-share-canvas');
            if (_previewCanvas) {
                const draw = () => {
                    if (_previewCanvas && _previewCanvas.isConnected) {
                        renderShareCardCanvas(_previewCanvas, state.stats, state.shareTheme, state.studentName);
                    }
                };
                if (document.fonts && document.fonts.ready) {
                    document.fonts.ready.then(draw).catch(draw);
                } else {
                    draw();
                }
            }
        } else {
            _previewCanvas = null;
            animateCounters(_slideHost);
        }
    }

    function goToSlide(idx, opts) {
        const next = Math.max(0, Math.min(SLIDE_COUNT - 1, idx));
        const isInitial = Boolean(opts && opts.initial);
        state.dir = isInitial ? 'next' : (next < state.slideIdx ? 'prev' : 'next');
        state.slideIdx = next;
        _remainingMs = SLIDE_DURATION_MS;
        renderSlideContent(opts);
        updateControlButtons();
        if (!(opts && opts.silent)) {
            if (state.stats && state.stats.isOngoing) WrappedAudio.playOngoing();
            else WrappedAudio.playSlide(next);
        }
        startSlideTimer();
    }

    function patchSlide1() {
        const s = state.stats;
        if (!_slideHost || !s) return;
        const isJourney = s.mode === 'journey';
        const title = isJourney ? 'Your FAST Journey' : s.title;
        const subtitle = isJourney
            ? `${s.totalSemesters} semesters. ${s.totalCourses} courses. One story.`
            : `${s.totalCourses} courses wrapped. Let us run the tape.`;
        morphSlot(_slideHost.querySelector('.ff-wr-hero-title'), title);
        morphSlot(_slideHost.querySelector('.ff-wr-lead'), subtitle);
        updatePillActive(_slideHost, '[data-wr-mode]', state.mode, 'wrMode', 'aria-pressed');
    }

    function patchSlide2() {
        const s = state.stats;
        if (!_slideHost || !s) return;
        const isJourney = s.mode === 'journey';
        const items = getSlide2Items(s);
        const activeIdx = Math.min(state.s2MetricIdx, items.length - 1);
        const cur = items[activeIdx];
        const barPct = getSlide2BarPct(cur, isJourney);
        morphNumber(_slideHost.querySelector('.ff-wr-big-num'), cur.value, cur.dec);
        morphSlot(_slideHost.querySelector('.ff-wr-caption'), cur.caption);
        const fill = _slideHost.querySelector('.ff-wr-meter-fill');
        if (fill) fill.style.width = `${barPct.toFixed(1)}%`;
        updatePillActive(_slideHost, '[data-wr-s2]', activeIdx, 'wrS2', 'aria-selected');
    }

    function patchSlide3Journey() {
        const s = state.stats;
        if (!_slideHost || !s || !s.trendPoints) return;
        const pts = s.trendPoints;
        const activeIdx = Math.min(state.s3TrendIdx, pts.length - 1);
        const active = pts[activeIdx];
        morphNumber(_slideHost.querySelector('.ff-wr-gpa-num'), active.sgpa, 2);
        morphSlot(_slideHost.querySelector('.ff-wr-caption'), `${active.name} SGPA • CGPA ${active.cgpa !== null ? active.cgpa.toFixed(2) : '—'}`);

        const targetNode = _slideHost.querySelector(`.ff-wr-spark-node[data-wr-s3-node="${activeIdx}"]`);
        const cursor = _slideHost.querySelector('.ff-wr-spark-cursor');
        if (targetNode && cursor) {
            cursor.style.transform = `translate(${targetNode.dataset.x}px, ${targetNode.dataset.y}px)`;
        }
        _slideHost.querySelectorAll('.ff-wr-spark-node').forEach((g) => {
            const isActive = parseInt(g.dataset.wrS3Node, 10) === activeIdx;
            g.classList.toggle('is-active', isActive);
            const txt = g.querySelector('text');
            if (txt) txt.setAttribute('font-weight', isActive ? '700' : '500');
        });
        updatePillActive(_slideHost, 'button[data-wr-s3-node]', activeIdx, 'wrS3Node', 'aria-pressed');
    }

    function patchSlide3Semester() {
        const s = state.stats;
        if (!_slideHost || !s) return;
        const showCgpa = state.s3GpaView === 'cgpa';
        const val = showCgpa ? s.cgpa : s.sgpa;
        const hasVal = val !== null && val !== undefined;
        const ringPct = hasVal ? Math.max(0, Math.min(100, (val / 4.0) * 100)) : 0;

        morphSlot(_slideHost.querySelector('.ff-wr-slide-title'), showCgpa ? 'Where it puts you' : 'The GPA readout');
        morphSlot(_slideHost.querySelector('.ff-wr-ring-label'), showCgpa ? 'CGPA' : 'SGPA');
        const numEl = _slideHost.querySelector('.ff-wr-ring-num');
        if (hasVal) morphNumber(numEl, val, 2);
        else if (numEl) numEl.textContent = 'LIVE';

        const arc = _slideHost.querySelector('.ff-wr-ring-arc');
        if (arc) arc.style.strokeDasharray = `${ringPct.toFixed(1)} 100`;

        const deltaHtml = (!showCgpa && s.sgpaDelta !== null && Math.abs(s.sgpaDelta) >= 0.01)
            ? `<div class="ff-wr-delta-badge">${s.sgpaDelta > 0 ? '+' : ''}${s.sgpaDelta.toFixed(2)} vs ${esc(s.prevSemName || 'prev term')}</div>`
            : `<p class="ff-wr-caption">${hasVal ? (showCgpa ? 'Cumulative standing across all graded semesters.' : `${s.semCredits} credit hours weighted this term.`) : 'Final grades are still rolling in.'}</p>`;
        morphSlot(_slideHost.querySelector('.ff-wr-ring-sub'), deltaHtml, true);
        updatePillActive(_slideHost, '[data-wr-s3-view]', state.s3GpaView, 'wrS3View', 'aria-selected');
    }

    function patchSlide4() {
        const s = state.stats;
        if (!_slideHost || !s) return;
        const list = s.topCourses || [];
        if (list.length === 0) return;
        const activeIdx = Math.min(state.s4CourseIdx, list.length - 1);
        const c = list[activeIdx];
        const detailText = [
            c.code || '',
            `${c.crhrs} cr`,
            c.pct !== null ? `${c.pct}% total` : `${c.points.toFixed(2)} pts`,
            s.mode === 'journey' && c.semName ? c.semName : ''
        ].filter(Boolean).join(' · ');

        morphSlot(_slideHost.querySelector('.ff-wr-crown-grade'), c.grade);
        morphSlot(_slideHost.querySelector('.ff-wr-crown-name'), c.name);
        morphSlot(_slideHost.querySelector('.ff-wr-caption'), detailText);
        updatePillActive(_slideHost, '[data-wr-s4]', activeIdx, 'wrS4', 'aria-selected');
    }

    function patchSlide5Course() {
        const s = state.stats;
        if (!_slideHost || !s || !s.attendance) return;
        const list = s.attendance.courses || [];
        if (list.length === 0) return;
        const activeIdx = Math.min(state.s5CourseIdx, list.length - 1);
        const cur = list[activeIdx];
        const statusText = cur.pct >= 99.9
            ? 'Perfect 100% streak. Zero missed classes.'
            : cur.pct < 80
                ? `Below the 80% line (${cur.absentHours}h absent of ${cur.totalHours}h).`
                : cur.pct <= 84
                    ? `Living on the edge at ${cur.pct.toFixed(1)}%.`
                    : `${cur.presentHours}h attended out of ${cur.totalHours}h conducted.`;

        morphNumber(_slideHost.querySelector('.ff-wr-big-num'), cur.pct, 1, '', '%');
        morphSlot(_slideHost.querySelector('.ff-wr-crown-name'), cur.name);
        morphSlot(_slideHost.querySelector('.ff-wr-caption'), statusText);
        updatePillActive(_slideHost, '[data-wr-s5-course]', activeIdx, 'wrS5Course', 'aria-pressed');
    }

    function patchSlide5Grade() {
        const s = state.stats;
        if (!_slideHost || !s) return;
        const breakdown = s.gradeBreakdown || [];
        if (breakdown.length === 0) return;
        const activeIdx = Math.min(state.s5GradeIdx, breakdown.length - 1);
        const bucket = breakdown[activeIdx];
        const html = `<strong>${esc(bucket.label)}</strong> &mdash; ${bucket.courses.slice(0, 4).map(c => esc(c.code || c.name)).join(', ')}${bucket.courses.length > 4 ? ` +${bucket.courses.length - 4} more` : ''}`;
        updatePillActive(_slideHost, '.ff-wr-bar-col[data-wr-s5-grade]', activeIdx, 'wrS5Grade', 'aria-selected');
        morphSlot(_slideHost.querySelector('.ff-wr-bucket-detail'), html, true);
    }

    function patchSlide6() {
        const s = state.stats;
        if (!_slideHost || !s || !s.persona) return;
        const evList = s.persona.evidence && s.persona.evidence.length > 0 ? s.persona.evidence : ['Verified FAST transcript'];
        const activeIdx = Math.min(state.s6EvidenceIdx, evList.length - 1);
        morphSlot(_slideHost.querySelector('.ff-wr-evidence-readout'), evList[activeIdx]);
        updatePillActive(_slideHost, '[data-wr-s6]', activeIdx, 'wrS6', 'aria-selected');
    }

    function patchSlide7Theme() {
        if (!_slideHost || !state.stats) return;
        const canvas = _slideHost.querySelector('#ff-wr-share-canvas');
        const frame = _slideHost.querySelector('.ff-wr-poster-frame');
        if (canvas) {
            renderShareCardCanvas(canvas, state.stats, state.shareTheme, state.studentName);
        }
        if (frame) {
            frame.classList.remove('ff-wr-poster-pulse');
            void frame.offsetWidth;
            frame.classList.add('ff-wr-poster-pulse');
        }
        updatePillActive(_slideHost, '[data-wr-card-theme]', state.shareTheme, 'wrCardTheme', 'aria-pressed');
    }

    function switchMode(newMode) {
        if (newMode === state.mode) return;
        if (newMode === 'journey' && state.semesters.length <= 1) return;
        WrappedAudio.playTap();
        const wasOngoing = Boolean(state.stats && state.stats.isOngoing);
        state.mode = newMode;
        state.s2MetricIdx = 0;
        state.s3TrendIdx = 0;
        state.s4CourseIdx = 0;
        state.sPlotTab = 0;
        state.s5GradeIdx = 0;
        state.s5CourseIdx = 0;
        state.s6EvidenceIdx = 0;
        state.stats = computeCurrentStats();
        const nowOngoing = Boolean(state.stats && state.stats.isOngoing);
        if (state.slideIdx === 0 && !wasOngoing && !nowOngoing && _slideHost && _slideHost.querySelector('.ff-wr-hero-title')) {
            patchSlide1();
        } else {
            renderSlideContent({ patchOnly: true, skipBg: !wasOngoing && !nowOngoing });
        }
        updateControlButtons();
        if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
        if (newMode === 'semester') kickOffBackgroundEnrichment();
    }

    function kickOffBackgroundEnrichment() {
        const sem = state.semesters[state.activeSemIdx];
        if (!sem || !sem.name) return;
        const token = ++_fetchToken;

        const marksPromise = (typeof window.ffFetchMarksForTranscriptSemester === 'function')
            ? window.ffFetchMarksForTranscriptSemester(sem.name).then(res => {
                if (res && res.ok && Array.isArray(res.marksData) && window.FFWrappedStats) {
                    return window.FFWrappedStats.computeMarksEnrichment(res.marksData);
                }
                return null;
            }).catch(() => null)
            : Promise.resolve(null);

        const attPromise = fetchAttendanceForSemester(sem.name, state.studentId).catch(() => null);

        Promise.allSettled([marksPromise, attPromise]).then(([mRes, aRes]) => {
            if (token !== _fetchToken || !state.open) return;
            let changed = false;
            if (mRes.status === 'fulfilled' && mRes.value) {
                state.marksEnrichment = mRes.value;
                changed = true;
            }
            if (aRes.status === 'fulfilled' && aRes.value) {
                state.attendanceEnrichment = aRes.value;
                changed = true;
            }
            if (changed) {
                state.stats = computeCurrentStats();
                if (state.slideIdx === SLIDE_COUNT - 1) {
                    patchSlide7Theme();
                } else if ([1, 3, 4, 5, 6].includes(state.slideIdx)) {
                    renderSlideContent({ patchOnly: true, skipBg: true });
                }
            }
        });
    }

    function handleDownloadPng() {
        if (!state.stats) return;
        const off = document.createElement('canvas');
        renderShareCardCanvas(off, state.stats, state.shareTheme, state.studentName);
        const safeName = String(state.stats.title || 'Wrapped').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
        off.toBlob((blob) => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `ReFlex-Wrapped-${safeName || 'Summary'}.png`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            WrappedAudio.playSuccess();
        }, 'image/png');
    }

    function handleCopyImage(btn) {
        if (!state.stats) return;
        const off = document.createElement('canvas');
        renderShareCardCanvas(off, state.stats, state.shareTheme, state.studentName);
        const markDone = (label) => {
            WrappedAudio.playSuccess();
            if (!btn) return;
            const orig = btn.innerHTML;
            btn.innerHTML = `${ICONS.check}<span>${label}</span>`;
            setTimeout(() => { if (btn.isConnected) btn.innerHTML = orig; }, 1600);
        };
        off.toBlob((blob) => {
            if (!blob) return;
            if (typeof ClipboardItem !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.write === 'function') {
                const item = new ClipboardItem({ 'image/png': blob });
                navigator.clipboard.write([item])
                    .then(() => markDone('Copied PNG'))
                    .catch(() => handleDownloadPng());
            } else {
                handleDownloadPng();
            }
        }, 'image/png');
    }

    function handleStageClick(e) {
        if (e.detail > 0) {
            const clickedBtn = e.target.closest('button, [role="button"]');
            if (clickedBtn && typeof clickedBtn.blur === 'function') clickedBtn.blur();
        }
        const jumpBtn = e.target.closest('[data-wr-jump-sem]');
        if (jumpBtn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            const targetIdx = parseInt(jumpBtn.dataset.wrJumpSem, 10);
            if (Number.isInteger(targetIdx) && targetIdx >= 0 && targetIdx < state.semesters.length) {
                state.mode = 'semester';
                state.activeSemIdx = targetIdx;
                state.marksEnrichment = null;
                state.attendanceEnrichment = null;
                state.stats = computeCurrentStats();
                goToSlide(0);
                kickOffBackgroundEnrichment();
            }
            return;
        }
        const modeBtn = e.target.closest('[data-wr-mode]');
        if (modeBtn) {
            e.stopPropagation();
            switchMode(modeBtn.dataset.wrMode);
            return;
        }
        const s2Btn = e.target.closest('[data-wr-s2]');
        if (s2Btn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.s2MetricIdx = parseInt(s2Btn.dataset.wrS2, 10) || 0;
            patchSlide2();
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const s3ViewBtn = e.target.closest('[data-wr-s3-view]');
        if (s3ViewBtn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.s3GpaView = s3ViewBtn.dataset.wrS3View;
            patchSlide3Semester();
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const s3Node = e.target.closest('[data-wr-s3-node]');
        if (s3Node) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.s3TrendIdx = parseInt(s3Node.dataset.wrS3Node, 10) || 0;
            patchSlide3Journey();
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const s4Btn = e.target.closest('[data-wr-s4]');
        if (s4Btn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.s4CourseIdx = parseInt(s4Btn.dataset.wrS4, 10) || 0;
            patchSlide4();
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const plotBtn = e.target.closest('[data-wr-plot]');
        if (plotBtn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.sPlotTab = parseInt(plotBtn.dataset.wrPlot, 10) || 0;
            patchSlidePlotTwist();
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const s5TabBtn = e.target.closest('[data-wr-s5-tab]');
        if (s5TabBtn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.s5Tab = s5TabBtn.dataset.wrS5Tab;
            renderSlideContent({ patchOnly: true, skipBg: true });
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const s5CourseBtn = e.target.closest('[data-wr-s5-course]');
        if (s5CourseBtn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.s5CourseIdx = parseInt(s5CourseBtn.dataset.wrS5Course, 10) || 0;
            patchSlide5Course();
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const s5GradeBtn = e.target.closest('[data-wr-s5-grade]');
        if (s5GradeBtn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.s5GradeIdx = parseInt(s5GradeBtn.dataset.wrS5Grade, 10) || 0;
            patchSlide5Grade();
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const s6Btn = e.target.closest('[data-wr-s6]');
        if (s6Btn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.s6EvidenceIdx = parseInt(s6Btn.dataset.wrS6, 10) || 0;
            patchSlide6();
            if (!state.paused) startSlideTimer(SLIDE_DURATION_MS);
            return;
        }
        const themeBtn = e.target.closest('[data-wr-card-theme]');
        if (themeBtn) {
            e.stopPropagation();
            WrappedAudio.playTap();
            state.shareTheme = themeBtn.dataset.wrCardTheme;
            patchSlide7Theme();
            return;
        }
        const actionBtn = e.target.closest('[data-wr-action]');
        if (actionBtn) {
            e.stopPropagation();
            const act = actionBtn.dataset.wrAction;
            if (act === 'close') close();
            else if (act === 'next') goToSlide(state.slideIdx + 1);
            else if (act === 'prev') goToSlide(state.slideIdx - 1);
            else if (act === 'replay') goToSlide(0);
            else if (act === 'download') handleDownloadPng();
            else if (act === 'copy') handleCopyImage(actionBtn);
            else if (act === 'toggle-mute') {
                WrappedAudio.setMuted(!WrappedAudio.isMuted());
                updateControlButtons();
            } else if (act === 'toggle-pause') {
                state.paused = !state.paused;
                if (state.paused) pauseTimer();
                else startSlideTimer(_remainingMs);
                updateControlButtons();
            }
            return;
        }

        // Ignore taps inside interactive controls / poster canvas / ongoing screen
        if (state.stats && state.stats.isOngoing) return;
        if (e.target.closest('button, a, canvas, .ff-wr-topbar')) return;

        // Story tap zones: left 30% = prev, right 70% = next
        const rect = _stage.getBoundingClientRect();
        const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
        if (relX < 0.30) {
            if (state.slideIdx > 0) goToSlide(state.slideIdx - 1);
        } else if (state.slideIdx < SLIDE_COUNT - 1) {
            goToSlide(state.slideIdx + 1);
        }
    }

    function open(opts) {
        if (!opts || !Array.isArray(opts.semesters) || opts.semesters.length === 0) return;
        if (!window.FFWrappedStats) return;

        close(); // clean any previous session
        _lastTriggerEl = document.activeElement;
        state.open = true;
        state.semesters = opts.semesters;
        state.activeSemIdx = Number.isInteger(opts.activeSemIdx)
            ? Math.max(0, Math.min(opts.semesters.length - 1, opts.activeSemIdx))
            : opts.semesters.length - 1;
        state.mode = (opts.mode === 'journey' && opts.semesters.length > 1) ? 'journey' : 'semester';
        state.studentName = opts.studentName || 'Student';
        state.studentId = opts.studentId || 'default';
        state.slideIdx = 0;
        state.paused = false;
        state.s2MetricIdx = 0;
        state.s3GpaView = 'sgpa';
        state.s3TrendIdx = 0;
        state.s4CourseIdx = 0;
        state.sPlotTab = 0;
        state.s5Tab = 'auto';
        state.s5GradeIdx = 0;
        state.s5CourseIdx = 0;
        state.s6EvidenceIdx = 0;
        state.marksEnrichment = opts.marksData ? window.FFWrappedStats.computeMarksEnrichment(opts.marksData) : null;
        state.attendanceEnrichment = opts.attendanceCourses ? window.FFWrappedStats.computeAttendanceEnrichment(opts.attendanceCourses) : null;
        state.stats = computeCurrentStats();

        WrappedAudio.unlock();

        _backdrop = document.createElement('div');
        _backdrop.id = 'ff-wrapped-backdrop';
        _backdrop.className = 'ff-wr-backdrop';
        _backdrop.setAttribute('role', 'dialog');
        _backdrop.setAttribute('aria-modal', 'true');
        _backdrop.setAttribute('aria-label', 'ReFlex Wrapped');
        _backdrop.dataset.wrSlide = '0';

        _backdrop.innerHTML = `
            <div class="ff-wr-stage" data-wr-slide="0" data-wr-dir="next" data-wr-persona="plum">
                ${buildDimensionalBgStage()}
                <div class="ff-wr-topbar">
                    <div class="ff-wr-progress-row" aria-hidden="true">
                        ${Array.from({ length: SLIDE_COUNT }, () => `<span class="ff-wr-progress-seg"><span class="ff-wr-progress-fill"></span></span>`).join('')}
                    </div>
                    <div class="ff-wr-controls">
                        <span class="ff-wr-brand">ReFlex Wrapped</span>
                        <div class="ff-wr-ctrl-group">
                            <button type="button" class="ff-wr-icon-btn" data-wr-action="toggle-mute" aria-label="Mute audio" title="Mute">${ICONS.soundOn}</button>
                            <button type="button" class="ff-wr-icon-btn" data-wr-action="toggle-pause" aria-label="Pause auto-advance" title="Pause (Space)">${ICONS.pause}</button>
                            <button type="button" class="ff-wr-icon-btn" data-wr-action="close" aria-label="Close Wrapped" title="Close (Esc)">${ICONS.close}</button>
                        </div>
                    </div>
                </div>
                <div class="ff-wr-slide-host"></div>
                <div class="ff-wr-nav-arrows">
                    <button type="button" class="ff-wr-edge-btn" data-wr-action="prev" aria-label="Previous slide">${ICONS.arrowLeft}</button>
                    <button type="button" class="ff-wr-edge-btn" data-wr-action="next" aria-label="Next slide">${ICONS.arrowRight}</button>
                </div>
            </div>`;

        _backdrop.addEventListener('click', (e) => {
            if (e.target === _backdrop) close();
        });

        _stage = _backdrop.querySelector('.ff-wr-stage');
        _bgWorlds = _backdrop.querySelector('.ff-wr-bg-worlds');
        _slideHost = _backdrop.querySelector('.ff-wr-slide-host');
        _progressFills = Array.from(_backdrop.querySelectorAll('.ff-wr-progress-fill'));

        // Subtle desktop pointer parallax on background depth planes only (rAF-coalesced + cached rect)
        _stageRect = null;
        _parallaxPending = null;
        _parallaxEnterHandler = () => {
            if (_stage) _stageRect = _stage.getBoundingClientRect();
        };
        _resizeHandler = () => {
            _stageRect = null;
        };
        _parallaxHandler = (e) => {
            if (!_bgWorlds || !_stage) return;
            if (!_stageRect) _stageRect = _stage.getBoundingClientRect();
            _parallaxPending = { x: e.clientX, y: e.clientY };
            if (!_parallaxRaf) {
                _parallaxRaf = requestAnimationFrame(() => {
                    _parallaxRaf = null;
                    if (!_bgWorlds || !_stageRect || !_parallaxPending) return;
                    const r = _stageRect;
                    const px = Math.max(-1, Math.min(1, ((_parallaxPending.x - r.left) / Math.max(1, r.width)) * 2 - 1));
                    const py = Math.max(-1, Math.min(1, ((_parallaxPending.y - r.top) / Math.max(1, r.height)) * 2 - 1));
                    _bgWorlds.style.setProperty('--wr-px', px.toFixed(3));
                    _bgWorlds.style.setProperty('--wr-py', py.toFixed(3));
                });
            }
        };
        _parallaxLeaveHandler = () => {
            if (_parallaxRaf) {
                cancelAnimationFrame(_parallaxRaf);
                _parallaxRaf = null;
            }
            _parallaxPending = null;
            if (!_bgWorlds) return;
            _bgWorlds.style.setProperty('--wr-px', '0');
            _bgWorlds.style.setProperty('--wr-py', '0');
        };
        _stage.addEventListener('pointerenter', _parallaxEnterHandler);
        _stage.addEventListener('pointermove', _parallaxHandler);
        _stage.addEventListener('pointerleave', _parallaxLeaveHandler);
        window.addEventListener('resize', _resizeHandler);

        _stage.addEventListener('click', handleStageClick);
        _stage.addEventListener('pointerdown', (e) => {
            if (e.target.closest('button, a, canvas')) return;
            _touchStartX = e.clientX;
            _touchStartY = e.clientY;
            _holdPaused = true;
            pauseTimer();
        });
        _stage.addEventListener('pointerup', (e) => {
            if (!_holdPaused) return;
            _holdPaused = false;
            if (state.stats && state.stats.isOngoing) return;
            const dx = e.clientX - _touchStartX;
            const dy = e.clientY - _touchStartY;
            if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                if (dx < 0 && state.slideIdx < SLIDE_COUNT - 1) goToSlide(state.slideIdx + 1);
                else if (dx > 0 && state.slideIdx > 0) goToSlide(state.slideIdx - 1);
                return;
            }
            if (!state.paused) startSlideTimer(_remainingMs);
        });
        _stage.addEventListener('pointercancel', () => {
            _holdPaused = false;
            if (!state.paused) startSlideTimer(_remainingMs);
        });

        _keyHandler = (e) => {
            if (!state.open) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                close();
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                if (state.stats && state.stats.isOngoing) return;
                if (state.slideIdx < SLIDE_COUNT - 1) goToSlide(state.slideIdx + 1);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                if (state.stats && state.stats.isOngoing) return;
                if (state.slideIdx > 0) goToSlide(state.slideIdx - 1);
            } else if (e.key === ' ' && !e.target.closest('button')) {
                e.preventDefault();
                if (state.stats && state.stats.isOngoing) return;
                state.paused = !state.paused;
                if (state.paused) pauseTimer();
                else startSlideTimer(_remainingMs);
                updateControlButtons();
            } else if (e.key === 'Tab') {
                const focusables = Array.from(_backdrop.querySelectorAll('button:not([disabled]), [tabindex="0"]'));
                if (focusables.length === 0) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };
        document.addEventListener('keydown', _keyHandler, true);

        _visHandler = () => {
            if (document.visibilityState === 'hidden') {
                WrappedAudio.suspend();
                pauseTimer();
            } else if (state.open && !state.paused && !_holdPaused) {
                startSlideTimer(_remainingMs);
            }
        };
        document.addEventListener('visibilitychange', _visHandler);

        document.body.appendChild(_backdrop);
        goToSlide(0, { initial: true });

        if (!opts.skipAutoFetch) {
            kickOffBackgroundEnrichment();
        }
    }

    function close() {
        state.open = false;
        _fetchToken++;
        clearTimers();
        clearTimeout(_morphTimer);
        _morphTimer = null;
        if (_parallaxRaf) {
            cancelAnimationFrame(_parallaxRaf);
            _parallaxRaf = null;
        }
        _parallaxPending = null;
        _stageRect = null;
        WrappedAudio.suspend();
        if (_stage && _parallaxEnterHandler) {
            _stage.removeEventListener('pointerenter', _parallaxEnterHandler);
        }
        if (_stage && _parallaxHandler) {
            _stage.removeEventListener('pointermove', _parallaxHandler);
        }
        if (_stage && _parallaxLeaveHandler) {
            _stage.removeEventListener('pointerleave', _parallaxLeaveHandler);
        }
        if (_resizeHandler) {
            window.removeEventListener('resize', _resizeHandler);
            _resizeHandler = null;
        }
        _parallaxEnterHandler = null;
        _parallaxHandler = null;
        _parallaxLeaveHandler = null;
        if (_keyHandler) {
            document.removeEventListener('keydown', _keyHandler, true);
            _keyHandler = null;
        }
        if (_visHandler) {
            document.removeEventListener('visibilitychange', _visHandler);
            _visHandler = null;
        }
        if (_backdrop) {
            _backdrop.remove();
            _backdrop = null;
        }
        _stage = null;
        _bgWorlds = null;
        _slideHost = null;
        _progressFills = [];
        _previewCanvas = null;
        if (_lastTriggerEl && _lastTriggerEl.isConnected && typeof _lastTriggerEl.focus === 'function') {
            try { _lastTriggerEl.focus({ preventScroll: true }); } catch (e) {}
        }
        _lastTriggerEl = null;
    }

    window.ffWrapped = { open, close, isOpen: () => state.open };
})();
