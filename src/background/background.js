// background.js — ReFlex 24/7 Keep-Alive & Grade Tracker

const SNAP_PREFIX = 'ff_snap_';
const BADGE_EXPIRY_MS = 3 * 24 * 60 * 60 * 1000;

chrome.runtime.onInstalled.addListener(() => {
    setupAlarm();
    
    // Set the Tally form as the uninstall feedback URL
    chrome.runtime.setUninstallURL("https://tally.so/r/LZexW1");
});

chrome.runtime.onStartup.addListener(() => {
    setupAlarm();
});

function setupAlarm() {
    chrome.alarms.create('gradeCheck', { periodInMinutes: 15 });
    chrome.alarms.create('secondaryAlertCheck', { delayInMinutes: 5, periodInMinutes: 360 });
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "gradeCheck") {
        // 1. Process any pending emails independently of the Flex session
        processEmailQueue();
        
        // 2. Attempt to fetch new grades from the background
        checkGradesInBackground();
    } else if (alarm.name === "secondaryAlertCheck") {
        storageLocalGet(['ff_active_student_id']).then((st) => {
            return checkSecondaryAlertsInBackground((st && st.ff_active_student_id) || 'default');
        }).catch(() => {});
    } else if (alarm.name === "emailQueueCheck") {
        processEmailQueue();
    } else if (alarm.name === "closeOffscreen") {
        closeOffscreenIfIdle();
    }
});

let diffQueue = Promise.resolve();
let emailQueueChain = Promise.resolve();
let emailSendInFlight = false;

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timeoutId);
    }
}

function notifyEmailAuthExpired() {
    chrome.storage.local.get(['email_auth_notified_time'], (res) => {
        const lastNotified = (res && res.email_auth_notified_time) || 0;
        if (Date.now() - lastNotified > 12 * 60 * 60 * 1000) { // 12 hours cooldown
            chrome.storage.local.set({ email_auth_notified_time: Date.now() });
            chrome.notifications.create({
                type: 'basic',
                iconUrl: (chrome.runtime && typeof chrome.runtime.getURL === 'function')
                    ? chrome.runtime.getURL('assets/icons/reflex-icon-128.png')
                    : 'assets/icons/reflex-icon-128.png',
                title: 'ReFlex Email Alert',
                message: 'Failed to send email: Your Google session expired. Please open the ReFlex popup to log in again.'
            });
        }
    });
}

function storageLocalGet(keys) {
    return new Promise((resolve) => {
        chrome.storage.local.get(keys, (res) => {
            if (chrome.runtime.lastError) {
                console.warn('ReFlex Background: Storage read failed.', chrome.runtime.lastError.message);
                resolve({});
                return;
            }
            resolve(res || {});
        });
    });
}

function storageLocalSet(values) {
    return new Promise((resolve, reject) => {
        chrome.storage.local.set(values, () => {
            if (chrome.runtime.lastError) {
                console.warn('ReFlex Background: Storage write failed.', chrome.runtime.lastError.message);
                reject(new Error(chrome.runtime.lastError.message));
                return;
            }
            resolve(true);
        });
    });
}

function storageLocalRemove(keys) {
    return new Promise((resolve, reject) => {
        chrome.storage.local.remove(keys, () => {
            if (chrome.runtime.lastError) {
                console.warn('ReFlex Background: Storage remove failed.', chrome.runtime.lastError.message);
                reject(new Error(chrome.runtime.lastError.message));
                return;
            }
            resolve(true);
        });
    });
}

function runEmailQueueMutation(task) {
    const nextMutation = emailQueueChain.catch(() => {}).then(task);
    emailQueueChain = nextMutation.catch((e) => {
        console.error('ReFlex Background: Email queue mutation failed.', e);
    });
    return nextMutation;
}

// ── Encrypted Local Login Vault ("Remember me" Auto Sign-In) ─────────────
const LOGIN_VAULT_DB_NAME = 'ff_login_vault_db';
const LOGIN_VAULT_STORE = 'keys';
const LOGIN_VAULT_KEY_ID = 'aes_gcm_v1';
const LOGIN_VAULT_STORAGE_KEY = 'ff_login_vault_v1';
const LOGIN_VAULT_PENDING_KEY = 'ff_login_vault_pending_v1';
const LOGIN_VAULT_META_KEY = 'ff_remember_meta';
const LOGIN_VAULT_PENDING_TTL_MS = 2 * 60 * 1000;

let loginVaultQueue = Promise.resolve();

function runLoginVaultOp(task) {
    const next = loginVaultQueue.catch(() => {}).then(task);
    loginVaultQueue = next.catch((e) => {
        console.warn('ReFlex Background: Login vault operation failed.', e && e.message ? e.message : e);
    });
    return next;
}

function isFlexOriginUrl(url) {
    return typeof url === 'string' && url.startsWith('https://flexstudent.nu.edu.pk/');
}

function isFlexLoginUrl(url) {
    if (!isFlexOriginUrl(url)) return false;
    try {
        return new URL(url).pathname.toLowerCase().includes('/login');
    } catch (e) {
        return false;
    }
}

function isExtensionPopupSender(sender) {
    if (!sender || sender.tab) return false;
    const url = sender.url;
    return typeof url === 'string' && (url.startsWith('chrome-extension://') || url.startsWith('moz-extension://'));
}

function getSenderUrl(sender) {
    if (sender && typeof sender.url === 'string' && sender.url.trim()) {
        return sender.url;
    }
    if (sender && sender.tab && typeof sender.tab.url === 'string' && sender.tab.url.trim()) {
        return sender.tab.url;
    }
    return '';
}

function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
}

function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
        out[i] = bin.charCodeAt(i);
    }
    return out;
}

function openLoginVaultDb() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.open !== 'function') {
            reject(new Error('IndexedDB unavailable'));
            return;
        }
        const req = indexedDB.open(LOGIN_VAULT_DB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(LOGIN_VAULT_STORE)) {
                db.createObjectStore(LOGIN_VAULT_STORE);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('Failed to open vault DB'));
    });
}

async function getOrCreateVaultKey(createIfMissing = true) {
    const subtle = (typeof crypto !== 'undefined' && crypto && crypto.subtle) ? crypto.subtle : null;
    if (!subtle) throw new Error('WebCrypto unavailable');

    const db = await openLoginVaultDb();
    try {
        const existing = await new Promise((resolve, reject) => {
            const tx = db.transaction(LOGIN_VAULT_STORE, 'readonly');
            const req = tx.objectStore(LOGIN_VAULT_STORE).get(LOGIN_VAULT_KEY_ID);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error || new Error('Vault key read failed'));
        });
        if (existing) return existing;
        if (!createIfMissing) return null;

        const key = await subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
        await new Promise((resolve, reject) => {
            const tx = db.transaction(LOGIN_VAULT_STORE, 'readwrite');
            const req = tx.objectStore(LOGIN_VAULT_STORE).put(key, LOGIN_VAULT_KEY_ID);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error || req.error || new Error('Vault key write failed'));
        });
        return key;
    } finally {
        try { db.close(); } catch (e) {}
    }
}

async function deleteVaultKey() {
    try {
        const db = await openLoginVaultDb();
        try {
            if (!db.objectStoreNames.contains(LOGIN_VAULT_STORE)) return;
            await new Promise((resolve) => {
                const tx = db.transaction(LOGIN_VAULT_STORE, 'readwrite');
                tx.objectStore(LOGIN_VAULT_STORE).delete(LOGIN_VAULT_KEY_ID);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            });
        } finally {
            try { db.close(); } catch (e) {}
        }
    } catch (e) {}
}

async function encryptLoginSecret(roll, password) {
    const key = await getOrCreateVaultKey(true);
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const plaintext = new TextEncoder().encode(JSON.stringify({ roll, password }));
    const cipherBuf = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        plaintext
    );
    return {
        roll,
        iv: bytesToBase64(iv),
        ciphertext: bytesToBase64(new Uint8Array(cipherBuf))
    };
}

async function decryptLoginSecretDetailed(record) {
    if (!record || typeof record.iv !== 'string' || typeof record.ciphertext !== 'string') {
        return { status: 'corrupt' };
    }
    let key = null;
    let keyReadErr = null;
    const retryDelays = [200, 500];
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        try {
            key = await getOrCreateVaultKey(false);
            keyReadErr = null;
            break;
        } catch (err) {
            keyReadErr = err;
            if (attempt < retryDelays.length) {
                await new Promise(r => setTimeout(r, retryDelays[attempt]));
            }
        }
    }
    if (keyReadErr) {
        return { status: 'transient' };
    }
    if (!key) {
        return { status: 'corrupt' };
    }
    try {
        const iv = base64ToBytes(record.iv);
        const data = base64ToBytes(record.ciphertext);
        const plainBuf = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv },
            key,
            data
        );
        const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
        if (!parsed || typeof parsed.roll !== 'string' || typeof parsed.password !== 'string' || !parsed.roll || !parsed.password) {
            return { status: 'corrupt' };
        }
        return { status: 'ok', roll: parsed.roll, password: parsed.password };
    } catch (e) {
        return { status: 'corrupt' };
    }
}

async function decryptLoginSecret(record) {
    const res = await decryptLoginSecretDetailed(record);
    return res.status === 'ok' ? { roll: res.roll, password: res.password } : null;
}

async function clearLoginVaultAll() {
    await storageLocalRemove([LOGIN_VAULT_STORAGE_KEY, LOGIN_VAULT_PENDING_KEY, LOGIN_VAULT_META_KEY]).catch(() => {});
    await deleteVaultKey();
}

// We can also allow the popup or content script to trigger actions
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (sender && sender.id && sender.id !== chrome.runtime.id) return;

    if (request.action === 'FF_LOGIN_STAGE_PENDING') {
        const senderUrl = getSenderUrl(sender);
        if (!isFlexLoginUrl(senderUrl) || (sender && sender.tab && sender.tab.incognito)) {
            sendResponse({ ok: false });
            return;
        }
        const roll = typeof request.roll === 'string' ? request.roll.trim() : '';
        const password = typeof request.password === 'string' ? request.password : '';
        if (!roll || roll.length > 64 || !password || password.length > 256 || /^[-_\s]+$/.test(roll)) {
            sendResponse({ ok: false });
            return;
        }
        runLoginVaultOp(async () => {
            const encrypted = await encryptLoginSecret(roll, password);
            await storageLocalSet({
                [LOGIN_VAULT_PENDING_KEY]: {
                    ...encrypted,
                    createdAt: Date.now()
                }
            });
            return { ok: true };
        }).then(res => sendResponse(res)).catch(() => sendResponse({ ok: false }));
        return true;
    } else if (request.action === 'FF_LOGIN_COMMIT_PENDING') {
        const senderUrl = getSenderUrl(sender);
        if (!isFlexOriginUrl(senderUrl) || isFlexLoginUrl(senderUrl) || (sender && sender.tab && sender.tab.incognito)) {
            sendResponse({ ok: false, committed: false });
            return;
        }
        runLoginVaultOp(async () => {
            const res = await storageLocalGet([LOGIN_VAULT_PENDING_KEY]);
            const pending = res && res[LOGIN_VAULT_PENDING_KEY];
            const isFresh = pending && typeof pending.createdAt === 'number' && (Date.now() - pending.createdAt) <= LOGIN_VAULT_PENDING_TTL_MS;
            if (!isFresh) {
                if (pending) await storageLocalRemove([LOGIN_VAULT_PENDING_KEY]).catch(() => {});
                return { ok: true, committed: false };
            }
            const verified = await decryptLoginSecretDetailed(pending);
            if (verified.status === 'transient') {
                return { ok: false, committed: false, retryable: true };
            }
            if (verified.status !== 'ok') {
                await storageLocalRemove([LOGIN_VAULT_PENDING_KEY]).catch(() => {});
                return { ok: true, committed: false };
            }
            await storageLocalSet({
                [LOGIN_VAULT_STORAGE_KEY]: {
                    roll: pending.roll,
                    iv: pending.iv,
                    ciphertext: pending.ciphertext,
                    updatedAt: Date.now()
                },
                [LOGIN_VAULT_META_KEY]: {
                    enabled: true,
                    roll: pending.roll
                }
            });
            await storageLocalRemove([LOGIN_VAULT_PENDING_KEY]).catch(() => {});
            return { ok: true, committed: true, roll: pending.roll };
        }).then(res => sendResponse(res)).catch(() => sendResponse({ ok: false, committed: false }));
        return true;
    } else if (request.action === 'FF_LOGIN_GET_SAVED') {
        const senderUrl = getSenderUrl(sender);
        if (!isFlexLoginUrl(senderUrl) || (sender && sender.tab && sender.tab.incognito)) {
            sendResponse({ ok: false, hasSaved: false });
            return;
        }
        runLoginVaultOp(async () => {
            const res = await storageLocalGet([LOGIN_VAULT_STORAGE_KEY]);
            const record = res && res[LOGIN_VAULT_STORAGE_KEY];
            if (!record) return { ok: true, hasSaved: false };
            const decrypted = await decryptLoginSecretDetailed(record);
            if (decrypted.status === 'transient') {
                return { ok: false, hasSaved: false, retryable: true };
            }
            if (decrypted.status !== 'ok') {
                await clearLoginVaultAll();
                return { ok: true, hasSaved: false };
            }
            return { ok: true, hasSaved: true, roll: decrypted.roll, password: decrypted.password };
        }).then(res => sendResponse(res)).catch(() => sendResponse({ ok: false, hasSaved: false }));
        return true;
    } else if (request.action === 'FF_LOGIN_DISCARD_PENDING') {
        const senderUrl = getSenderUrl(sender);
        if (!isFlexOriginUrl(senderUrl)) {
            sendResponse({ ok: false });
            return;
        }
        runLoginVaultOp(async () => {
            await storageLocalRemove([LOGIN_VAULT_PENDING_KEY]).catch(() => {});
            return { ok: true };
        }).then(res => sendResponse(res)).catch(() => sendResponse({ ok: false }));
        return true;
    } else if (request.action === 'FF_LOGIN_CLEAR_SAVED') {
        const senderUrl = getSenderUrl(sender);
        if (!isFlexOriginUrl(senderUrl) && !isExtensionPopupSender(sender)) {
            sendResponse({ ok: false });
            return;
        }
        runLoginVaultOp(async () => {
            await clearLoginVaultAll();
            return { ok: true };
        }).then(res => sendResponse(res)).catch(() => sendResponse({ ok: false }));
        return true;
    }

    if (request.action === 'LOGIN_OAUTH') {
        try {
            if (!chrome.identity || typeof chrome.identity.launchWebAuthFlow !== 'function') {
                sendResponse({ ok: false, error: 'Identity API unavailable' });
                return;
            }
            const stateBytes = new Uint8Array(16);
            crypto.getRandomValues(stateBytes);
            const oauthState = Array.from(stateBytes, b => b.toString(16).padStart(2, '0')).join('');

            const redirectUri = (typeof chrome.identity.getRedirectURL === 'function')
                ? chrome.identity.getRedirectURL()
                : `https://${chrome.runtime.id}.chromiumapp.org/`;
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
                    sendResponse({ ok: false, error: errMsg });
                    return;
                }

                try {
                    const params = new URL(redirectUrl).searchParams;
                    if (params.get('state') !== oauthState) {
                        throw new Error('OAuth state mismatch');
                    }
                    const code = params.get('code');
                    if (!code) throw new Error('No authorization code returned');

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
                        throw new Error('Worker token exchange failed: ' + errTxt);
                    }

                    const tokenData = await tokenResponse.json();
                    const accessToken = tokenData.access_token;
                    const refreshToken = tokenData.refresh_token;
                    const expiresIn = tokenData.expires_in || 3599;

                    if (!accessToken) throw new Error('No access token returned from worker');

                    const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                        headers: { 'Authorization': 'Bearer ' + accessToken }
                    });
                    const userInfo = await userInfoResponse.json();
                    const userEmail = userInfo.email;
                    if (!userEmail) throw new Error('Email not found');

                    const prev = await storageLocalGet(['ff_auth_epoch', 'refreshToken', 'userEmail']);
                    const savedRefresh = refreshToken || (prev && prev.userEmail === userEmail ? prev.refreshToken : undefined);
                    const boundScope = extractFastRollCanonical(userEmail);
                    const payload = {
                        isLoggedIn: true,
                        userEmail: userEmail,
                        authToken: accessToken,
                        tokenExpiry: Date.now() + (expiresIn * 1000),
                        ff_auth_epoch: (Number(prev && prev.ff_auth_epoch) || 0) + 1
                    };
                    if (savedRefresh) payload.refreshToken = savedRefresh;
                    if (boundScope) {
                        payload.emailLinkedStudentScope = boundScope;
                    } else {
                        await storageLocalRemove(['emailLinkedStudentScope']).catch(() => {});
                    }
                    await storageLocalSet(payload);
                    sendResponse({ ok: true, userEmail });
                } catch (err) {
                    console.error('Secure OAuth Error:', err);
                    sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
                }
            });
            return true;
        } catch (err) {
            console.error('ReFlex Background: LOGIN_OAUTH failed', err);
            sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
            return;
        }
    } else if (request.action === 'LOGOUT_OAUTH') {
        (async () => {
            try {
                const res = await storageLocalGet(['authToken', 'refreshToken', 'ff_auth_epoch']);
                const nextEpoch = (Number(res.ff_auth_epoch) || 0) + 1;
                await storageLocalSet({ ff_auth_epoch: nextEpoch });
                const tokenToRevoke = res.refreshToken || res.authToken;
                await storageLocalRemove([
                    'userEmail', 'isLoggedIn', 'authToken', 'tokenExpiry', 'refreshToken',
                    'emailLinkedStudentScope',
                    'pending_email_queue', 'email_queue_start_time',
                    'email_auth_notified_time', 'email_error_notified_time'
                ]);
                if (tokenToRevoke) {
                    fetch('https://oauth2.googleapis.com/revoke', {
                        method: 'POST',
                        mode: 'no-cors',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: new URLSearchParams({ token: tokenToRevoke }).toString()
                    }).catch(() => {});
                }
                sendResponse({ ok: true });
            } catch (e) {
                console.error('ReFlex Background: Logout cleanup failed', e);
                sendResponse({ ok: false });
            }
        })();
        return true;
    } else if (request.action === 'silentBackgroundSync') {
        const now = Date.now();
        chrome.storage.local.get(['ff_last_silent_sync'], (res) => {
            const lastSync = res.ff_last_silent_sync || 0;
            if (now - lastSync > 15000) { // 15 seconds throttle
                chrome.storage.local.set({ ff_last_silent_sync: now });
                Promise.resolve(checkGradesInBackground())
                    .finally(() => sendResponse({ status: "completed" }));
            } else {
                sendResponse({ status: "throttled" });
            }
        });
        return true;
    } else if (request.action === 'triggerBackgroundCheck') {
        Promise.resolve(checkGradesInBackground())
            .finally(() => sendResponse({ status: "completed" }));
        return true;
    } else if (request.action === 'syncSpecificSemester') {
        if (self.isManualSyncing) {
            sendResponse({ status: "locked" });
            return;
        }
        self.isManualSyncing = true;
        const sId = request.semId;
        (async () => {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 15000);
            try {
                const reqTokenObj = await chrome.storage.local.get('ff_request_token');
                const token = reqTokenObj.ff_request_token || '';
                
                const postBody = new URLSearchParams();
                if (sId !== 'unknown') {
                    postBody.append('SemId', sId);
                }
                if (token) postBody.append('__RequestVerificationToken', token);
                
                const url = (sId === 'unknown') ? 'https://flexstudent.nu.edu.pk/Student/Marks' : 'https://flexstudent.nu.edu.pk/Student/StudentMarks';
                const options = {
                    method: sId === 'unknown' ? 'GET' : 'POST',
                    credentials: 'include',
                    headers: sId === 'unknown' ? undefined : { 'Content-Type': 'application/x-www-form-urlencoded' },
                    signal: controller.signal
                };
                if (sId !== 'unknown') options.body = postBody.toString();
                
                const res = await fetch(url, options);
                clearTimeout(timeoutId);
                if (!res.ok) throw new Error('Fetch failed');
                const html = await res.text();
                if (isAuthOrChallengeHtml(res, html)) {
                    throw new Error('Session expired or verification required');
                }
                const result = await parseHtmlOffscreen(html);
                if (!result) {
                    throw new Error('Offscreen HTML parse failed');
                }
                const marksData = result.marksData || [];
                const studentId = request.studentId || result.studentId || null;
                const hasValidPortalMarkers = /no record found|id=["']?m_header["']?|id=["']?m_aside_left["']?|name=["']?semid["']?/i.test(html);
                if (marksData.length === 0 && !hasValidPortalMarkers) {
                    throw new Error('Unexpected empty marks response');
                }
                if (hasValidPortalMarkers && sId && sId !== 'unknown') {
                    const explicitSel = extractExplicitSelectedSemId(html);
                    const isExplicitFallback = Boolean(explicitSel && explicitSel !== String(sId));
                    const returnedSemOpts = result.semesterInfo && Array.isArray(result.semesterInfo.options)
                        ? result.semesterInfo.options
                        : null;
                    const missingFromReturnedLiveOpts = Boolean(
                        returnedSemOpts && returnedSemOpts.length > 0 && !returnedSemOpts.some(o => String(o.id) === String(sId))
                    );
                    if (marksData.length === 0 || isExplicitFallback || missingFromReturnedLiveOpts) {
                        const archSnap = await storageLocalGet([MARKS_ARCHIVE_KEY, 'ff_active_student_id']);
                        const archScope = resolveArchiveStudentScope(studentId, archSnap.ff_active_student_id);
                        const allArch = (archSnap[MARKS_ARCHIVE_KEY] && typeof archSnap[MARKS_ARCHIVE_KEY] === 'object') ? archSnap[MARKS_ARCHIVE_KEY] : {};
                        const bucket = getArchiveBucketForScope(allArch, archScope, archSnap.ff_active_student_id);
                        const hasArchivedTarget = Boolean(bucket && bucket.semesters && bucket.semesters[sId]);
                        const isDupOfOther = hasArchivedTarget && marksData.length > 0 && isDuplicateOfExistingSemester(marksData, sId, bucket.semesters);
                        if (hasArchivedTarget && (marksData.length === 0 || isExplicitFallback || isDupOfOther)) {
                            if (sender && sender.tab) {
                                chrome.tabs.sendMessage(sender.tab.id, {
                                    action: 'SYNC_COMPLETED',
                                    semId: sId,
                                    archivedOnly: true
                                }).catch(() => {});
                            }
                            sendResponse({ status: 'archived_only' });
                            return;
                        }
                    }
                }
                
                await (diffQueue = diffQueue.then(() => {
                    return new Promise((resolveNext) => {
                        _robustDiffAndSave(marksData, sId, request.semName || sId, studentId, () => {
                            if (sender && sender.tab) {
                                chrome.tabs.sendMessage(sender.tab.id, {
                                    action: 'SYNC_COMPLETED',
                                    semId: sId,
                                    marksData: marksData
                                }).catch(() => {});
                            }
                            resolveNext();
                        });
                    });
                }).catch(e => {
                    console.error('ReFlex Background: diffQueue recovered from syncSpecificSemester error:', e);
                    if (sender && sender.tab) {
                        chrome.tabs.sendMessage(sender.tab.id, { action: 'SYNC_COMPLETED', error: true }).catch(() => {});
                    }
                }));
                sendResponse({ status: "completed" });
            } catch (e) {
                console.error("ReFlex Sync Error", e);
                if (sender && sender.tab) {
                    chrome.tabs.sendMessage(sender.tab.id, { action: 'SYNC_COMPLETED', error: true }).catch(() => {});
                }
                sendResponse({ status: "error" });
            } finally {
                clearTimeout(timeoutId);
                self.isManualSyncing = false;
            }
        })();
        return true;
    } else if (request.action === 'markAsRead') {
        processMarkAsRead(request.uiKeys, request.queueStrings, request.semesterId || 'unknown', request.studentId || null)
            .then(() => sendResponse({ status: "processed" }))
            .catch((e) => {
                console.error("ReFlex Background: Mark as read failed", e);
                sendResponse({ status: "failed" });
            });
        return true;
    } else if (request.action === 'processDiff') {
        const semId = request.semesterId || 'unknown';
        const semName = request.semesterName || semId;
        const studentId = request.studentId || null;
        diffQueue = diffQueue.then(() => {
            return new Promise((resolveNext) => {
                try {
                    _robustDiffAndSave(request.marksData, semId, semName, studentId, (changedKeysSet, allUpdates, _hasRealChanges, archivedSemesters) => {
                        sendResponse({ changedKeys: Array.from(changedKeysSet), allUpdates, archivedSemesters: archivedSemesters || [] });
                        resolveNext();
                    });
                } catch (e) {
                    console.error("ReFlex Background: Diff failed", e);
                    sendResponse({ changedKeys: [], allUpdates: [] });
                    resolveNext();
                }
            });
        }).catch(e => console.error("ReFlex Background: diffQueue recovered from error:", e));
        return true; // Keep channel open for async
    } else if (request.action === 'PARSE_SEMESTER_HTML') {
        // Content script fetched a semester's HTML — parse it via offscreen
        parseHtmlOffscreen(request.html).then(result => {
            sendResponse(result || { marksData: null, semesterInfo: null });
        }).catch(e => {
            console.error('ReFlex Background: Semester HTML parse failed', e);
            sendResponse({ marksData: null, semesterInfo: null });
        });
        return true;
    } else if (request.action === 'GENERATE_TRANSCRIPT_PDF') {
        if (typeof chrome.offscreen === 'undefined' && typeof globalThis.ffGenerateTranscriptPdf === 'function') {
            try {
                const out = globalThis.ffGenerateTranscriptPdf(request.payload);
                sendResponse(out);
            } catch (e) {
                console.error('ReFlex Background: Direct Transcript PDF generation failed', e);
                sendResponse({ success: false, error: e.message || String(e) });
            }
            return;
        }
        sendToOffscreen({ type: 'GENERATE_TRANSCRIPT_PDF', payload: request.payload })
            .then(result => {
                sendResponse(result || { success: false, error: 'Offscreen PDF generation failed' });
            })
            .catch(e => {
                console.error('ReFlex Background: Transcript PDF generation failed', e);
                sendResponse({ success: false, error: e.message || String(e) });
            });
        return true;
    } else if (request.action === 'GET_ARCHIVED_SEMESTER') {
        const sId = request.semId ? String(request.semId) : '';
        storageLocalGet([MARKS_ARCHIVE_KEY, 'ff_active_student_id']).then(stored => {
            const allArch = (stored && stored[MARKS_ARCHIVE_KEY] && typeof stored[MARKS_ARCHIVE_KEY] === 'object')
                ? stored[MARKS_ARCHIVE_KEY]
                : {};
            const archScope = resolveArchiveStudentScope(request.studentId || null, stored?.ff_active_student_id || null);
            const bucket = getArchiveBucketForScope(allArch, archScope, stored?.ff_active_student_id || null);
            const rec = (bucket && bucket.semesters && sId) ? bucket.semesters[sId] : null;
            sendResponse({
                found: Boolean(rec),
                semId: sId,
                semName: rec ? (rec.n || sId) : sId,
                updatedAt: rec ? (rec.t || 0) : 0,
                marksData: rec ? unpackMarksSemester(rec) : [],
                archivedSemesters: summarizeArchiveBucket(bucket)
            });
        }).catch(e => {
            console.error('ReFlex Background: GET_ARCHIVED_SEMESTER failed', e);
            sendResponse({ found: false, semId: sId, semName: sId, marksData: [], archivedSemesters: [] });
        });
        return true;
    } else if (request.action === 'BACKFILL_SEMESTER_ARCHIVE') {
        if (self._isBackfillingArchive) {
            sendResponse({ status: 'locked', addedAny: false });
            return;
        }
        self._isBackfillingArchive = true;
        (async () => {
            let addedAny = false;
            let latestArchivedList = [];
            try {
                const stored = await storageLocalGet([MARKS_ARCHIVE_KEY, 'ff_active_student_id', 'ff_request_token']);
                const allArchInitial = (stored && stored[MARKS_ARCHIVE_KEY] && typeof stored[MARKS_ARCHIVE_KEY] === 'object')
                    ? stored[MARKS_ARCHIVE_KEY]
                    : {};
                const existingActive = stored?.ff_active_student_id || null;
                const archScope = resolveArchiveStudentScope(request.studentId || null, existingActive);
                const bucketInitial = getArchiveBucketForScope(allArchInitial, archScope, existingActive);
                const existingSems = (bucketInitial && bucketInitial.semesters) || {};
                const knownSemesters = { ...existingSems };
                latestArchivedList = summarizeArchiveBucket(bucketInitial);
                const probedSet = new Set((bucketInitial && Array.isArray(bucketInitial.probedEmpty)) ? bucketInitial.probedEmpty.map(String) : []);
                const token = stored?.ff_request_token || '';

                const liveOpts = Array.isArray(request.liveOptions) ? request.liveOptions : [];
                const liveIdSet = new Set(liveOpts.map(o => String(o.id)));
                const activeSemId = request.activeSemId ? String(request.activeSemId) : '';

                const candidates = [];
                const queuedIds = new Set();

                // 1. Live options not yet archived (skipping activeSemId already parsed)
                liveOpts.forEach(o => {
                    const id = String(o.id || '').trim();
                    if (!id || id === 'unknown' || id === activeSemId || existingSems[id] || queuedIds.has(id)) return;
                    queuedIds.add(id);
                    candidates.push({ id, name: String(o.name || id).trim(), isHistorical: false });
                });

                // 2. Historical Transcript semesters ONLY if Flex uses YYYY[1-3] numeric SemIds
                const usesNumericYyyyTermIds = liveOpts.some(o => {
                    const d = deriveFlexSemIdFromName(o.name);
                    return d && d.id === String(o.id || '').trim();
                });
                if (usesNumericYyyyTermIds && Array.isArray(request.transcriptSemesterNames)) {
                    const histCandidates = [];
                    request.transcriptSemesterNames.forEach(rawName => {
                        const d = deriveFlexSemIdFromName(rawName);
                        if (!d) return;
                        if (liveIdSet.has(d.id) || existingSems[d.id] || probedSet.has(d.id) || queuedIds.has(d.id)) return;
                        queuedIds.add(d.id);
                        histCandidates.push({ id: d.id, name: d.name, order: d.order, isHistorical: true });
                    });
                    histCandidates.sort((a, b) => b.order - a.order);
                    candidates.push(...histCandidates.slice(0, 8));
                }

                for (let i = 0; i < candidates.length; i++) {
                    const cand = candidates[i];
                    if (i > 0) {
                        await new Promise(r => setTimeout(r, 300));
                    }
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 12000);
                    let html = '';
                    let resOk = false;
                    let isChallenge = false;
                    try {
                        const postBody = new URLSearchParams();
                        postBody.append('SemId', cand.id);
                        if (token) postBody.append('__RequestVerificationToken', token);
                        const res = await fetch('https://flexstudent.nu.edu.pk/Student/StudentMarks', {
                            method: 'POST',
                            credentials: 'include',
                            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                            body: postBody.toString(),
                            signal: controller.signal
                        });
                        resOk = Boolean(res && res.ok);
                        if (!resOk) break;
                        html = await res.text();
                        isChallenge = isAuthOrChallengeHtml(res, html);
                        if (isChallenge) break;
                    } catch (err) {
                        break;
                    } finally {
                        clearTimeout(timeoutId);
                    }

                    const parsed = await parseHtmlOffscreen(html);
                    if (parsed && parsed.studentId && request.studentId && !isSameStudentAlias(parsed.studentId, request.studentId)) {
                        break; // Account changed mid-backfill; abort immediately
                    }
                    const parsedMarks = (parsed && Array.isArray(parsed.marksData)) ? parsed.marksData : [];
                    const explicitSel = extractExplicitSelectedSemId(html);
                    const isFallbackMismatch = Boolean(explicitSel && explicitSel !== cand.id);
                    const isDupSemester = parsedMarks.length > 0 && isDuplicateOfExistingSemester(parsedMarks, cand.id, knownSemesters);
                    if (parsedMarks.length > 0 && !isFallbackMismatch && !isDupSemester) {
                        const resolvedSid = request.studentId || (parsed && parsed.studentId) || null;
                        await (diffQueue = diffQueue.then(async () => {
                            const curStore = await storageLocalGet([MARKS_ARCHIVE_KEY, 'ff_active_student_id']);
                            const curActive = curStore?.ff_active_student_id || existingActive;
                            const archRes = applyArchiveUpdateInMemory(
                                curStore?.[MARKS_ARCHIVE_KEY],
                                resolvedSid,
                                curActive,
                                cand.id,
                                cand.name,
                                parsedMarks
                            );
                            latestArchivedList = archRes.archivedSemesters;
                            if (archRes.allArchive[archRes.archScope]?.semesters?.[cand.id]) {
                                knownSemesters[cand.id] = archRes.allArchive[archRes.archScope].semesters[cand.id];
                            }
                            if (archRes.changedArchive) {
                                await storageLocalSet({ [MARKS_ARCHIVE_KEY]: archRes.allArchive });
                                addedAny = true;
                            }
                        }).catch(e => console.error('ReFlex Background: archive backfill save failed', e)));
                    } else if (cand.isHistorical && (isFallbackMismatch || isDupSemester || /no record found|id=["']?m_header["']?|name=["']?semid["']?/i.test(html))) {
                        await (diffQueue = diffQueue.then(async () => {
                            const curStore = await storageLocalGet([MARKS_ARCHIVE_KEY, 'ff_active_student_id']);
                            const curActive = curStore?.ff_active_student_id || existingActive;
                            const archRes = applyArchiveUpdateInMemory(
                                curStore?.[MARKS_ARCHIVE_KEY],
                                request.studentId || null,
                                curActive,
                                null,
                                null,
                                null
                            );
                            const targetBucket = archRes.allArchive[archRes.archScope] || {
                                v: 1,
                                semesters: {},
                                probedEmpty: []
                            };
                            if (!targetBucket.probedEmpty.includes(cand.id)) {
                                targetBucket.probedEmpty.push(cand.id);
                                archRes.allArchive[archRes.archScope] = targetBucket;
                                await storageLocalSet({ [MARKS_ARCHIVE_KEY]: archRes.allArchive });
                            }
                        }).catch(() => {}));
                    }
                }

                if (addedAny && sender && sender.tab && sender.tab.id) {
                    chrome.tabs.sendMessage(sender.tab.id, {
                        action: 'MARKS_ARCHIVE_UPDATED',
                        archivedSemesters: latestArchivedList
                    }).catch(() => {});
                }
                sendResponse({ status: 'ok', addedAny, archivedSemesters: latestArchivedList });
            } catch (e) {
                console.error('ReFlex Background: BACKFILL_SEMESTER_ARCHIVE error', e);
                sendResponse({ status: 'error', addedAny });
            } finally {
                self._isBackfillingArchive = false;
            }
        })();
        return true;
    }
});

const EMAIL_MAX_DIGEST_ITEMS = 35;
const EMAIL_MAX_MESSAGE_CHARS = 3600;

function normalizeEmailQueueIdentity(entry) {
    return String(entry || '').trim().replace(/\s*\((?:NEW|UPDATED)\)\s*$/i, '');
}

function buildEmailDigestPayload(items) {
    if (!Array.isArray(items) || items.length === 0) return '';
    const cleaned = items
        .map(s => String(s || '').replace(/<br\s*\/?>/gi, ' / ').trim().slice(0, 220))
        .filter(Boolean);
    if (cleaned.length === 0) return '';

    const included = [];
    let charCount = 0;
    for (let i = 0; i < cleaned.length; i++) {
        const line = cleaned[i];
        const sepLen = included.length === 0 ? 0 : 4;
        const remainingAfter = cleaned.length - (i + 1);
        const reserveForSummary = remainingAfter > 0 ? 64 : 0;
        if (
            included.length >= EMAIL_MAX_DIGEST_ITEMS ||
            charCount + sepLen + line.length + reserveForSummary > EMAIL_MAX_MESSAGE_CHARS
        ) {
            break;
        }
        included.push(line);
        charCount += sepLen + line.length;
    }
    const omitted = cleaned.length - included.length;
    if (omitted > 0) {
        included.push(`...and ${omitted} more update${omitted === 1 ? '' : 's'} on Flex Portal`);
    }
    return included.join('<br>');
}

function evaluateEmailStudentScope(explicitStudent, fallbackScope, userEmail, linkedScopeRaw) {
    if (!userEmail || typeof userEmail !== 'string') {
        return { canQueue: false, adoptScope: null };
    }
    const liveCanonical = explicitStudent ? resolveArchiveStudentScope(explicitStudent, null) : 'default';
    const currentCanonical = liveCanonical !== 'default'
        ? liveCanonical
        : resolveArchiveStudentScope(fallbackScope, null);
    const emailRoll = extractFastRollCanonical(userEmail);
    if (emailRoll) {
        const canQueue = (currentCanonical === 'default' || currentCanonical === emailRoll);
        const adoptScope = (linkedScopeRaw !== emailRoll) ? emailRoll : null;
        return { canQueue, adoptScope };
    }
    const linked = resolveArchiveStudentScope(linkedScopeRaw, null);
    if (!linked || linked === 'default') {
        return {
            canQueue: true,
            adoptScope: liveCanonical !== 'default' ? liveCanonical : null
        };
    }
    const canQueue = (currentCanonical === 'default' || isMatchingArchiveScopeKey(linked, currentCanonical));
    return { canQueue, adoptScope: null };
}

function clearSentItemsFromEmailQueue(itemsSent) {
    return runEmailQueueMutation(async () => {
        const qRes = await storageLocalGet(['pending_email_queue']);
        const currentQueue = Array.isArray(qRes.pending_email_queue) ? qRes.pending_email_queue : [];
        const sentSet = new Set(Array.isArray(itemsSent) ? itemsSent : []);
        const remainingQueue = currentQueue.filter(item => !sentSet.has(item));

        if (remainingQueue.length > 0) {
            await storageLocalSet({
                pending_email_queue: remainingQueue,
                email_queue_start_time: Date.now()
            });
            chrome.alarms.create('emailQueueCheck', { delayInMinutes: 30 });
        } else {
            await storageLocalRemove(['pending_email_queue', 'email_queue_start_time']);
        }
    });
}

function processMarkAsRead(uiKeys, queueStrings, semesterId, studentId = null) {
    uiKeys = Array.isArray(uiKeys) ? uiKeys : [];
    queueStrings = Array.isArray(queueStrings) ? queueStrings : [];
    const removeIds = new Set(queueStrings.map(normalizeEmailQueueIdentity).filter(Boolean));

    // 1. Remove from Email Queue (matching base identity so NEW + UPDATED variants are both pruned)
    const queueRemoval = runEmailQueueMutation(async () => {
        const res = await storageLocalGet(['pending_email_queue']);
        if (res.pending_email_queue && res.pending_email_queue.length > 0) {
            const newQueue = res.pending_email_queue.filter(item => !removeIds.has(normalizeEmailQueueIdentity(item)));
            
            if (newQueue.length === 0) {
                // If queue is now empty, delete it and the timer
                await storageLocalRemove(['pending_email_queue', 'email_queue_start_time']);
            } else if (newQueue.length !== res.pending_email_queue.length) {
                await storageLocalSet({ pending_email_queue: newQueue });
            }
        }
    });

    // 2. Remove Badges from UI (targeted read — avoid deserializing ff_marks_archive)
    const badgeRemoval = diffQueue = diffQueue.then(async () => {
        const localStored = await storageLocalGet(['ff_active_student_id', 'ff_badge_timestamps', 'ff_badge_timestamps_updated_at']);
        let mergedBadges = localStored.ff_badge_timestamps || {};
        try {
            const syncStored = await new Promise((resolve) => {
                chrome.storage.sync.get(['ff_badge_timestamps', 'ff_badge_timestamps_updated_at'], (s) => {
                    if (chrome.runtime.lastError) { resolve({}); return; }
                    resolve(s || {});
                });
            });
            const syncUpdatedAt = Number(syncStored.ff_badge_timestamps_updated_at) || 0;
            const localUpdatedAt = Number(localStored.ff_badge_timestamps_updated_at) || 0;
            const hasLocalBadges = Object.keys(mergedBadges).length > 0;
            if (
                syncStored.ff_badge_timestamps &&
                (syncUpdatedAt > localUpdatedAt || (!hasLocalBadges && syncUpdatedAt === localUpdatedAt))
            ) {
                mergedBadges = syncStored.ff_badge_timestamps;
            }
        } catch (e) {}

        const studentScope = normalizeStudentScope(studentId) || normalizeStudentScope(localStored.ff_active_student_id) || 'default';
        const badgeSemPrefix = `${studentScope}::${semesterId}::`;
        const legacySemPrefix = `${semesterId}::`;
        const badges = { ...mergedBadges };
        let changed = false;

        uiKeys.forEach(key => {
            const candidates = [
                key,
                `${studentScope}::${key}`,
                `${badgeSemPrefix}${key}`,
                `default::${key}`,
                `default::${semesterId}::${key}`,
                `${legacySemPrefix}${key}`
            ];
            for (const candidate of candidates) {
                if (badges[candidate]) {
                    delete badges[candidate];
                    changed = true;
                }
            }
        });

        if (changed) {
            await writeBadges(badges);
        }
    }).catch(e => { console.error('ReFlex Background: diffQueue recovered from error:', e); return Promise.resolve(); });

    return Promise.all([queueRemoval, badgeRemoval]);
}

function queueEmailUpdates(updatesArray) {
    if (!Array.isArray(updatesArray) || updatesArray.length === 0) return Promise.resolve();

    return runEmailQueueMutation(async () => {
        const res = await storageLocalGet(['pending_email_queue', 'email_queue_start_time']);
        let queue = Array.isArray(res.pending_email_queue) ? [...res.pending_email_queue] : [];
        let startTime = res.email_queue_start_time || Date.now();
        const wasEmpty = queue.length === 0;

        const indexById = new Map();
        const dedupedQueue = [];
        queue.forEach(existing => {
            const id = normalizeEmailQueueIdentity(existing);
            if (!id) return;
            if (indexById.has(id)) {
                dedupedQueue[indexById.get(id)] = existing;
            } else {
                indexById.set(id, dedupedQueue.length);
                dedupedQueue.push(existing);
            }
        });
        let mutated = dedupedQueue.length !== queue.length;
        queue = dedupedQueue;

        updatesArray.forEach(update => {
            const clean = typeof update === 'string' ? update.trim() : '';
            const id = normalizeEmailQueueIdentity(clean);
            if (!id) return;
            if (indexById.has(id)) {
                const idx = indexById.get(id);
                if (queue[idx] !== clean) {
                    queue[idx] = clean;
                    mutated = true;
                }
            } else {
                indexById.set(id, queue.length);
                queue.push(clean);
                mutated = true;
            }
        });

        if (mutated) {
            await storageLocalSet({ 
                pending_email_queue: queue,
                email_queue_start_time: wasEmpty ? Date.now() : startTime 
            });
            if (wasEmpty && queue.length > 0) {
                chrome.alarms.create('emailQueueCheck', { delayInMinutes: 30 });
            }
        }
    });
}

async function processEmailQueue() {
    if (emailSendInFlight) return;
    emailSendInFlight = true;

    try {
        let emailJob = null;
        await runEmailQueueMutation(async () => {
            const res = await storageLocalGet(['pending_email_queue', 'email_queue_start_time', 'userEmail']);
            if (!res.userEmail) return;
            if (res.pending_email_queue && res.pending_email_queue.length > 0) {
                // Treat missing/invalid start time as expired so the queue can never freeze on NaN
                const rawStart = Number(res.email_queue_start_time);
                const startTime = Number.isFinite(rawStart) && rawStart > 0 ? rawStart : 0;
                // Check if 30 minutes have passed since the first item was queued (with a 60-second alarm buffer)
                if (Date.now() - startTime >= (30 * 60 * 1000) - 60000) {
                    const itemsToSend = [...res.pending_email_queue];
                    const messageStr = buildEmailDigestPayload(itemsToSend);
                    if (!messageStr) {
                        await storageLocalRemove(['pending_email_queue', 'email_queue_start_time']);
                        return;
                    }
                    emailJob = {
                        userEmail: res.userEmail,
                        messageStr,
                        itemsToSend
                    };
                }
            }
        });

        if (!emailJob) return;

        await sendEmailSecurely(emailJob.userEmail, emailJob.messageStr, emailJob.itemsToSend);
    } finally {
        emailSendInFlight = false;
    }
}

const OAUTH_CLIENT_ID = '650320840540-bjo54gekj5o1m0s5cmekiq6c86op2f5e.apps.googleusercontent.com';

function getValidToken(callback, opts = {}) {
    const forceRefresh = Boolean(opts && opts.forceRefresh);
    chrome.storage.local.get(['authToken', 'tokenExpiry', 'refreshToken', 'ff_auth_epoch'], (res) => {
        const startEpoch = Number(res.ff_auth_epoch) || 0;

        // If token exists and hasn't expired (with 5 min buffer)
        if (!forceRefresh && res.authToken && res.tokenExpiry && Date.now() < res.tokenExpiry - 300000) {
            callback(res.authToken);
            return;
        }
        
        // Token expired. Check if we have a refresh token.
        if (!res.refreshToken) {
            console.error("ReFlex Background: No refresh token available. User must log in again.");
            callback(null);
            return;
        }

        // Use the refresh token to get a new access token via the Worker
        fetchWithTimeout('https://reflex-notifier.shayanasim-dev.workers.dev/api/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: OAUTH_CLIENT_ID,
                refresh_token: res.refreshToken
            })
        })
        .then(async tokenResponse => {
            if (!tokenResponse.ok) {
                const errTxt = await tokenResponse.text();
                console.error("ReFlex Background: Silent token refresh failed on worker.", errTxt);
                // Clear stored auth when Google permanently revokes/invalidates the grant
                if (tokenResponse.status === 400 && /invalid_grant|unauthorized_client/i.test(errTxt)) {
                    await storageLocalRemove([
                        'userEmail', 'isLoggedIn', 'authToken', 'tokenExpiry', 'refreshToken',
                        'emailLinkedStudentScope',
                        'pending_email_queue', 'email_queue_start_time'
                    ]).catch(() => {});
                }
                callback(null);
                return;
            }
            const tokenData = await tokenResponse.json();
            const newAccessToken = tokenData.access_token;
            const expiresIn = tokenData.expires_in || 3599;

            if (newAccessToken) {
                // Ensure the user did not log out while the refresh request was in flight
                chrome.storage.local.get(['ff_auth_epoch'], (latest) => {
                    const currentEpoch = Number(latest && latest.ff_auth_epoch) || 0;
                    if (currentEpoch !== startEpoch) {
                        callback(null);
                        return;
                    }
                    const updates = {
                        authToken: newAccessToken,
                        tokenExpiry: Date.now() + (expiresIn * 1000)
                    };
                    if (tokenData.refresh_token) {
                        updates.refreshToken = tokenData.refresh_token;
                    }
                    chrome.storage.local.set(updates, () => {
                        callback(newAccessToken);
                    });
                });
            } else {
                callback(null);
            }
        })
        .catch(err => {
            console.error("ReFlex Background: Error during silent refresh:", err);
            callback(null);
        });
    });
}

function getValidTokenPromise(opts = {}) {
    return new Promise((resolve) => getValidToken(resolve, opts));
}

async function sendEmailSecurely(userEmail, messageStr, itemsSent, retriedAuth = false) {
    const token = await getValidTokenPromise();
        if (!token) {
            console.error("ReFlex Background: Could not get auth token for email. User might be logged out.");
            notifyEmailAuthExpired();
            return { ok: false, reason: 'missing-token' };
        }
        
    try {
        const r = await fetchWithTimeout('https://reflex-notifier.shayanasim-dev.workers.dev/api/email', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify({ email: userEmail, message: messageStr })
        });

            if (r.status === 401 && !retriedAuth) {
                await storageLocalRemove(['authToken', 'tokenExpiry']).catch(() => {});
                const refreshed = await getValidTokenPromise({ forceRefresh: true });
                if (refreshed) {
                    return sendEmailSecurely(userEmail, messageStr, itemsSent, true);
                }
                notifyEmailAuthExpired();
                return { ok: false, reason: 'auth-expired' };
            }

            if (!r.ok) {
                const errText = await r.text();
                console.error("ReFlex Background: Email Failed!", r.status, errText);
                if (r.status === 400) {
                    // Non-retryable payload error — clear sent items so the queue cannot wedge forever
                    await clearSentItemsFromEmailQueue(itemsSent);
                    return { ok: false, reason: 'bad-request' };
                }
                chrome.storage.local.get(['email_error_notified_time'], (res) => {
                    const lastNotified = (res && res.email_error_notified_time) || 0;
                    if (Date.now() - lastNotified > 12 * 60 * 60 * 1000) {
                        chrome.storage.local.set({ email_error_notified_time: Date.now() });
                        chrome.notifications.create({
                            type: 'basic',
                            iconUrl: (chrome.runtime && typeof chrome.runtime.getURL === 'function')
                                ? chrome.runtime.getURL('assets/icons/reflex-icon-128.png')
                                : 'assets/icons/reflex-icon-128.png',
                            title: 'ReFlex Email Delayed',
                            message: 'Could not deliver grade alert email right now. ReFlex will retry automatically.'
                        });
                    }
                });
                return { ok: false, reason: 'server-error' };
            } else {
                // Clear ONLY the items we just successfully sent, protecting new items that arrived during the fetch
                await clearSentItemsFromEmailQueue(itemsSent);
                return { ok: true };
            }
    } catch (e) {
        console.error(e);
        return { ok: false, reason: 'network-error' };
    }
}

function isAuthOrChallengeHtml(res, html) {
    try {
        if (res && res.redirected && res.url && res.url.toLowerCase().includes('/login')) {
            return true;
        }
        const raw = typeof html === 'string' ? html : '';
        const lowerHtml = raw.toLowerCase();
        if (
            lowerHtml.includes('<title>login</title>') ||
            lowerHtml.includes('class="m-login') ||
            lowerHtml.includes("class='m-login") ||
            lowerHtml.includes('recaptcha') ||
            lowerHtml.includes('challenge-platform') ||
            lowerHtml.includes('cf-chl') ||
            lowerHtml.includes('challenges.cloudflare.com') ||
            /<title>\s*(just a moment|attention required)/i.test(raw)
        ) {
            return true;
        }
    } catch (e) {}
    return false;
}

async function checkGradesInBackground() {
    if (self._isBackgroundChecking) return;
    self._isBackgroundChecking = true;
    try {
        const res = await fetchWithTimeout('https://flexstudent.nu.edu.pk/Student/Marks', { credentials: 'include' });
        if (!res.ok) return;

        const html = await res.text();
        
        // If the session expired, it redirects to the login page (or shows recaptcha / Cloudflare challenge)
        if (isAuthOrChallengeHtml(res, html)) {
            return;
        }

        let requestToken = '';
        const tokenMatch = html.match(/<input[^>]+name="__RequestVerificationToken"[^>]+value="([^"]+)"/i) || html.match(/<input[^>]+value="([^"]+)"[^>]+name="__RequestVerificationToken"/i);
        if (tokenMatch && tokenMatch[1]) {
            requestToken = tokenMatch[1];
            await storageLocalSet({ ff_request_token: requestToken }).catch(() => {});
        }

        const result = await parseHtmlOffscreen(html);
        const marksData = result?.marksData || result;  // Handle both new {marksData, semesterInfo} and legacy array format
        const semesterInfo = result?.semesterInfo || null;
        const parsedStudentId = result?.studentId || null;
        const defaultSemId = semesterInfo?.selectedId || 'unknown';
        const defaultSemName = semesterInfo?.selectedName || 'Current Semester';

        const processSemester = (mData, sId, sName, sStudentId) => {
            if (!mData || mData.length === 0) {
                return Promise.resolve();
            }
            const nextDiff = diffQueue.then(() => {
                return new Promise((resolveNext) => {
                    _robustDiffAndSave(mData, sId, sName, sStudentId, (changedKeysSet, allUpdates, hasRealChanges) => {
                        if (hasRealChanges) {
                            chrome.tabs.query({ url: "https://flexstudent.nu.edu.pk/*" }, (tabs) => {
                                tabs.forEach(tab => {
                                    chrome.tabs.sendMessage(tab.id, { action: 'NEW_MARKS_DATA', semId: sId, marksData: mData }).catch(() => {});
                                });
                            });
                        }
                        resolveNext();
                    });
                });
            }).catch(e => console.error('ReFlex Background: diffQueue recovered from error:', e));
            diffQueue = nextDiff;
            return nextDiff;
        };

        // 1. Process the default semester (await so MV3 service worker stays alive until persisted)
        await processSemester(marksData, defaultSemId, defaultSemName, parsedStudentId);

        // 2. Process the previous semester ONLY if the current one is completely empty (no courses).
        // This optimizes performance because previous semesters don't get updates once the new one starts.
        if (semesterInfo && semesterInfo.options && (!marksData || marksData.length === 0)) {
            const defaultIdx = semesterInfo.options.findIndex(opt => opt.id === defaultSemId);
            if (defaultIdx !== -1 && defaultIdx + 1 < semesterInfo.options.length) {
                const prevSemOpt = semesterInfo.options[defaultIdx + 1];
                try {
                    const postBody = new URLSearchParams();
                    postBody.append('SemId', prevSemOpt.id);
                    if (requestToken) {
                        postBody.append('__RequestVerificationToken', requestToken);
                    }
                    
                    const oldRes = await fetchWithTimeout('https://flexstudent.nu.edu.pk/Student/StudentMarks', {
                        method: 'POST',
                        credentials: 'include',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: postBody.toString()
                    });
                    
                    if (oldRes.ok) {
                        const oldHtml = await oldRes.text();
                        if (!isAuthOrChallengeHtml(oldRes, oldHtml)) {
                            const oldResult = await parseHtmlOffscreen(oldHtml);
                            const oldMarksData = oldResult?.marksData || oldResult;
                            await processSemester(oldMarksData, prevSemOpt.id, prevSemOpt.name, oldResult?.studentId || parsedStudentId);
                        }
                    }
                } catch (err) {
                    console.error("ReFlex Background: Failed fetching older semester", prevSemOpt.id, err);
                }
            }
        }
    } catch (e) {
        console.error("ReFlex Background Error:", e);
    } finally {
        self._isBackgroundChecking = false;
    }
}

// Expose to global scope for manual debugging in the console
self.checkGradesInBackground = checkGradesInBackground;

// ── Secondary Background Alerts (Attendance <80% & Unpaid Fee Challans) ────
const SECONDARY_ALERTS_INTERVAL_MS = 6 * 3600 * 1000;
const CHALLAN_MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function _stripHtmlTags(s) {
    return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}

function parseFlexChallanDate(str) {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(str || '').trim());
    if (!m) return null;
    const mo = CHALLAN_MONTHS[m[2].toLowerCase()];
    if (mo === undefined) return null;
    return new Date(Number(m[3]), mo, Number(m[1]));
}

function parseAttendancePercentagesFromHtml(html) {
    const src = String(html || '');
    const tabLabels = new Map();
    const tabRe = /<a[^>]*href=["']#([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let tm;
    while ((tm = tabRe.exec(src)) !== null) {
        const label = _stripHtmlTags(tm[2]);
        if (label && !tabLabels.has(tm[1])) tabLabels.set(tm[1], label);
    }

    const out = [];
    const seen = new Set();
    const paneSplit = src.split(/<div[^>]*class=["'][^"']*\btab-pane\b[^"']*["'][^>]*>/i);
    for (let i = 1; i < paneSplit.length; i++) {
        const openTagMatch = src.match(new RegExp(`<div[^>]*class=["'][^"']*\\btab-pane\\b[^"']*["'][^>]*>`, 'gi'));
        const openTag = openTagMatch && openTagMatch[i - 1] ? openTagMatch[i - 1] : '';
        const idMatch = openTag.match(/\bid=["']([^"']+)["']/i);
        const paneId = idMatch ? idMatch[1] : '';
        const chunk = paneSplit[i];
        const nextIdx = chunk.search(/<script|<footer/i);
        const body = nextIdx > 0 ? chunk.slice(0, nextIdx) : chunk;

        const headingMatch = body.match(/<h5[^>]*>([\s\S]*?)<\/h5>/i);
        const course = (paneId && tabLabels.get(paneId)) || (headingMatch ? _stripHtmlTags(headingMatch[1]) : paneId);
        if (!course || seen.has(course)) continue;

        let pct = NaN;
        const ariaMatch = body.match(/class=["'][^"']*progress-bar[^"']*["'][^>]*aria-valuenow=["'](\d+(?:\.\d+)?)["']/i)
            || body.match(/aria-valuenow=["'](\d+(?:\.\d+)?)["'][^>]*class=["'][^"']*progress-bar/i);
        if (ariaMatch) {
            pct = parseFloat(ariaMatch[1]);
        } else {
            const pctMatch = body.match(/class=["'][^"']*progress(?:-bar)?[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
            if (pctMatch) {
                const nm = _stripHtmlTags(pctMatch[1]).match(/(\d+(?:\.\d+)?)\s*%?/);
                if (nm) pct = parseFloat(nm[1]);
            }
        }
        if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
            seen.add(course);
            out.push({ course, pct });
        }
    }
    return out;
}

function evaluateAttendanceAlerts(stats, prevAlerted, threshold = 80) {
    const next = Object.assign({}, prevAlerted && typeof prevAlerted === 'object' ? prevAlerted : {});
    const fresh = [];
    (stats || []).forEach((item) => {
        if (!item || !item.course || !Number.isFinite(item.pct)) return;
        if (item.pct >= threshold) {
            delete next[item.course];
            return;
        }
        const prev = next[item.course];
        if (prev === undefined || item.pct <= prev - 0.5) {
            fresh.push({ course: item.course, pct: item.pct });
            next[item.course] = item.pct;
        }
    });
    return { fresh, alerted: next };
}

function parseChallanRowsFromHtml(html) {
    const src = String(html || '');
    const tableRe = /<table[\s\S]*?<\/table>/gi;
    const seen = new Set();
    const out = [];
    let tableMatch;
    while ((tableMatch = tableRe.exec(src)) !== null) {
        const tbl = tableMatch[0];
        if (!/due\s*date/i.test(tbl)) continue;
        const trRe = /<tr[\s\S]*?<\/tr>/gi;
        let trMatch;
        while ((trMatch = trRe.exec(tbl)) !== null) {
            const cells = [];
            const tdRe = /<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
            let tdMatch;
            while ((tdMatch = tdRe.exec(trMatch[0])) !== null) {
                cells.push(_stripHtmlTags(tdMatch[1]));
            }
            if (cells.length < 5 || !parseFlexChallanDate(cells[3])) continue;
            const key = `${cells[1]}|${cells[2]}|${cells[3]}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ amount: cells[1], generated: cells[2], due: cells[3], status: cells[4] });
        }
    }
    return out;
}

function evaluateFeeChallans(rows, nowMs, prevAlerted, windowDays = 3) {
    const now = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const next = Object.assign({}, prevAlerted && typeof prevAlerted === 'object' ? prevAlerted : {});
    const fresh = [];
    const activeKeys = new Set();

    (rows || []).forEach((r) => {
        if (!r || !r.due) return;
        const st = String(r.status || '');
        const isUnpaid = /(un|not)\s*-?\s*paid|pending|due/i.test(st);
        if (!isUnpaid && /paid|cancel|expire|void|reject|clos/i.test(st)) return;
        const dueDate = parseFlexChallanDate(r.due);
        if (!dueDate) return;
        const daysLeft = Math.round((dueDate - today) / 86400000);
        if (daysLeft > windowDays || daysLeft < -14) return;
        const key = `${r.amount}|${r.generated}|${r.due}`;
        const bucket = daysLeft < 0 ? -1 : daysLeft;
        activeKeys.add(key);
        if (next[key] !== bucket) {
            fresh.push({ key, amount: r.amount, due: r.due, daysLeft, bucket });
            next[key] = bucket;
        }
    });

    Object.keys(next).forEach((k) => {
        if (!activeKeys.has(k)) delete next[k];
    });
    return { fresh, alerted: next };
}

async function checkSecondaryAlertsInBackground(studentId) {
    const scope = String(studentId || 'default').trim().toLowerCase() || 'default';
    const stored = await storageLocalGet([
        'ff_alert_attendance', 'ff_alert_fees',
        'ff_secondary_alerts_ts', 'ff_alerted_attendance', 'ff_alerted_fees'
    ]).catch(() => ({}));

    const wantAtt = stored.ff_alert_attendance !== false;
    const wantFee = stored.ff_alert_fees !== false;
    if (!wantAtt && !wantFee) return { skipped: true };

    const tsMap = (stored.ff_secondary_alerts_ts && typeof stored.ff_secondary_alerts_ts === 'object')
        ? { ...stored.ff_secondary_alerts_ts }
        : {};
    const now = Date.now();
    if (tsMap[scope] && (now - tsMap[scope]) < SECONDARY_ALERTS_INTERVAL_MS) {
        return { throttled: true };
    }

    const attMap = (stored.ff_alerted_attendance && typeof stored.ff_alerted_attendance === 'object')
        ? { ...stored.ff_alerted_attendance }
        : {};
    const feeMap = (stored.ff_alerted_fees && typeof stored.ff_alerted_fees === 'object')
        ? { ...stored.ff_alerted_fees }
        : {};
    const writes = {};
    let attNotified = 0;
    let feeNotified = 0;

    if (wantAtt) {
        try {
            const res = await fetchWithTimeout('https://flexstudent.nu.edu.pk/Student/StudentAttendance', { credentials: 'include' });
            if (res.ok) {
                const html = await res.text();
                if (!isAuthOrChallengeHtml(res, html)) {
                    const stats = parseAttendancePercentagesFromHtml(html);
                    const evalRes = evaluateAttendanceAlerts(stats, attMap[scope] || {}, 80);
                    attMap[scope] = evalRes.alerted;
                    writes.ff_alerted_attendance = attMap;
                    if (evalRes.fresh.length > 0 && chrome.notifications && typeof chrome.notifications.create === 'function') {
                        attNotified = evalRes.fresh.length;
                        chrome.notifications.create({
                            type: 'basic',
                            iconUrl: '/assets/icons/reflex-icon-128.png',
                            title: 'ReFlex: Attendance below 80%',
                            message: evalRes.fresh.map((c) => `${c.course}: ${c.pct.toFixed(1)}%`).join('\n').slice(0, 280)
                        });
                    }
                }
            }
        } catch (e) {}
    }

    if (wantFee) {
        try {
            const res = await fetchWithTimeout('https://flexstudent.nu.edu.pk/Student/Challan', { credentials: 'include' });
            if (res.ok) {
                const html = await res.text();
                if (!isAuthOrChallengeHtml(res, html)) {
                    const rows = parseChallanRowsFromHtml(html);
                    const evalRes = evaluateFeeChallans(rows, now, feeMap[scope] || {}, 3);
                    feeMap[scope] = evalRes.alerted;
                    writes.ff_alerted_fees = feeMap;
                    if (evalRes.fresh.length > 0 && chrome.notifications && typeof chrome.notifications.create === 'function') {
                        feeNotified = evalRes.fresh.length;
                        const lines = evalRes.fresh.map((d) =>
                            d.daysLeft < 0 ? `${d.amount} was due on ${d.due} (overdue)`
                                : d.daysLeft === 0 ? `${d.amount} is due TODAY (${d.due})`
                                    : `${d.amount} due in ${d.daysLeft} day${d.daysLeft > 1 ? 's' : ''} (${d.due})`
                        );
                        chrome.notifications.create({
                            type: 'basic',
                            iconUrl: '/assets/icons/reflex-icon-128.png',
                            title: 'ReFlex: Fee challan reminder',
                            message: lines.join('\n').slice(0, 280)
                        });
                    }
                }
            }
        } catch (e) {}
    }

    tsMap[scope] = now;
    writes.ff_secondary_alerts_ts = tsMap;
    await storageLocalSet(writes).catch(() => {});
    return { attNotified, feeNotified };
}

self.parseAttendancePercentagesFromHtml = parseAttendancePercentagesFromHtml;
self.evaluateAttendanceAlerts = evaluateAttendanceAlerts;
self.parseChallanRowsFromHtml = parseChallanRowsFromHtml;
self.evaluateFeeChallans = evaluateFeeChallans;
self.checkSecondaryAlertsInBackground = checkSecondaryAlertsInBackground;

let offscreenLifecycleChain = Promise.resolve();
let offscreenLockCount = 0;
let offscreenIdleTimer = null;

function runOffscreenLifecycle(task) {
    const next = offscreenLifecycleChain.catch(() => {}).then(task);
    offscreenLifecycleChain = next.catch(() => {});
    return next;
}

async function hasOffscreenDocument() {
    const offscreenUrl = chrome.runtime.getURL('src/offscreen/offscreen.html');
    if (typeof chrome.runtime.getContexts === 'function') {
        const existingContexts = await chrome.runtime.getContexts({
            contextTypes: ['OFFSCREEN_DOCUMENT'],
            documentUrls: [offscreenUrl]
        });
        return existingContexts.length > 0;
    }
    if (self.clients && typeof self.clients.matchAll === 'function') {
        const matchedClients = await self.clients.matchAll({ includeUncontrolled: true });
        return matchedClients.some(client => client.url === offscreenUrl);
    }
    return false;
}

async function closeOffscreenIfIdle() {
    if (offscreenLockCount > 0) return;
    await runOffscreenLifecycle(async () => {
        if (offscreenLockCount > 0) return;
        try {
            if (await hasOffscreenDocument()) {
                await chrome.offscreen.closeDocument();
            }
        } catch (e) {}
    });
}

async function ensureOffscreenDocument() {
    if (offscreenIdleTimer) {
        clearTimeout(offscreenIdleTimer);
        offscreenIdleTimer = null;
    }
    try { chrome.alarms.clear('closeOffscreen'); } catch (e) {}
    return runOffscreenLifecycle(async () => {
        if (await hasOffscreenDocument()) {
            return;
        }
        try {
            await chrome.offscreen.createDocument({
                url: 'src/offscreen/offscreen.html',
                reasons: ['DOM_PARSER'],
                justification: 'Parse university marks HTML string and generate transcript PDFs in the background'
            });
        } catch (e) {
            if (!String(e && e.message || e).includes('Only a single offscreen document')) {
                throw e;
            }
        }
    });
}

function scheduleOffscreenClose() {
    if (offscreenIdleTimer) clearTimeout(offscreenIdleTimer);
    try { chrome.alarms.create('closeOffscreen', { delayInMinutes: 1 }); } catch (e) {}
    offscreenIdleTimer = setTimeout(() => {
        offscreenIdleTimer = null;
        closeOffscreenIfIdle();
    }, 5000);
}

async function sendToOffscreen(message) {
    offscreenLockCount++;
    try {
        const retryDelays = [150, 350];
        for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
            await ensureOffscreenDocument();
            const res = await new Promise((resolve) => {
                chrome.runtime.sendMessage(message, (response) => {
                    if (chrome.runtime.lastError) {
                        console.warn("ReFlex Background: offscreen error", chrome.runtime.lastError.message);
                        resolve({ __retry: true });
                    } else {
                        resolve({ __retry: false, data: response || null });
                    }
                });
            });
            if (!res.__retry) return res.data;
            if (attempt < retryDelays.length) {
                await new Promise((r) => setTimeout(r, retryDelays[attempt]));
            }
        }
        return null;
    } finally {
        offscreenLockCount = Math.max(0, offscreenLockCount - 1);
        if (offscreenLockCount === 0) {
            scheduleOffscreenClose();
        }
    }
}

async function parseHtmlOffscreen(html) {
    if (typeof chrome.offscreen === 'undefined' && typeof globalThis.ffParseMarksHtml === 'function') {
        try {
            return globalThis.ffParseMarksHtml(html);
        } catch (e) {
            console.error('ReFlex Background: Direct HTML parse failed', e);
            return null;
        }
    }
    const response = await sendToOffscreen({ type: 'PARSE_MARKS', html: html });
    if (response && response.success) {
        return {
            marksData: response.marksData,
            semesterInfo: response.semesterInfo || null,
            studentId: response.studentId || null
        };
    }
    return null;
}

const SCHEMA_VERSION = 4;
const SYNC_ITEM_LIMIT = 7500;
const UTF8_ENCODER = new TextEncoder();

function normalizeStudentScope(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const cleaned = raw.trim().replace(/\s+/g, '_').replace(/[:|]/g, '_');
    return cleaned && cleaned !== 'default' ? cleaned : null;
}

function extractFastRollCanonical(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const s = raw.trim().toLowerCase();
    let m = s.match(/^(\d{2})([a-z])-?(\d{4})$/);
    if (m) return `${m[2]}${m[1]}${m[3]}`;
    m = s.match(/^([a-z])(\d{2})(\d{4})@/);
    if (m) return `${m[1]}${m[2]}${m[3]}`;
    return null;
}

function isSameStudentAlias(scopeA, scopeB) {
    const a = normalizeStudentScope(scopeA);
    const b = normalizeStudentScope(scopeB);
    if (!a || !b) return false;
    if (a === b) return true;
    const ca = extractFastRollCanonical(a);
    const cb = extractFastRollCanonical(b);
    return Boolean(ca && cb && ca === cb);
}

function buildSnapshotKey(courseName, catName, itemLabel) {
    return `${catName}||${itemLabel}`;
}

function _readStorage(callback) {
    chrome.storage.local.get(null, localStored => {
        if (chrome.runtime.lastError) localStored = {};
        try {
            chrome.storage.sync.get(['ff_badge_timestamps', 'ff_badge_timestamps_updated_at'], syncStored => {
                if (chrome.runtime.lastError) syncStored = {};
                const merged = { ...localStored };
                const syncUpdatedAt = Number(syncStored.ff_badge_timestamps_updated_at) || 0;
                const localUpdatedAt = Number(localStored.ff_badge_timestamps_updated_at) || 0;
                const hasLocalBadges = Boolean(
                    localStored.ff_badge_timestamps && Object.keys(localStored.ff_badge_timestamps).length > 0
                );
                if (
                    syncStored.ff_badge_timestamps &&
                    (syncUpdatedAt > localUpdatedAt || (!hasLocalBadges && syncUpdatedAt === localUpdatedAt))
                ) {
                    merged.ff_badge_timestamps = syncStored.ff_badge_timestamps;
                }
                callback(merged);
            });
        } catch (e) {
            callback(localStored);
        }
    });
}

function _migrateSnapsFromSync(localStored, onDone) {
    if (localStored && localStored.ff_sync_migrated_v3 === true && localStored.ff_schema_version === SCHEMA_VERSION) {
        onDone(localStored);
        return;
    }
    try {
        chrome.storage.sync.get(null, syncStored => {
            if (chrome.runtime.lastError || !syncStored) { onDone(localStored); return; }
            const snapKeys = Object.keys(syncStored).filter(k => k.startsWith(SNAP_PREFIX) || k === 'ff_schema_version');
            if (snapKeys.length === 0) {
                chrome.storage.local.set({ ff_sync_migrated_v3: true }, () => { if (chrome.runtime.lastError) {} });
                onDone(localStored);
                return;
            }
            
            const keysToRemove = [...snapKeys];
            
            const toLocal = {};
            snapKeys.forEach(k => { if (!(k in localStored)) toLocal[k] = syncStored[k]; });
            const hasLocalBadges = Boolean(
                localStored.ff_badge_timestamps && Object.keys(localStored.ff_badge_timestamps).length > 0
            );
            if (syncStored.ff_badge_timestamps && !hasLocalBadges) {
                toLocal.ff_badge_timestamps = syncStored.ff_badge_timestamps;
            }
            
            chrome.storage.sync.remove(keysToRemove, () => { if (chrome.runtime.lastError) {} });
            
            const merged = { ...localStored };
            Object.assign(merged, toLocal);
            merged.ff_sync_migrated_v3 = true;
            
            chrome.storage.local.set({ ...toLocal, ff_sync_migrated_v3: true }, () => { if (chrome.runtime.lastError) {} });
            onDone(merged);
        });
    } catch (e) {
        onDone(localStored);
    }
}

function _utf8ByteLength(str) {
    return UTF8_ENCODER.encode(str).length;
}

function _trimForSync(badges) {
    const json = JSON.stringify(badges);
    if (_utf8ByteLength(json) + 24 <= SYNC_ITEM_LIMIT) return badges;

    const entries = Object.entries(badges).sort((a, b) => a[1].timestamp - b[1].timestamp);
    const trimmed = {};
    let currentLen = 2 + 24;
    
    for (let i = entries.length - 1; i >= 0; i--) {
        const keyStr = JSON.stringify(entries[i][0]);
        const valStr = JSON.stringify(entries[i][1]);
        const addedLen = _utf8ByteLength(keyStr) + _utf8ByteLength(valStr) + 1;
        const commaLen = Object.keys(trimmed).length === 0 ? 0 : 1;
        
        if (currentLen + addedLen + commaLen > SYNC_ITEM_LIMIT) break;
        
        trimmed[entries[i][0]] = entries[i][1];
        currentLen += addedLen + commaLen;
    }
    return trimmed;
}

function writeBadges(badges) {
    const updatedAt = Date.now();
    const syncBadges = _trimForSync(badges);
    return new Promise((resolve) => {
        storageLocalSet({
            ff_badge_timestamps: badges,
            ff_badge_timestamps_updated_at: updatedAt
        }).catch(() => {}).then(() => {
            try {
                chrome.storage.sync.set({
                    ff_badge_timestamps: syncBadges,
                    ff_badge_timestamps_updated_at: updatedAt
                }, () => {
                    if (chrome.runtime.lastError) { /* Local already holds authoritative copy */ }
                    resolve();
                });
            } catch (e) {
                resolve();
            }
        });
    });
}

// ── Compact Lossless All-Semester Marks Archive (chrome.storage.local only) ──
const MARKS_ARCHIVE_KEY = 'ff_marks_archive';

function deriveSemSortOrder(semId, semName) {
    const idStr = String(semId || '').trim();
    if (/^\d{5}$/.test(idStr)) return parseInt(idStr, 10);
    const derived = deriveFlexSemIdFromName(semName);
    return derived ? derived.order : 0;
}

function deriveFlexSemIdFromName(rawName) {
    const s = String(rawName || '').trim();
    if (!s) return null;
    const termMatch = s.match(/\b(spring|summer|fall)\b/i);
    const yearMatch = s.match(/\b(20\d{2})\b/);
    if (!termMatch || !yearMatch) return null;
    const termLower = termMatch[1].toLowerCase();
    const year = parseInt(yearMatch[1], 10);
    const termDigit = termLower === 'spring' ? 1 : (termLower === 'summer' ? 2 : 3);
    const titleTerm = termLower.charAt(0).toUpperCase() + termLower.slice(1);
    return {
        id: `${year}${termDigit}`,
        name: `${titleTerm} ${year}`,
        order: year * 10 + termDigit
    };
}

function resolveArchiveStudentScope(rawStudentId, existingActive) {
    const cRaw = extractFastRollCanonical(rawStudentId);
    if (cRaw) return cRaw;
    const nRaw = normalizeStudentScope(rawStudentId);
    if (nRaw) return nRaw;
    const cAct = extractFastRollCanonical(existingActive);
    if (cAct) return cAct;
    const nAct = normalizeStudentScope(existingActive);
    if (nAct) return nAct;
    return 'default';
}

function normalizeArchiveCourseCode(courseName) {
    const m = String(courseName || '').replace(/[\s-]+/g, '').toUpperCase().match(/([A-Z]{2,4}\d{4})/);
    return m ? m[1] : '';
}

function isMatchingArchiveScopeKey(key, targetScope) {
    if (!key || !targetScope || targetScope === 'default') return false;
    if (key === targetScope) return true;
    const ck = extractFastRollCanonical(key);
    const ct = extractFastRollCanonical(targetScope);
    if (ck && (ck === targetScope || (ct && ck === ct))) return true;
    return isSameStudentAlias(key, targetScope);
}

function packMarksSemester(marksData, semName, semId, existingRecord) {
    if (!Array.isArray(marksData) || marksData.length === 0 || !semId || semId === 'unknown') return null;

    const existingGtByName = new Map();
    const existingGtByCode = new Map();
    if (existingRecord && Array.isArray(existingRecord.c)) {
        existingRecord.c.forEach(cTuple => {
            if (!Array.isArray(cTuple) || !Array.isArray(cTuple[1])) return;
            const cName = cTuple[0];
            existingGtByName.set(cName, cTuple[1]);
            const code = normalizeArchiveCourseCode(cName);
            if (code) existingGtByCode.set(code, cTuple[1]);
        });
    }

    const packedCourses = [];
    marksData.forEach(course => {
        if (!course || !course.courseName || !Array.isArray(course.categories)) return;
        let gtTuple = 0;
        const gt = course.grandTotal;
        if (gt && typeof gt === 'object') {
            const arr = [
                gt.totalMarks !== undefined ? gt.totalMarks : null,
                gt.obtainedMarks !== undefined ? gt.obtainedMarks : null,
                gt.classAverage !== undefined ? gt.classAverage : null,
                gt.min !== undefined ? gt.min : null,
                gt.max !== undefined ? gt.max : null,
                gt.stdDev !== undefined ? gt.stdDev : null
            ];
            if (arr.some(v => v !== null && v !== undefined)) {
                gtTuple = arr;
            }
        }
        if (gtTuple === 0) {
            const prevGt = existingGtByName.get(course.courseName)
                || existingGtByCode.get(normalizeArchiveCourseCode(course.courseName));
            if (prevGt) gtTuple = prevGt.slice();
        }

        const packedCats = [];
        course.categories.forEach(cat => {
            if (!cat || !Array.isArray(cat.items) || cat.items.length === 0) return;
            const packedItems = cat.items.map(it => {
                const row = [
                    it.label || 'Item',
                    it.weight !== undefined && it.weight !== null ? it.weight : 0,
                    it.obtained !== undefined ? it.obtained : null,
                    it.total !== undefined ? it.total : null,
                    it.avg !== undefined ? it.avg : null,
                    it.min !== undefined ? it.min : null,
                    it.max !== undefined ? it.max : null
                ];
                while (row.length > 2 && row[row.length - 1] === null) row.pop();
                return row;
            });
            packedCats.push([
                cat.name || 'Assessments',
                cat.givenWeightage !== undefined ? cat.givenWeightage : null,
                cat.givenObtained !== undefined ? cat.givenObtained : null,
                packedItems
            ]);
        });

        if (packedCats.length > 0) {
            packedCourses.push([course.courseName, gtTuple, packedCats]);
        }
    });

    if (packedCourses.length === 0) return null;
    const rawName = String(semName || '').trim();
    const displayName = (rawName && rawName !== String(semId))
        ? rawName
        : ((existingRecord && existingRecord.n) || String(semId));
    return {
        n: displayName,
        o: deriveSemSortOrder(semId, displayName),
        t: Math.floor(Date.now() / 1000),
        c: packedCourses
    };
}

function unpackMarksSemester(record) {
    if (!record || !Array.isArray(record.c)) return [];
    return record.c.map(cTuple => {
        const courseName = cTuple[0];
        const gt = cTuple[1];
        const cats = cTuple[2];
        const out = {
            courseName,
            categories: (Array.isArray(cats) ? cats : []).map(catTuple => {
                const catObj = {
                    name: catTuple[0],
                    items: (Array.isArray(catTuple[3]) ? catTuple[3] : []).map(it => ({
                        label: it[0],
                        weight: it[1] !== undefined && it[1] !== null ? it[1] : 0,
                        obtained: it[2] !== undefined ? it[2] : null,
                        total: it[3] !== undefined ? it[3] : null,
                        avg: it[4] !== undefined ? it[4] : null,
                        min: it[5] !== undefined ? it[5] : null,
                        max: it[6] !== undefined ? it[6] : null
                    }))
                };
                if (catTuple[1] !== null && catTuple[1] !== undefined) catObj.givenWeightage = catTuple[1];
                if (catTuple[2] !== null && catTuple[2] !== undefined) catObj.givenObtained = catTuple[2];
                return catObj;
            })
        };
        if (Array.isArray(gt)) {
            out.grandTotal = {
                totalMarks: gt[0] !== undefined ? gt[0] : null,
                obtainedMarks: gt[1] !== undefined ? gt[1] : null,
                classAverage: gt[2] !== undefined ? gt[2] : null,
                min: gt[3] !== undefined ? gt[3] : null,
                max: gt[4] !== undefined ? gt[4] : null,
                stdDev: gt[5] !== undefined ? gt[5] : null
            };
        }
        return out;
    });
}

function extractExplicitSelectedSemId(html) {
    if (typeof html !== 'string' || !html) return null;
    const selectMatch = html.match(/<select\b[^>]*(?:\bid|\bname)\s*=\s*["']?SemId["']?[^>]*>([\s\S]*?)<\/select>/i);
    if (!selectMatch) return null;
    const optionsHtml = selectMatch[1];
    const optRegex = /<option\b([^>]*)>/gi;
    let m;
    while ((m = optRegex.exec(optionsHtml)) !== null) {
        const attrs = m[1];
        if (/\bselected\b/i.test(attrs) && !/\bselected\s*=\s*["']?false["']?/i.test(attrs)) {
            const valMatch = attrs.match(/\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
            if (valMatch) {
                const val = (valMatch[1] ?? valMatch[2] ?? valMatch[3] ?? '').trim();
                if (val) return val;
            }
        }
    }
    return null;
}

function isDuplicateOfExistingSemester(marksData, requestedSemId, existingSemestersMap) {
    if (!Array.isArray(marksData) || marksData.length === 0 || !existingSemestersMap || typeof existingSemestersMap !== 'object') {
        return false;
    }
    const candPack = packMarksSemester(marksData, requestedSemId, requestedSemId);
    if (!candPack || !Array.isArray(candPack.c) || candPack.c.length === 0) return false;
    const candSig = JSON.stringify(candPack.c.map(c => [c[0], c[2]]));
    const reqStr = String(requestedSemId);
    for (const [otherId, otherRec] of Object.entries(existingSemestersMap)) {
        if (String(otherId) === reqStr) continue;
        if (!otherRec || !Array.isArray(otherRec.c) || otherRec.c.length === 0) continue;
        const otherSig = JSON.stringify(otherRec.c.map(c => [c[0], c[2]]));
        if (otherSig === candSig) return true;
    }
    return false;
}

function summarizeArchiveBucket(bucket) {
    if (!bucket || !bucket.semesters || typeof bucket.semesters !== 'object') return [];
    return Object.entries(bucket.semesters)
        .map(([id, rec]) => ({
            id: String(id),
            name: (rec && rec.n) || String(id),
            order: (rec && rec.o) || deriveSemSortOrder(id, rec && rec.n)
        }))
        .sort((a, b) => (b.order - a.order) || String(b.id).localeCompare(String(a.id)));
}

function getArchiveBucketForScope(allArchive, archScope, existingActive) {
    if (!allArchive || typeof allArchive !== 'object') return null;
    if (allArchive[archScope]) return allArchive[archScope];
    const canAdopt = archScope !== 'default' && (
        !existingActive ||
        isMatchingArchiveScopeKey(existingActive, archScope)
    );
    if (!canAdopt) return null;
    for (const k of Object.keys(allArchive)) {
        if (k === 'default' || isMatchingArchiveScopeKey(k, archScope)) {
            return allArchive[k];
        }
    }
    return null;
}

function mergeSemesterRecords(existingRec, incomingRec, semId) {
    if (!existingRec) return incomingRec;
    if (!incomingRec) return existingRec;
    const newer = (incomingRec.t || 0) >= (existingRec.t || 0) ? incomingRec : existingRec;
    const older = newer === incomingRec ? existingRec : incomingRec;
    const mergedCourses = Array.isArray(newer.c) ? newer.c.map(c => c.slice()) : [];
    const olderGtByName = new Map();
    const olderGtByCode = new Map();
    (Array.isArray(older.c) ? older.c : []).forEach(c => {
        if (Array.isArray(c[1])) {
            olderGtByName.set(c[0], c[1]);
            const code = normalizeArchiveCourseCode(c[0]);
            if (code) olderGtByCode.set(code, c[1]);
        }
    });
    mergedCourses.forEach(c => {
        if (!Array.isArray(c[1])) {
            const fallbackGt = olderGtByName.get(c[0]) || olderGtByCode.get(normalizeArchiveCourseCode(c[0]));
            if (fallbackGt) c[1] = fallbackGt.slice();
        }
    });
    return {
        n: (newer.n && newer.n !== String(semId)) ? newer.n : (older.n || String(semId)),
        o: newer.o || older.o || deriveSemSortOrder(semId, newer.n || older.n),
        t: Math.max(newer.t || 0, older.t || 0),
        c: mergedCourses
    };
}

function applyArchiveUpdateInMemory(allArchiveRaw, studentId, existingActive, semId, semName, marksData) {
    const allArchive = (allArchiveRaw && typeof allArchiveRaw === 'object') ? { ...allArchiveRaw } : {};
    const archScope = resolveArchiveStudentScope(studentId, existingActive);
    const targetRaw = allArchive[archScope];
    const bucket = {
        v: 1,
        semesters: { ...((targetRaw && targetRaw.semesters) || {}) },
        probedEmpty: Array.from(new Set((targetRaw && Array.isArray(targetRaw.probedEmpty)) ? targetRaw.probedEmpty.map(String) : []))
    };
    let changedArchive = false;

    const canAdopt = archScope !== 'default' && (
        !existingActive ||
        isMatchingArchiveScopeKey(existingActive, archScope)
    );
    if (canAdopt) {
        Object.keys(allArchive).forEach(k => {
            if (k === archScope) return;
            if (k !== 'default' && !isMatchingArchiveScopeKey(k, archScope)) return;
            const legacy = allArchive[k];
            if (legacy && typeof legacy === 'object') {
                if (legacy.semesters && typeof legacy.semesters === 'object') {
                    Object.entries(legacy.semesters).forEach(([id, rec]) => {
                        bucket.semesters[id] = mergeSemesterRecords(bucket.semesters[id], rec, id);
                    });
                }
                if (Array.isArray(legacy.probedEmpty)) {
                    legacy.probedEmpty.forEach(p => {
                        const ps = String(p);
                        if (!bucket.probedEmpty.includes(ps)) bucket.probedEmpty.push(ps);
                    });
                }
            }
            delete allArchive[k];
            changedArchive = true;
        });
    }

    if (Array.isArray(marksData) && marksData.length > 0 && semId && semId !== 'unknown') {
        const sidStr = String(semId);
        const prevRec = bucket.semesters[sidStr];
        const nextRec = packMarksSemester(marksData, semName, sidStr, prevRec);
        if (nextRec) {
            const changed = !prevRec
                || prevRec.n !== nextRec.n
                || prevRec.o !== nextRec.o
                || JSON.stringify(prevRec.c) !== JSON.stringify(nextRec.c);
            if (changed) {
                bucket.semesters[sidStr] = nextRec;
                const pIdx = bucket.probedEmpty.indexOf(sidStr);
                if (pIdx !== -1) bucket.probedEmpty.splice(pIdx, 1);
                changedArchive = true;
            }
        }
    }

    if (changedArchive || allArchive[archScope]) {
        allArchive[archScope] = bucket;
    }

    return {
        allArchive,
        changedArchive,
        archivedSemesters: summarizeArchiveBucket(bucket),
        archScope
    };
}

function _robustDiffAndSave(marksData, semesterId, semesterName, studentId, callback) {
    if (typeof studentId === 'function') {
        callback = studentId;
        studentId = null;
    }
    _readStorage(localStored => {
        _migrateSnapsFromSync(localStored, async (allStored) => {
            try {
            const explicitStudent = normalizeStudentScope(studentId);
            const existingActive = normalizeStudentScope(allStored.ff_active_student_id);
            const studentScope = explicitStudent || existingActive || 'default';
            const keysToRemove = [];
            const localWrites = { ff_schema_version: SCHEMA_VERSION };
            if (explicitStudent) {
                localWrites.ff_active_student_id = explicitStudent;
            }

            // Capture persisted badge state BEFORE any migration or self-healing mutates it
            const rawPrevBadgesJson = JSON.stringify(allStored.ff_badge_timestamps || {});

            if (allStored.ff_schema_version === 3) {
                // v3 -> v4 migration: adopt un-scoped snapshots & badges under studentScope instead of wiping
                const migratedSnaps = {};
                Object.keys(allStored).forEach(k => {
                    if (!k.startsWith(SNAP_PREFIX)) return;
                    const rest = k.slice(SNAP_PREFIX.length);
                    const sep = rest.indexOf('__');
                    if (sep === -1) return;
                    const semPart = rest.slice(0, sep);
                    const coursePart = rest.slice(sep + 2);
                    const newKey = `${SNAP_PREFIX}${studentScope}__${semPart}__${coursePart}`;
                    migratedSnaps[newKey] = allStored[k];
                    keysToRemove.push(k);
                    delete allStored[k];
                });
                Object.assign(allStored, migratedSnaps);
                Object.assign(localWrites, migratedSnaps);

                const oldBadges = allStored.ff_badge_timestamps || {};
                const migratedBadges = {};
                Object.entries(oldBadges).forEach(([k, v]) => {
                    const colonCount = (k.match(/::/g) || []).length;
                    if (colonCount === 1) {
                        migratedBadges[`${studentScope}::${k}`] = v;
                    } else {
                        migratedBadges[k] = v;
                    }
                });
                allStored.ff_badge_timestamps = migratedBadges;
            } else if (allStored.ff_schema_version !== SCHEMA_VERSION) {
                // Legacy pre-v3 schema cleanup
                const keysToWipe = Object.keys(allStored).filter(k => k.startsWith(SNAP_PREFIX));
                keysToWipe.push('ff_badge_timestamps', 'ff_badge_timestamps_updated_at', 'ff_schema_version');
                await storageLocalRemove(keysToWipe).catch(() => {});
                try {
                    chrome.storage.sync.remove(['ff_badge_timestamps', 'ff_badge_timestamps_updated_at', 'ff_schema_version'], () => { if (chrome.runtime.lastError) {} });
                } catch (e) {}
                allStored = {};
            }

            // Self-heal already-upgraded v3.0.0 storage: adopt stranded unscoped badges, 'default' scope, and roll<->email aliases
            const canAdoptUnscopedOrDefault =
                !existingActive ||
                existingActive === studentScope ||
                isSameStudentAlias(existingActive, studentScope);

            const adoptScopeIntoTarget = (srcScope) => {
                if (!srcScope || srcScope === studentScope) return;
                const srcSnapPrefix = `${SNAP_PREFIX}${srcScope}__`;
                const targetSnapPrefix = `${SNAP_PREFIX}${studentScope}__`;
                Object.keys(allStored).forEach(k => {
                    if (!k.startsWith(srcSnapPrefix)) return;
                    const suffix = k.slice(srcSnapPrefix.length);
                    const newKey = `${targetSnapPrefix}${suffix}`;
                    if (!(newKey in allStored)) {
                        allStored[newKey] = allStored[k];
                        localWrites[newKey] = allStored[k];
                    }
                    keysToRemove.push(k);
                    delete allStored[k];
                });

                const curBadges = allStored.ff_badge_timestamps || {};
                const srcBadgePrefix = `${srcScope}::`;
                const nextBadges = {};
                Object.entries(curBadges).forEach(([k, v]) => {
                    if (k.startsWith(srcBadgePrefix)) {
                        const newKey = `${studentScope}::${k.slice(srcBadgePrefix.length)}`;
                        const existingTarget = curBadges[newKey] || nextBadges[newKey];
                        if (!existingTarget || ((v && v.timestamp) || 0) > ((existingTarget && existingTarget.timestamp) || 0)) {
                            nextBadges[newKey] = v;
                        }
                    } else if (!(k in nextBadges)) {
                        nextBadges[k] = v;
                    }
                });
                allStored.ff_badge_timestamps = nextBadges;
            };

            if (studentScope !== 'default') {
                if (canAdoptUnscopedOrDefault) {
                    adoptScopeIntoTarget('default');
                }
                if (existingActive && existingActive !== studentScope && isSameStudentAlias(existingActive, studentScope)) {
                    adoptScopeIntoTarget(existingActive);
                }
            }

            if (canAdoptUnscopedOrDefault && allStored.ff_badge_timestamps) {
                const healedBadges = {};
                Object.entries(allStored.ff_badge_timestamps).forEach(([k, v]) => {
                    const colonCount = (k.match(/::/g) || []).length;
                    if (colonCount === 1) {
                        const scopedKey = `${studentScope}::${k}`;
                        if (!(scopedKey in allStored.ff_badge_timestamps) && !(scopedKey in healedBadges)) {
                            healedBadges[scopedKey] = v;
                        }
                    } else {
                        healedBadges[k] = v;
                    }
                });
                allStored.ff_badge_timestamps = healedBadges;
            }

            // Student & semester scoped prefix: ff_snap_{studentScope}__{semId}__{courseName}
            const semPrefix = `${SNAP_PREFIX}${studentScope}__${semesterId}__`;
            const isEmptyMarks = !Array.isArray(marksData) || marksData.length === 0;
            const hasExistingSnaps = Object.keys(allStored).some(k => k.startsWith(semPrefix));
            const isFirstRun = isEmptyMarks ? false : !hasExistingSnaps;

            const badgeTimestamps = { ...(allStored.ff_badge_timestamps || {}) };
            const now = Date.now();

            // Badge key prefix for this student + semester
            const studentBadgePrefix = `${studentScope}::`;
            const badgeSemPrefix = `${studentBadgePrefix}${semesterId}::`;

            if (!isEmptyMarks) {
                // Only manage keys within THIS student & semester
                const activeKeys = new Set(marksData.map(c => semPrefix + c.courseName));
                Object.keys(allStored).forEach(k => {
                    if (k.startsWith(semPrefix) && !activeKeys.has(k)) {
                        keysToRemove.push(k);
                    }
                });

                marksData.forEach(course => {
                    const storeKey  = semPrefix + course.courseName;
                    const oldCourse = allStored[storeKey] || {};
                    const newCourse = {};

                    course.categories.forEach(cat => {
                        cat.items.forEach(item => {
                            const snapKey = buildSnapshotKey(course.courseName, cat.name, item.label);
                            const val     = `${item.obtained}|${item.total}`;
                            newCourse[snapKey] = val;

                            if (isFirstRun) return;

                            const uiKey = `${badgeSemPrefix}${course.courseName}||${cat.name}||${item.label}`;
                            
                            if (!(snapKey in oldCourse)) {
                                // Only trigger a NEW badge/email if the item actually has grades.
                                if (item.obtained !== null) {
                                    badgeTimestamps[uiKey] = { type: 'NEW', timestamp: now, semName: semesterName || semesterId };
                                }
                            } else {
                                let oldValStr = oldCourse[snapKey];
                                let [oldObtained, oldTotal] = oldValStr.split('|');
                                if (oldTotal === 'undefined') oldTotal = String(item.total);
                                const normalizedOldVal = `${oldObtained}|${oldTotal}`;

                                if (normalizedOldVal !== val) {
                                    if (oldObtained === 'null' && item.obtained !== null) {
                                        badgeTimestamps[uiKey] = { type: 'NEW', timestamp: now, semName: semesterName || semesterId };
                                    } else {
                                        badgeTimestamps[uiKey] = { type: 'UPDATED', timestamp: now, semName: semesterName || semesterId };
                                    }
                                }
                            }
                        });
                    });
                    localWrites[storeKey] = newCourse;
                });

                // Build valid keys for THIS student + semester only
                const validUiKeys = new Set();
                marksData.forEach(course => {
                    course.categories.forEach(cat => {
                        cat.items.forEach(item => {
                            validUiKeys.add(`${badgeSemPrefix}${course.courseName}||${cat.name}||${item.label}`);
                        });
                    });
                });

                // Only prune badges belonging to THIS student & semester
                for (const uiKey in badgeTimestamps) {
                    if (!uiKey.startsWith(badgeSemPrefix)) continue;
                    if (!validUiKeys.has(uiKey)) {
                        delete badgeTimestamps[uiKey];
                    } else if (now - badgeTimestamps[uiKey].timestamp > BADGE_EXPIRY_MS) {
                        delete badgeTimestamps[uiKey];
                    }
                }
            } else {
                // Empty parse guard: never wipe existing snapshots or active badges on empty parse; only expire old badges
                for (const uiKey in badgeTimestamps) {
                    if (!uiKey.startsWith(badgeSemPrefix)) continue;
                    if (now - badgeTimestamps[uiKey].timestamp > BADGE_EXPIRY_MS) {
                        delete badgeTimestamps[uiKey];
                    }
                }
            }

            const changed = new Set();
            const newUpdates = [];
            const allUpdates = [];
            
            for (const uiKey in badgeTimestamps) {
                // Isolate Updates drawer & changed badges strictly to the current student
                if (!uiKey.startsWith(studentBadgePrefix)) continue;

                if (uiKey.startsWith(badgeSemPrefix)) {
                    const displayKey = uiKey.substring(badgeSemPrefix.length);
                    changed.add(displayKey + '|' + badgeTimestamps[uiKey].type);
                    if (badgeTimestamps[uiKey].timestamp === now) {
                        const sName = badgeTimestamps[uiKey].semName || semesterName || semesterId;
                        newUpdates.push(`[${sName}] ${displayKey.replace(/\|\|/g, ' > ')} (${badgeTimestamps[uiKey].type})`);
                    }
                }
                
                const afterStudent = uiKey.substring(studentBadgePrefix.length);
                const firstColon = afterStudent.indexOf('::');
                if (firstColon === -1) continue;
                const semId = afterStudent.substring(0, firstColon);
                const rest = afterStudent.substring(firstColon + 2);
                const parts = rest.split('||');
                if (parts.length !== 3) continue;
                
                const courseName = parts[0];
                const catName = parts[1];
                const itemLabel = parts[2];
                
                const snapKey = `${SNAP_PREFIX}${studentScope}__${semId}__${courseName}`;
                const courseObj = localWrites[snapKey] || allStored[snapKey] || {};
                const itemSnapKey = `${catName}||${itemLabel}`;
                const valStr = courseObj[itemSnapKey] || "";
                let obtained = null, total = null;
                if (valStr) {
                    const valParts = valStr.split('|');
                    obtained = valParts[0] === 'null' ? null : parseFloat(valParts[0]);
                    total = valParts[1] === 'undefined' ? null : parseFloat(valParts[1]);
                }
                
                const codeMatch = courseName.match(/^([A-Z]{2,4}\d{4})/i);
                const courseCode = codeMatch ? codeMatch[1] : courseName.substring(0, 7);
                const sName = badgeTimestamps[uiKey].semName || (uiKey.startsWith(badgeSemPrefix) ? (semesterName || semesterId) : semId);
                
                allUpdates.push({
                    semId,
                    semName: sName,
                    courseCode,
                    fullCourseName: courseName,
                    catName,
                    item: { label: itemLabel, obtained, total },
                    type: badgeTimestamps[uiKey].type,
                    courseKey: uiKey,
                    queueString: `[${sName}] ${rest.replace(/\|\|/g, ' > ')} (${badgeTimestamps[uiKey].type})`
                });
            }

            const emailState = await storageLocalGet(['userEmail', 'emailLinkedStudentScope']);
            const scopeEval = evaluateEmailStudentScope(
                explicitStudent,
                studentScope,
                emailState && emailState.userEmail,
                emailState && emailState.emailLinkedStudentScope
            );
            if (scopeEval.adoptScope) {
                localWrites.emailLinkedStudentScope = scopeEval.adoptScope;
            }
            if (newUpdates.length > 0 && !isFirstRun && scopeEval.canQueue) {
                await queueEmailUpdates(newUpdates);
            }

            // Persist compact all-semester Marks archive strictly in chrome.storage.local
            const archRes = applyArchiveUpdateInMemory(
                allStored[MARKS_ARCHIVE_KEY],
                explicitStudent || studentScope,
                existingActive,
                semesterId,
                semesterName,
                marksData
            );
            if (archRes.changedArchive) {
                localWrites[MARKS_ARCHIVE_KEY] = archRes.allArchive;
            }

            // Await local snapshot persistence before releasing diffQueue
            if (keysToRemove.length > 0) {
                await storageLocalRemove(keysToRemove).catch(() => {});
            }
            await storageLocalSet(localWrites).catch(err => {
                console.warn('ReFlex: Could not save snapshots.', err && err.message ? err.message : err);
            });

            if (JSON.stringify(badgeTimestamps) !== rawPrevBadgesJson) {
                await writeBadges(badgeTimestamps);
            }
            callback(changed, allUpdates, newUpdates.length > 0, archRes.archivedSemesters);
            } catch (syncError) {
                console.error("ReFlex Background: Ghost freeze caught in _robustDiffAndSave", syncError);
                callback(new Set(), [], false);
            }
        });
    });
}
