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
    const autoSignInInactiveSection = document.getElementById('autoSignInInactiveSection');
    const autoSignInActiveSection = document.getElementById('autoSignInActiveSection');
    const autoSignInRollDisplay = document.getElementById('autoSignInRollDisplay');
    const clearAutoSignInBtn = document.getElementById('clearAutoSignInBtn');

    function updateAutoSignInUI(meta) {
        if (!autoSignInInactiveSection || !autoSignInActiveSection) return;
        const active = Boolean(meta && meta.enabled && typeof meta.roll === 'string' && meta.roll.trim());
        if (active) {
            autoSignInInactiveSection.style.display = 'none';
            autoSignInActiveSection.style.display = 'flex';
            if (autoSignInRollDisplay) autoSignInRollDisplay.textContent = meta.roll;
        } else {
            autoSignInInactiveSection.style.display = 'flex';
            autoSignInActiveSection.style.display = 'none';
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



    // Check if user is logged in and whether Auto Sign-In is active
    chrome.storage.local.get(['userEmail', 'ff_remember_meta'], (result) => {
        if (result.userEmail) {
            updateLoginUI(result.userEmail);
        }
        updateAutoSignInUI(result.ff_remember_meta || null);
    });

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

    // Login button logic
    const OAUTH_CLIENT_ID = '650320840540-bjo54gekj5o1m0s5cmekiq6c86op2f5e.apps.googleusercontent.com';
    const shouldUseBackgroundOAuth = /\b(Edg|Firefox)\//.test(navigator.userAgent || '');

    function runInlineOAuthFlow() {
        const stateBytes = new Uint8Array(16);
        crypto.getRandomValues(stateBytes);
        const oauthState = Array.from(stateBytes, b => b.toString(16).padStart(2, '0')).join('');

        const redirectUri = `https://${chrome.runtime.id}.chromiumapp.org/`;
        const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth' +
            `?client_id=${encodeURIComponent(OAUTH_CLIENT_ID)}` +
            `&redirect_uri=${encodeURIComponent(redirectUri)}` +
            `&response_type=code` +
            `&access_type=offline` +
            `&prompt=consent` +
            `&state=${encodeURIComponent(oauthState)}` +
            `&scope=${encodeURIComponent('https://www.googleapis.com/auth/userinfo.email')}`;
        
        chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true }, async (redirectUrl) => {
            if (chrome.runtime.lastError || !redirectUrl) {
                const errMsg = chrome.runtime.lastError ? chrome.runtime.lastError.message : 'Unknown error';
                console.error('Auth Error:', errMsg);
                
                loginBtn.textContent = 'Error (See Console)';
                loginBtn.style.backgroundColor = 'var(--danger-color)';
                setTimeout(() => {
                    resetLoginBtn();
                }, 3000);
                return;
            }

            try {
                // Parse the authorization code and validate state nonce
                const params = new URL(redirectUrl).searchParams;
                if (params.get('state') !== oauthState) {
                    throw new Error("OAuth state mismatch");
                }
                const code = params.get('code');
                if (!code) throw new Error("No authorization code returned");

                // Exchange the code for tokens via Cloudflare Worker
                const tokenResponse = await fetch('https://reflex-notifier.shayanasim-dev.workers.dev/api/auth', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        client_id: OAUTH_CLIENT_ID,
                        redirect_uri: redirectUri,
                        code: code
                    })
                });

                if (!tokenResponse.ok) {
                    const errTxt = await tokenResponse.text();
                    throw new Error("Worker token exchange failed: " + errTxt);
                }

                const tokenData = await tokenResponse.json();
                const accessToken = tokenData.access_token;
                const refreshToken = tokenData.refresh_token;
                const expiresIn = tokenData.expires_in || 3599;

                if (!accessToken) throw new Error("No access token returned from worker");

                // Fetch the user's email using the access token
                const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                    headers: { 'Authorization': 'Bearer ' + accessToken }
                });
                
                const userInfo = await userInfoResponse.json();
                const userEmail = userInfo.email;
                if (!userEmail) throw new Error("Email not found");
                
                // Store token + expiry + refresh token so the background script can stay logged in
                chrome.storage.local.get(['ff_auth_epoch', 'refreshToken', 'userEmail'], (prev) => {
                    const savedRefresh = refreshToken || (prev && prev.userEmail === userEmail ? prev.refreshToken : undefined);
                    const payload = {
                        isLoggedIn: true,
                        userEmail: userEmail,
                        authToken: accessToken,
                        tokenExpiry: Date.now() + (expiresIn * 1000),
                        ff_auth_epoch: (Number(prev && prev.ff_auth_epoch) || 0) + 1
                    };
                    if (savedRefresh) payload.refreshToken = savedRefresh;
                    chrome.storage.local.set(payload, () => {
                        loginBtn.textContent = `✓ Logged in as: ${userEmail}`;
                        loginBtn.style.backgroundColor = 'var(--success-color)';
                        loginBtn.disabled = true;
                        updateLoginUI(userEmail);
                    });
                });

            } catch (err) {
                console.error("Secure OAuth Error:", err);
                loginBtn.textContent = 'Error Authenticating';
                loginBtn.style.backgroundColor = 'var(--danger-color)';
                setTimeout(() => {
                    resetLoginBtn();
                }, 3000);
            }
        });
    }

    loginBtn.addEventListener('click', () => {
        loginBtn.disabled = true;
        loginBtn.textContent = 'Authenticating securely...';

        if (shouldUseBackgroundOAuth) {
            try {
                chrome.runtime.sendMessage({ action: 'LOGIN_OAUTH' }, (res) => {
                    if (chrome.runtime.lastError || !res) {
                        runInlineOAuthFlow();
                        return;
                    }
                    if (res.ok && res.userEmail) {
                        loginBtn.textContent = `✓ Logged in as: ${res.userEmail}`;
                        loginBtn.style.backgroundColor = 'var(--success-color)';
                        loginBtn.disabled = true;
                        updateLoginUI(res.userEmail);
                    } else {
                        console.error('Auth Error:', res.error || 'Unknown error');
                        loginBtn.textContent = 'Error Authenticating';
                        loginBtn.style.backgroundColor = 'var(--danger-color)';
                        setTimeout(() => {
                            resetLoginBtn();
                        }, 3000);
                    }
                });
            } catch (err) {
                runInlineOAuthFlow();
            }
            return;
        }

        runInlineOAuthFlow();
    });

    // Logout logic (delegated to background service worker to prevent refresh races and URL token leaks)
    logoutBtn.addEventListener('click', () => {
        logoutBtn.disabled = true;
        chrome.runtime.sendMessage({ action: 'LOGOUT_OAUTH' }, () => {
            if (chrome.runtime.lastError) {
                chrome.storage.local.remove(['userEmail', 'isLoggedIn', 'authToken', 'tokenExpiry', 'refreshToken', 'pending_email_queue', 'email_queue_start_time'], () => {
                    logoutBtn.disabled = false;
                    updateLoginUI(null);
                });
                return;
            }
            logoutBtn.disabled = false;
            updateLoginUI(null);
        });
    });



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
