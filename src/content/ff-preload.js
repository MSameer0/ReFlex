// ff-preload.js — Minimal synchronous pre-paint setup (document_start)
// Applies veil and cached theme/UI classes before first paint with zero heavy work.
(function() {
    'use strict';
    try {
        const path = location.pathname.toLowerCase();
        if (path.startsWith('/cdn-cgi/')) return;

        const root = document.documentElement;
        if (!root) return;

        if (typeof navigator !== 'undefined' && /\bFirefox\//.test(navigator.userAgent || '')) {
            root.classList.add('ff-firefox');
        }

        let uiEnabled = true;
        try {
            uiEnabled = localStorage.getItem('ff_ui_enabled') !== 'false';
        } catch (e) {}

        if (uiEnabled) {
            root.classList.add('ff-enabled');
            const url = location.href.toLowerCase();
            const route = (location.pathname + location.hash)
                .replace(/#/g, '')
                .replace(/^\/+/, '')
                .replace(/\/+$/, '')
                .split('?')[0]
                .toLowerCase();
            const isMarks = route === 'student/marks' || route === 'student/studentmarks' || (route.includes('marks') && !route.includes('plo'));
            const isTranscript = route === 'student/transcript' || route === 'transcript';
            if (isMarks || isTranscript) {
                root.classList.add('ff-veil-native');
            }
            if (!path.includes('/login') && !url.includes('/login')) {
                try {
                    if (localStorage.getItem('ff_sidebar_collapsed') === 'true') {
                        root.classList.add('ff-sidebar-collapsed');
                    }
                    if (localStorage.getItem('ff_sidebar_fixed_mode') !== 'false') {
                        root.classList.add('ff-sidebar-fixed-mode');
                    }
                } catch (e) {}
            }
        }

        try {
            if (localStorage.getItem('ff_theme') === 'dark') {
                root.classList.add('ff-dark');
                if ((path.includes('/login') || location.href.toLowerCase().includes('/login')) && typeof MutationObserver === 'function') {
                    const stampDarkCaptcha = (node) => {
                        if (!node || node.nodeType !== 1) return;
                        try {
                            if (node.matches && node.matches('.g-recaptcha, .cf-turnstile') && !node.hasAttribute('data-theme')) {
                                node.setAttribute('data-theme', 'dark');
                            }
                            if (node.querySelectorAll) {
                                node.querySelectorAll('.g-recaptcha:not([data-theme]), .cf-turnstile:not([data-theme])').forEach(el => {
                                    el.setAttribute('data-theme', 'dark');
                                });
                            }
                        } catch (e) {}
                    };
                    const captchaObserver = new MutationObserver((mutations) => {
                        for (const m of mutations) {
                            if (!m.addedNodes) continue;
                            for (const n of m.addedNodes) {
                                stampDarkCaptcha(n);
                            }
                        }
                    });
                    stampDarkCaptcha(root);
                    captchaObserver.observe(root, { childList: true, subtree: true });
                    const stopCaptchaObserver = () => {
                        try { captchaObserver.disconnect(); } catch (e) {}
                    };
                    if (typeof document.addEventListener === 'function') {
                        document.addEventListener('DOMContentLoaded', stopCaptchaObserver, { once: true });
                    }
                    if (typeof setTimeout === 'function') {
                        setTimeout(stopCaptchaObserver, 5000);
                    }
                }
            }
        } catch (e) {}
    } catch (e) {}
})();
