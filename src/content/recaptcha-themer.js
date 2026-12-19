(function() {
    function markRenderedTheme(container, theme) {
        try {
            const el = typeof container === 'string' ? document.getElementById(container) : container;
            if (el && el.dataset) {
                el.dataset.ffRenderedTheme = theme;
            }
        } catch (e) {}
    }

    // Monkey-patch grecaptcha.render
    function patchRecaptcha() {
        if (window.grecaptcha && window.grecaptcha.render && !window.grecaptcha._ffPatched) {
            const originalRender = window.grecaptcha.render;
            window.grecaptcha.render = function(container, options, inherit) {
                const isDark = document.documentElement.classList.contains('ff-dark');
                const targetTheme = isDark ? 'dark' : ((options && options.theme) || 'light');
                if (isDark) {
                    options = options || {};
                    options.theme = 'dark';
                }
                const widgetId = originalRender.call(this, container, options, inherit);
                markRenderedTheme(container, targetTheme);
                return widgetId;
            };
            window.grecaptcha._ffPatched = true;
        }
    }

    // Watch for grecaptcha object creation
    let _grecaptcha = window.grecaptcha;
    Object.defineProperty(window, 'grecaptcha', {
        get: function() { return _grecaptcha; },
        set: function(val) {
            _grecaptcha = val;
            patchRecaptcha();
        },
        configurable: true
    });
    patchRecaptcha();

    // Monkey-patch turnstile.render for direct Turnstile usage
    function patchTurnstile() {
        if (window.turnstile && window.turnstile.render && !window.turnstile._ffPatched) {
            const originalRender = window.turnstile.render;
            window.turnstile.render = function(container, options) {
                const isDark = document.documentElement.classList.contains('ff-dark');
                const targetTheme = isDark ? 'dark' : ((options && options.theme) || 'light');
                if (isDark) {
                    options = options || {};
                    options.theme = 'dark';
                }
                const widgetId = originalRender.call(this, container, options);
                markRenderedTheme(container, targetTheme);
                return widgetId;
            };
            window.turnstile._ffPatched = true;
        }
    }

    try {
        let _turnstile = window.turnstile;
        const tsDesc = Object.getOwnPropertyDescriptor(window, 'turnstile');
        if (!tsDesc || tsDesc.configurable) {
            Object.defineProperty(window, 'turnstile', {
                get: function() { return _turnstile; },
                set: function(val) {
                    _turnstile = val;
                    patchTurnstile();
                },
                configurable: true
            });
        }
        patchTurnstile();
    } catch (e) {}

    function removeExistingTurnstile(el) {
        if (window.turnstile && typeof window.turnstile.remove === 'function') {
            try { window.turnstile.remove(el); } catch (_) {}
        }
    }

    function applyThemeToWidgets(isDark, opts) {
        const allowRemount = Boolean(opts && opts.allowRemount);
        const targetTheme = isDark ? 'dark' : 'light';

        document.querySelectorAll('.g-recaptcha').forEach(el => {
            if (el.dataset && el.dataset.ffRenderedTheme === targetTheme && el.childElementCount > 0) {
                return;
            }

            if (el.childElementCount > 0) {
                if (!allowRemount) {
                    if (typeof el.hasAttribute !== 'function' || !el.hasAttribute('data-theme')) {
                        el.setAttribute('data-theme', targetTheme);
                    }
                    return;
                }
                if (window.grecaptcha && window.grecaptcha.render) {
                    const sitekey = el.getAttribute('data-sitekey');
                    if (sitekey) {
                        try {
                            removeExistingTurnstile(el);
                            const newEl = el.cloneNode(false);
                            newEl.setAttribute('data-theme', targetTheme);
                            if (newEl.dataset) newEl.dataset.ffRenderedTheme = targetTheme;
                            el.parentNode.replaceChild(newEl, el);

                            const renderOpts = { sitekey: sitekey, theme: targetTheme };
                            const cb = el.getAttribute('data-callback');
                            const expCb = el.getAttribute('data-expired-callback');
                            const errCb = el.getAttribute('data-error-callback');
                            const size = el.getAttribute('data-size');
                            const tabindex = el.getAttribute('data-tabindex');
                            if (cb) renderOpts.callback = typeof window[cb] === 'function' ? window[cb] : cb;
                            if (expCb) renderOpts['expired-callback'] = typeof window[expCb] === 'function' ? window[expCb] : expCb;
                            if (errCb) renderOpts['error-callback'] = typeof window[errCb] === 'function' ? window[errCb] : errCb;
                            if (size) renderOpts.size = size;
                            if (tabindex) renderOpts.tabindex = tabindex;

                            window.grecaptcha.render(newEl, renderOpts);
                        } catch (err) {
                            console.error('ReFlex: Could not re-render ReCAPTCHA', err);
                        }
                    }
                }
            } else {
                el.setAttribute('data-theme', targetTheme);
                if (el.dataset) delete el.dataset.ffRenderedTheme;
            }
        });

        try {
            document.querySelectorAll('.cf-turnstile').forEach(el => {
                if (el.dataset && el.dataset.ffRenderedTheme === targetTheme && el.childElementCount > 0) {
                    return;
                }
                if (el.childElementCount === 0) {
                    el.setAttribute('data-theme', targetTheme);
                    if (el.dataset) delete el.dataset.ffRenderedTheme;
                    return;
                }
                if (!allowRemount) {
                    if (typeof el.hasAttribute !== 'function' || !el.hasAttribute('data-theme')) {
                        el.setAttribute('data-theme', targetTheme);
                    }
                    return;
                }
                if (window.turnstile && typeof window.turnstile.render === 'function') {
                    const sitekey = el.getAttribute('data-sitekey');
                    if (sitekey) {
                        try {
                            removeExistingTurnstile(el);
                            const newEl = el.cloneNode(false);
                            newEl.setAttribute('data-theme', targetTheme);
                            if (newEl.dataset) newEl.dataset.ffRenderedTheme = targetTheme;
                            el.parentNode.replaceChild(newEl, el);

                            const renderOpts = { sitekey: sitekey, theme: targetTheme };
                            const cb = el.getAttribute('data-callback');
                            const expCb = el.getAttribute('data-expired-callback');
                            const errCb = el.getAttribute('data-error-callback');
                            const size = el.getAttribute('data-size');
                            const tabindex = el.getAttribute('data-tabindex');
                            if (cb) renderOpts.callback = typeof window[cb] === 'function' ? window[cb] : cb;
                            if (expCb) renderOpts['expired-callback'] = typeof window[expCb] === 'function' ? window[expCb] : expCb;
                            if (errCb) renderOpts['error-callback'] = typeof window[errCb] === 'function' ? window[errCb] : errCb;
                            if (size) renderOpts.size = size;
                            if (tabindex) renderOpts.tabindex = tabindex;

                            window.turnstile.render(newEl, renderOpts);
                        } catch (err) {
                            console.error('ReFlex: Could not re-render Turnstile', err);
                        }
                    }
                }
            });
        } catch (_) {}
    }

    // Safe re-render when theme changes (try/catch handles Firefox Xray Vision on e.detail)
    window.addEventListener('ff-theme-changed', (e) => {
        let isDark;
        try {
            isDark = (e && e.detail && typeof e.detail.isDark === 'boolean')
                ? e.detail.isDark
                : document.documentElement.classList.contains('ff-dark');
        } catch (_) {
            isDark = document.documentElement.classList.contains('ff-dark');
        }
        applyThemeToWidgets(Boolean(isDark), { allowRemount: true });
    });

    // Apply immediately on load if theme is already dark without tearing down already-mounted widgets
    if (document.documentElement.classList.contains('ff-dark')) {
        applyThemeToWidgets(true, { allowRemount: false });
    }
})();
