// ff-preload.js — Minimal synchronous pre-paint setup (document_start)
// Applies veil and cached theme/UI classes before first paint with zero heavy work.
(function() {
    'use strict';
    try {
        const path = location.pathname.toLowerCase();
        if (path.startsWith('/cdn-cgi/')) return;

        const root = document.documentElement;
        if (!root) return;

        let uiEnabled = true;
        try {
            uiEnabled = localStorage.getItem('ff_ui_enabled') !== 'false';
        } catch (e) {}

        if (uiEnabled) {
            root.classList.add('ff-enabled');
            const url = location.href.toLowerCase();
            if (url.includes('marks') || url.includes('transcript')) {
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
            }
        } catch (e) {}
    } catch (e) {}
})();
