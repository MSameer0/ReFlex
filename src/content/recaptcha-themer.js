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

    function applyThemeToWidgets(isDark) {
        document.querySelectorAll('.g-recaptcha').forEach(el => {
            const targetTheme = isDark ? 'dark' : 'light';

            if (el.dataset && el.dataset.ffRenderedTheme === targetTheme && el.childElementCount > 0) {
                return;
            }

            if (window.grecaptcha && window.grecaptcha.render && el.childElementCount > 0) {
                const sitekey = el.getAttribute('data-sitekey');
                if (sitekey) {
                    try {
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
            } else {
                el.setAttribute('data-theme', targetTheme);
                if (el.dataset) delete el.dataset.ffRenderedTheme;
            }
        });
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
        applyThemeToWidgets(Boolean(isDark));
    });

    // Apply immediately on load if theme is already dark without broadcasting global event
    if (document.documentElement.classList.contains('ff-dark')) {
        applyThemeToWidgets(true);
    }
})();
