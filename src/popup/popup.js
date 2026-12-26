document.addEventListener('DOMContentLoaded', () => {
    const versionDisplay = document.getElementById('versionDisplay');
    if (versionDisplay) {
        const manifest = chrome.runtime.getManifest();
        versionDisplay.textContent = `v${manifest.version}`;
    }
    const loginSection = document.getElementById('loginSection');
    const loggedInSection = document.getElementById('loggedInSection');
    const loginBtn = document.getElementById('loginBtn');
    const logoutBtn = document.getElementById('logoutBtn');
    const userEmailDisplay = document.getElementById('userEmailDisplay');
    const autoSignInCard = document.getElementById('autoSignInCard');
    const autoSignInRollDisplay = document.getElementById('autoSignInRollDisplay');
    const clearAutoSignInBtn = document.getElementById('clearAutoSignInBtn');

    function updateAutoSignInUI(meta) {
        if (!autoSignInCard) return;
        const active = Boolean(meta && meta.enabled && typeof meta.roll === 'string' && meta.roll.trim());
        if (active) {
            autoSignInCard.style.display = 'flex';
            if (autoSignInRollDisplay) autoSignInRollDisplay.textContent = `✓ ${meta.roll}`;
        } else {
            autoSignInCard.style.display = 'none';
            if (autoSignInRollDisplay) autoSignInRollDisplay.textContent = '';
        }
    }

    function resetLoginBtn() {
        if (!loginBtn) return;
        loginBtn.disabled = false;
        loginBtn.textContent = 'Login with Google';
        loginBtn.style.backgroundColor = '';
    }

    function updateLoginUI(email) {
        if (email) {
            loginSection.style.display = 'none';
            loggedInSection.style.display = 'flex';
            userEmailDisplay.textContent = email;
        } else {
            resetLoginBtn();
            loginSection.style.display = 'flex';
            loggedInSection.style.display = 'none';
            userEmailDisplay.textContent = '';
        }
    }



    // Check if user is logged in and whether Auto Sign-In / secondary alerts are active
    const alertAttendanceToggle = document.getElementById('alertAttendanceToggle');
    const alertFeesToggle = document.getElementById('alertFeesToggle');

    chrome.storage.local.get(['userEmail', 'ff_remember_meta', 'ff_alert_attendance', 'ff_alert_fees'], (result) => {
        if (result.userEmail) {
            updateLoginUI(result.userEmail);
        }
        updateAutoSignInUI(result.ff_remember_meta || null);
        if (alertAttendanceToggle) alertAttendanceToggle.checked = result.ff_alert_attendance !== false;
        if (alertFeesToggle) alertFeesToggle.checked = result.ff_alert_fees !== false;
    });

    if (alertAttendanceToggle) {
        alertAttendanceToggle.addEventListener('change', () => {
            chrome.storage.local.set({ ff_alert_attendance: Boolean(alertAttendanceToggle.checked) });
        });
    }
    if (alertFeesToggle) {
        alertFeesToggle.addEventListener('change', () => {
            chrome.storage.local.set({ ff_alert_fees: Boolean(alertFeesToggle.checked) });
        });
    }

    // Gracefully handle platforms without chrome.identity (e.g., Firefox for Android)
    const hasIdentityApi = typeof chrome !== 'undefined' && chrome.identity && typeof chrome.identity.launchWebAuthFlow === 'function';
    if (!hasIdentityApi && loginBtn) {
        loginBtn.style.display = 'none';
        const descEl = loginSection ? loginSection.querySelector('.setting-desc') : null;
        if (descEl) {
            descEl.textContent = 'Email notifications are available on desktop Chrome, Edge, and Firefox.';
        }
    }

    if (chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== 'local') return;
            if (changes.userEmail) {
                updateLoginUI(changes.userEmail.newValue || null);
            }
            if (changes.ff_remember_meta) {
                updateAutoSignInUI(changes.ff_remember_meta.newValue || null);
            }
        });
    }

    if (clearAutoSignInBtn) {
        clearAutoSignInBtn.addEventListener('click', () => {
            clearAutoSignInBtn.disabled = true;
            const done = () => {
                clearAutoSignInBtn.disabled = false;
                updateAutoSignInUI(null);
            };
            try {
                chrome.runtime.sendMessage({ action: 'FF_LOGIN_CLEAR_SAVED' }, () => {
                    if (chrome.runtime && chrome.runtime.lastError) {
                        chrome.storage.local.remove(['ff_login_vault_v1', 'ff_login_vault_pending_v1', 'ff_remember_meta'], done);
                        return;
                    }
                    done();
                });
            } catch (e) {
                chrome.storage.local.remove(['ff_login_vault_v1', 'ff_login_vault_pending_v1', 'ff_remember_meta'], done);
            }
        });
    }

    // Login button logic (delegated to background service worker across all browsers so closing the popup never aborts token exchange)
    function showLoginError() {
        loginBtn.textContent = 'Error Authenticating';
        loginBtn.style.backgroundColor = 'var(--danger-color)';
        setTimeout(() => {
            resetLoginBtn();
        }, 3000);
    }

    loginBtn.addEventListener('click', () => {
        loginBtn.disabled = true;
        loginBtn.textContent = 'Authenticating securely...';

        try {
            chrome.runtime.sendMessage({ action: 'LOGIN_OAUTH' }, (res) => {
                if (chrome.runtime.lastError || !res) {
                    console.error('Auth Error:', (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'No response from background');
                    showLoginError();
                    return;
                }
                if (res.ok && res.userEmail) {
                    loginBtn.textContent = `✓ Logged in as: ${res.userEmail}`;
                    loginBtn.style.backgroundColor = 'var(--success-color)';
                    loginBtn.disabled = true;
                    updateLoginUI(res.userEmail);
                } else {
                    console.error('Auth Error:', res.error || 'Unknown error');
                    showLoginError();
                }
            });
        } catch (err) {
            console.error('Auth Error:', err);
            showLoginError();
        }
    });

    // Logout logic (delegated to background service worker to prevent refresh races and URL token leaks)
    logoutBtn.addEventListener('click', () => {
        logoutBtn.disabled = true;
        chrome.runtime.sendMessage({ action: 'LOGOUT_OAUTH' }, () => {
            if (chrome.runtime.lastError) {
                chrome.storage.local.remove(['userEmail', 'isLoggedIn', 'authToken', 'tokenExpiry', 'refreshToken', 'emailLinkedStudentScope', 'pending_email_queue', 'email_queue_start_time'], () => {
                    logoutBtn.disabled = false;
                    updateLoginUI(null);
                });
                return;
            }
            logoutBtn.disabled = false;
            updateLoginUI(null);
        });
    });



    // Top-left Campus Run mini-game toggle
    const playGameBtn = document.getElementById('playGameBtn');
    const popupGameSlot = document.getElementById('popupGameSlot');

    function closePopupGame() {
        document.body.classList.remove('ff-ee-popup-playing');
        if (playGameBtn) playGameBtn.classList.remove('is-active');
        if (window.ffEasterEggs && typeof window.ffEasterEggs.stopGame === 'function') {
            window.ffEasterEggs.stopGame();
        }
        if (popupGameSlot) popupGameSlot.innerHTML = '';
    }

    if (playGameBtn && popupGameSlot) {
        playGameBtn.addEventListener('click', () => {
            if (document.body.classList.contains('ff-ee-popup-playing')) {
                closePopupGame();
                return;
            }
            if (!window.ffEasterEggs || typeof window.ffEasterEggs.mountPopupGame !== 'function') return;
            document.body.classList.add('ff-ee-popup-playing');
            playGameBtn.classList.add('is-active');
            popupGameSlot.innerHTML = '';
            const mounted = window.ffEasterEggs.mountPopupGame(popupGameSlot, {
                onHide: closePopupGame
            });
            if (mounted && mounted.shell) {
                mounted.engaged = true;
                try { mounted.shell.focus({ preventScroll: true }); } catch (e) {}
            }
        });
    }

    // Replay Tutorial logic
    const replayBtn = document.getElementById('replayBtn');
    const replayNotice = document.getElementById('replayNotice');
    const replayNoticeText = document.getElementById('replayNoticeText');
    const replayNoticeBtn = document.getElementById('replayNoticeBtn');
    const replayNoticeClose = document.getElementById('replayNoticeClose');
    let cachedMarksUrl = null;

    chrome.storage.local.get(['ff_marks_url'], (res) => {
        if (res && typeof res.ff_marks_url === 'string' && res.ff_marks_url.startsWith('https://flexstudent.nu.edu.pk/')) {
            cachedMarksUrl = res.ff_marks_url;
        }
    });

    function showReplayNotice(message, { isWarn = false, showOpenMarks = false } = {}) {
        if (!replayNotice || !replayNoticeText) return;
        replayNoticeText.textContent = message;
        replayNotice.classList.toggle('is-warn', isWarn);
        replayNotice.style.display = 'flex';
        if (replayNoticeBtn) {
            replayNoticeBtn.textContent = cachedMarksUrl ? 'Open Flex Marks' : 'Open Flex Portal';
            replayNoticeBtn.style.display = showOpenMarks ? 'inline-block' : 'none';
        }
        if (replayBtn) {
            replayBtn.style.color = isWarn ? 'var(--danger-color)' : 'var(--accent-color)';
            setTimeout(() => { replayBtn.style.color = ''; }, 2000);
        }
    }

    if (replayNoticeClose && replayNotice) {
        replayNoticeClose.addEventListener('click', () => {
            replayNotice.style.display = 'none';
        });
    }

    if (replayNoticeBtn) {
        replayNoticeBtn.addEventListener('click', () => {
            chrome.tabs.create({ url: cachedMarksUrl || 'https://flexstudent.nu.edu.pk/' });
            window.close();
        });
    }

    if (replayBtn) {
        replayBtn.addEventListener('click', () => {
            closePopupGame();
            if (replayNotice) replayNotice.style.display = 'none';
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                if (!tabs || !tabs[0]) {
                    showReplayNotice('Open the Flex Marks page to replay the tutorial.', { isWarn: true, showOpenMarks: true });
                    return;
                }

                chrome.tabs.sendMessage(tabs[0].id, { action: 'REPLAY_TUTORIAL' })
                    .then((res) => {
                        if (res && res.ok) {
                            window.close();
                            return;
                        }
                        const reason = res?.reason || 'not_on_marks';
                        if (reason === 'not_logged_in') {
                            showReplayNotice('Please log in to Flex and open the Marks page to start the tutorial.', { isWarn: true });
                        } else if (reason === 'cloudflare') {
                            showReplayNotice('Complete the Flex security check and open the Marks page to start the tutorial.', { isWarn: true });
                        } else if (reason === 'ui_disabled') {
                            showReplayNotice('ReFlex UI is turned off. Enable the ReFlex toggle in the Flex top bar to replay the tutorial.', { isWarn: true });
                        } else if (reason === 'no_marks') {
                            showReplayNotice('No assessments are loaded in this semester yet. Open a semester with marks to start the tutorial.', { isWarn: true });
                        } else if (reason === 'marks_loading') {
                            showReplayNotice('Marks are still loading. Wait a moment and try again.');
                        } else {
                            showReplayNotice('Open the Flex Marks page to replay the tutorial.', { isWarn: true, showOpenMarks: true });
                        }
                    })
                    .catch(() => {
                        // Receiving end does not exist (e.g., not on flexstudent.nu.edu.pk or page needs refresh)
                        showReplayNotice('Open the Flex Marks page to replay the tutorial.', { isWarn: true, showOpenMarks: true });
                    });
            });
        });
    }
});
