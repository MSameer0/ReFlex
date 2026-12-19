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
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "gradeCheck") {
        // 1. Process any pending emails independently of the Flex session
        processEmailQueue();
        
        // 2. Attempt to fetch new grades from the background
        checkGradesInBackground();
    } else if (alarm.name === "emailQueueCheck") {
        processEmailQueue();
    } else if (alarm.name === "closeOffscreen") {
        closeOffscreenIfIdle();
    }
});

let diffQueue = Promise.resolve();
let emailQueueChain = Promise.resolve();
let emailSendInFlight = false;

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
    return (sender && sender.tab && typeof sender.tab.url === 'string')
        ? sender.tab.url
        : (sender && typeof sender.url === 'string' ? sender.url : '');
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

async function decryptLoginSecret(record) {
    try {
        if (!record || typeof record.iv !== 'string' || typeof record.ciphertext !== 'string') {
            return null;
        }
        const key = await getOrCreateVaultKey(false);
        if (!key) return null;
        const iv = base64ToBytes(record.iv);
        const data = base64ToBytes(record.ciphertext);
        const plainBuf = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv },
            key,
            data
        );
        const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
        if (!parsed || typeof parsed.roll !== 'string' || typeof parsed.password !== 'string' || !parsed.roll || !parsed.password) {
            return null;
        }
        return { roll: parsed.roll, password: parsed.password };
    } catch (e) {
        return null;
    }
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
            const verified = await decryptLoginSecret(pending);
            if (!verified) {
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
            const decrypted = await decryptLoginSecret(record);
            if (!decrypted) {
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
                    const payload = {
                        isLoggedIn: true,
                        userEmail: userEmail,
                        authToken: accessToken,
                        tokenExpiry: Date.now() + (expiresIn * 1000),
                        ff_auth_epoch: (Number(prev && prev.ff_auth_epoch) || 0) + 1
                    };
                    if (savedRefresh) payload.refreshToken = savedRefresh;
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
    } else if (request.action === 'triggerEmailQueue') {
        Promise.resolve(processEmailQueue())
            .finally(() => sendResponse({ status: "completed" }));
        return true;
    } else if (request.action === 'queueEmail') {
        Promise.resolve(queueEmailUpdates(request.updates))
            .finally(() => sendResponse({ status: "queued" }));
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
                    _robustDiffAndSave(request.marksData, semId, semName, studentId, (changedKeysSet, allUpdates) => {
                        sendResponse({ changedKeys: Array.from(changedKeysSet), allUpdates });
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
    }
});

function processMarkAsRead(uiKeys, queueStrings, semesterId, studentId = null) {
    uiKeys = Array.isArray(uiKeys) ? uiKeys : [];
    queueStrings = Array.isArray(queueStrings) ? queueStrings : [];

    // 1. Remove from Email Queue
    const queueRemoval = runEmailQueueMutation(async () => {
        const res = await storageLocalGet(['pending_email_queue']);
        if (res.pending_email_queue && res.pending_email_queue.length > 0) {
            const newQueue = res.pending_email_queue.filter(item => !queueStrings.includes(item));
            
            if (newQueue.length === 0) {
                // If queue is now empty, delete it and the timer
                await storageLocalRemove(['pending_email_queue', 'email_queue_start_time']);
            } else if (newQueue.length !== res.pending_email_queue.length) {
                await storageLocalSet({ pending_email_queue: newQueue });
            }
        }
    });

    // 2. Remove Badges from UI
    const badgeRemoval = diffQueue = diffQueue.then(() => {
        return new Promise((resolve) => {
            _readStorage(async (allStored) => {
                const studentScope = normalizeStudentScope(studentId) || normalizeStudentScope(allStored.ff_active_student_id) || 'default';
                const badgeSemPrefix = `${studentScope}::${semesterId}::`;
                const legacySemPrefix = `${semesterId}::`;
                let badges = { ...(allStored.ff_badge_timestamps || {}) };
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
                resolve();
            });
        });
    }).catch(e => { console.error('ReFlex Background: diffQueue recovered from error:', e); return Promise.resolve(); });

    return Promise.all([queueRemoval, badgeRemoval]);
}

function queueEmailUpdates(updatesArray) {
    if (!Array.isArray(updatesArray) || updatesArray.length === 0) return Promise.resolve();

    return runEmailQueueMutation(async () => {
        const res = await storageLocalGet(['pending_email_queue', 'email_queue_start_time']);
        let queue = res.pending_email_queue || [];
        let startTime = res.email_queue_start_time || Date.now();
        const wasEmpty = queue.length === 0;
        
        let added = false;
        let queueSet = new Set(queue);
        updatesArray.forEach(update => {
            if (!queueSet.has(update)) {
                queueSet.add(update);
                queue.push(update);
                added = true;
            }
        });

        if (added) {
            await storageLocalSet({ 
                pending_email_queue: queue,
                email_queue_start_time: wasEmpty ? Date.now() : startTime 
            });
            if (wasEmpty) {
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
                // Check if 30 minutes have passed since the first item was queued (with a 60-second alarm buffer)
                if (Date.now() - res.email_queue_start_time >= (30 * 60 * 1000) - 60000) {
                    const itemsToSend = [...res.pending_email_queue];
                    emailJob = {
                        userEmail: res.userEmail,
                        messageStr: itemsToSend.join('<br>'),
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
        fetch('https://reflex-notifier.shayanasim-dev.workers.dev/api/refresh', {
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
            chrome.storage.local.get(['email_auth_notified_time'], (res) => {
                const lastNotified = res.email_auth_notified_time || 0;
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
            return { ok: false, reason: 'missing-token' };
        }
        
    try {
        const r = await fetch('https://reflex-notifier.shayanasim-dev.workers.dev/api/email', {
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
            }

            if (!r.ok) {
                const errText = await r.text();
                console.error("ReFlex Background: Email Failed!", r.status, errText);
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
                console.log("ReFlex Background: Email Sent successfully!");
                // Clear ONLY the items we just successfully sent, protecting new items that arrived during the fetch
                await runEmailQueueMutation(async () => {
                    const qRes = await storageLocalGet(['pending_email_queue']);
                    let currentQueue = qRes.pending_email_queue || [];
                    let sentSet = new Set(itemsSent);
                    let remainingQueue = currentQueue.filter(item => !sentSet.has(item));
                    
                    if (remainingQueue.length > 0) {
                        // Keep new items that arrived and schedule another delayed send
                        await storageLocalSet({ 
                            pending_email_queue: remainingQueue,
                            email_queue_start_time: Date.now()
                        });
                        chrome.alarms.create('emailQueueCheck', { delayInMinutes: 30 });
                    } else {
                        await storageLocalRemove(['pending_email_queue', 'email_queue_start_time']);
                    }
                });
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
    try {
        const res = await fetch('https://flexstudent.nu.edu.pk/Student/Marks', { credentials: 'include' });
        if (!res.ok) return;

        const html = await res.text();
        
        let requestToken = '';
        const tokenMatch = html.match(/<input[^>]+name="__RequestVerificationToken"[^>]+value="([^"]+)"/i) || html.match(/<input[^>]+value="([^"]+)"[^>]+name="__RequestVerificationToken"/i);
        if (tokenMatch && tokenMatch[1]) {
            requestToken = tokenMatch[1];
        }
        
        // If the session expired, it redirects to the login page (or shows recaptcha / Cloudflare challenge)
        if (isAuthOrChallengeHtml(res, html)) {
            console.log("ReFlex Background: Session expired or challenge active. Waiting for user to log in again.");
            return;
        }

        const result = await parseHtmlOffscreen(html);
        const marksData = result?.marksData || result;  // Handle both new {marksData, semesterInfo} and legacy array format
        const semesterInfo = result?.semesterInfo || null;
        const parsedStudentId = result?.studentId || null;
        const defaultSemId = semesterInfo?.selectedId || 'unknown';
        const defaultSemName = semesterInfo?.selectedName || 'Current Semester';

        const processSemester = (mData, sId, sName, sStudentId) => {
            if (!mData || mData.length === 0) {
                console.log('ReFlex Background: Semester', sId, 'has no data. Skipping diff.');
                return;
            }
            diffQueue = diffQueue.then(() => {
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
        };

        // 1. Process the default semester
        processSemester(marksData, defaultSemId, defaultSemName, parsedStudentId);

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
                    
                    const oldRes = await fetch('https://flexstudent.nu.edu.pk/Student/StudentMarks', {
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
                            processSemester(oldMarksData, prevSemOpt.id, prevSemOpt.name, oldResult?.studentId || parsedStudentId);
                        }
                    }
                } catch (err) {
                    console.error("ReFlex Background: Failed fetching older semester", prevSemOpt.id, err);
                }
            }
        }
    } catch (e) {
        console.error("ReFlex Background Error:", e);
    }
}

// Expose to global scope for manual debugging in the console
self.checkGradesInBackground = checkGradesInBackground;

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
        await ensureOffscreenDocument();
        return await new Promise((resolve) => {
            chrome.runtime.sendMessage(message, (response) => {
                if (chrome.runtime.lastError) {
                    console.warn("ReFlex Background: offscreen error", chrome.runtime.lastError.message);
                }
                resolve(response || null);
            });
        });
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

            if (newUpdates.length > 0 && !isFirstRun) {
                chrome.storage.local.get(['userEmail'], (res) => {
                    if (res && res.userEmail) {
                        queueEmailUpdates(newUpdates);
                    }
                });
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
            callback(changed, allUpdates, newUpdates.length > 0);
            } catch (syncError) {
                console.error("ReFlex Background: Ghost freeze caught in _robustDiffAndSave", syncError);
                callback(new Set(), [], false);
            }
        });
    });
}
