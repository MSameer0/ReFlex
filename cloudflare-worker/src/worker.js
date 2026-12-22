import { DurableObject } from "cloudflare:workers";

async function sha256Prefix(str) {
  const bytes = new TextEncoder().encode(String(str));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function utcDayBounds(dateStr, fallbackNow) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  if (!match) {
    return {
      endOfDayMs: fallbackNow + 86400000,
      cleanupAtMs: fallbackNow + 172800000
    };
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  return {
    endOfDayMs: Date.UTC(year, monthIndex, day + 1, 0, 0, 0),
    cleanupAtMs: Date.UTC(year, monthIndex, day + 2, 0, 0, 0)
  };
}

function jsonResponse(payload, status, corsHeaders) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders }
  });
}

/**
 * SQLite-backed Durable Object sharded by UTC date for atomic rate limiting
 * and Brevo exhaustion cooldown tracking.
 */
export class RateLimiterDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.schemaReady = false;
    this.alarmScheduled = false;
  }

  ensureSchema() {
    if (this.schemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS counters (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL
      )
    `);
    this.schemaReady = true;
  }

  async ensureCleanupAlarm(dateStr, now) {
    if (this.alarmScheduled) return;
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null) {
      await this.ctx.storage.setAlarm(utcDayBounds(dateStr, now).cleanupAtMs);
    }
    this.alarmScheduled = true;
  }

  getActiveCount(key, now) {
    const rows = this.ctx.storage.sql
      .exec("SELECT count, expires_at FROM counters WHERE key = ?", key)
      .toArray();
    if (rows.length === 0 || Number(rows[0].expires_at) <= now) {
      return 0;
    }
    return Number(rows[0].count) || 0;
  }

  isActiveFlag(key, now) {
    const rows = this.ctx.storage.sql
      .exec("SELECT expires_at FROM counters WHERE key = ?", key)
      .toArray();
    return rows.length > 0 && Number(rows[0].expires_at) > now;
  }

  setCounter(key, count, expiresAt) {
    this.ctx.storage.sql.exec(
      `INSERT INTO counters (key, count, expires_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET count = excluded.count, expires_at = excluded.expires_at`,
      key,
      count,
      expiresAt
    );
  }

  async checkAuth(ip, hourBucket, now, dateStr) {
    const result = this.ctx.storage.transactionSync(() => {
      this.ensureSchema();
      const key = `auth:${ip}:${hourBucket}`;
      const count = this.getActiveCount(key, now);
      if (count >= 40) {
        return { allowed: false };
      }
      this.setCounter(key, count + 1, (hourBucket + 1) * 3600000);
      return { allowed: true };
    });

    if (result.allowed) {
      await this.ensureCleanupAlarm(dateStr, now);
    }
    return result;
  }

  async checkRefresh(tokHash, ip, hourBucket, now, dateStr) {
    const result = this.ctx.storage.transactionSync(() => {
      this.ensureSchema();
      const tokKey = `refresh_tok:${tokHash}:${hourBucket}`;
      const ipKey = `refresh_ip:${ip}:${hourBucket}`;
      const tokCount = this.getActiveCount(tokKey, now);
      const ipCount = this.getActiveCount(ipKey, now);
      if (tokCount >= 10 || ipCount >= 300) {
        return { allowed: false };
      }
      const exp = (hourBucket + 1) * 3600000;
      this.setCounter(tokKey, tokCount + 1, exp);
      this.setCounter(ipKey, ipCount + 1, exp);
      return { allowed: true };
    });

    if (result.allowed) {
      await this.ensureCleanupAlarm(dateStr, now);
    }
    return result;
  }

  async checkAndConsumeEmail(emailKey, ip, minBucket, now, dateStr, accountCount) {
    const result = this.ctx.storage.transactionSync(() => {
      this.ensureSchema();

      const dailyCount = this.getActiveCount("daily", now);
      if (dailyCount >= 600) {
        return { allowed: false, error: "Global daily email limit reached. Try again tomorrow." };
      }

      const emailMinKey = `email_min:${emailKey}`;
      if (this.isActiveFlag(emailMinKey, now)) {
        return { allowed: false, error: "Rate limit exceeded for this email. Please wait 60 seconds." };
      }

      const emailDayKey = `email_day:${emailKey}`;
      const emailDayCount = this.getActiveCount(emailDayKey, now);
      if (emailDayCount >= 30) {
        return { allowed: false, error: "Daily email limit reached for this account." };
      }

      const ipMinKey = `ip_min:${ip}:${minBucket}`;
      const ipCount = this.getActiveCount(ipMinKey, now);
      if (ipCount >= 60) {
        return { allowed: false, error: "Network rate limit exceeded. Please try again shortly." };
      }

      const dayExp = utcDayBounds(dateStr, now).endOfDayMs;
      this.setCounter("daily", dailyCount + 1, dayExp);
      this.setCounter(emailMinKey, 1, now + 60000);
      this.setCounter(emailDayKey, emailDayCount + 1, dayExp);
      this.setCounter(ipMinKey, ipCount + 1, (minBucket + 1) * 60000);

      const exhaustedFlags = [];
      for (let i = 0; i < accountCount; i++) {
        exhaustedFlags.push(this.isActiveFlag(`brevo_exhausted:${i}`, now));
      }

      return { allowed: true, exhaustedFlags };
    });

    if (result.allowed) {
      await this.ensureCleanupAlarm(dateStr, now);
    }
    return result;
  }

  async markBrevoExhausted(index, expiresAt, dateStr, now) {
    this.ctx.storage.transactionSync(() => {
      this.ensureSchema();
      this.setCounter(`brevo_exhausted:${index}`, 1, expiresAt);
    });
    await this.ensureCleanupAlarm(dateStr, now);
  }

  async alarm() {
    this.schemaReady = false;
    this.alarmScheduled = false;
    await this.ctx.storage.deleteAll();
  }
}

export default {
  async fetch(request, env, ctx) {
    const requestOrigin = request.headers.get("Origin");
    // Match our extension ID across Chromium (chrome-extension://, extension://) and Firefox (moz-extension://)
    const extensionId = "hljpjnkdjelocgcgocknamkjafgbfkfg";
    const expectedClientId = "650320840540-bjo54gekj5o1m0s5cmekiq6c86op2f5e.apps.googleusercontent.com";
    const expectedRedirectUri = `https://${extensionId}.chromiumapp.org/`;
    const firefoxRedirectUri = "https://4c7fd20e541415917e775a2bc5b1dd192b4d1bea.extensions.allizom.org/";
    const allowedRedirectUris = new Set([expectedRedirectUri, firefoxRedirectUri]);
    const isAllowedChromiumExt = Boolean(
      requestOrigin &&
      requestOrigin.endsWith("://" + extensionId) &&
      /^(chrome-extension|extension)$/.test(requestOrigin.split("://")[0])
    );
    const isAllowedFirefoxExt = Boolean(
      requestOrigin && /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestOrigin)
    );
    const isAllowedExtension = isAllowedChromiumExt || isAllowedFirefoxExt;
    const corsOrigin = isAllowedExtension ? requestOrigin : "chrome-extension://" + extensionId;

    const corsHeaders = {
      "Access-Control-Allow-Origin": corsOrigin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };

    // Handle CORS preflight request
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    // We only accept POST requests
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: corsHeaders });
    }

    // Reject requests not originating from our extension
    if (!isAllowedExtension) {
      return jsonResponse({ error: "Forbidden origin" }, 403, corsHeaders);
    }

    const url = new URL(request.url);
    const ip = request.headers.get("cf-connecting-ip") || "unknown-ip";

    try {
      if (env.FLOOD_LIMITER) {
        const { success: floodAllowed } = await env.FLOOD_LIMITER.limit({ key: ip });
        if (!floodAllowed) {
          return jsonResponse({ error: "Too many requests from this network" }, 429, corsHeaders);
        }
      }

      let data;
      try {
        data = await request.json();
      } catch (e) {
        return jsonResponse({ error: "Invalid JSON body" }, 400, corsHeaders);
      }

      const now = Date.now();
      const dateStr = new Date(now).toISOString().split("T")[0];
      const hourBucket = Math.floor(now / 3600000);
      const minBucket = Math.floor(now / 60000);
      const getLimiter = () => env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(dateStr));

      // OAuth Token Exchange Endpoint (Initial Login)
      if (url.pathname === "/api/auth") {
        const { code, redirect_uri, client_id } = data;
        if (!code || !redirect_uri || !client_id) {
          return jsonResponse({ error: "Missing auth parameters" }, 400, corsHeaders);
        }
        if (client_id !== expectedClientId || !allowedRedirectUris.has(redirect_uri)) {
          return jsonResponse({ error: "Invalid OAuth client or redirect URI" }, 403, corsHeaders);
        }

        // Fixed-window hourly IP limit (campus NAT friendly)
        const authLimit = await getLimiter().checkAuth(ip, hourBucket, now, dateStr);
        if (!authLimit.allowed) {
          return jsonResponse({ error: "Too many auth requests from this network" }, 429, corsHeaders);
        }

        if (!env.GOOGLE_CLIENT_SECRET) {
          return jsonResponse({ error: "Server configuration error" }, 500, corsHeaders);
        }

        const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: client_id,
            client_secret: env.GOOGLE_CLIENT_SECRET,
            code: code,
            grant_type: "authorization_code",
            redirect_uri: redirect_uri
          })
        });

        const tokenData = await tokenResponse.json();
        return jsonResponse(tokenData, tokenResponse.ok ? 200 : tokenResponse.status, corsHeaders);
      }

      // OAuth Token Refresh Endpoint (Silent Refresh)
      if (url.pathname === "/api/refresh") {
        const { refresh_token, client_id } = data;
        if (!refresh_token || !client_id) {
          return jsonResponse({ error: "Missing refresh parameters" }, 400, corsHeaders);
        }
        if (client_id !== expectedClientId) {
          return jsonResponse({ error: "Invalid OAuth client" }, 403, corsHeaders);
        }

        // Fixed-window limits: 10/hr per refresh token + 300/hr per IP (supports shared FAST Wi-Fi NAT)
        const tokHash = await sha256Prefix(refresh_token);
        const refreshLimit = await getLimiter().checkRefresh(tokHash, ip, hourBucket, now, dateStr);
        if (!refreshLimit.allowed) {
          return jsonResponse({ error: "Too many refresh requests" }, 429, corsHeaders);
        }

        if (!env.GOOGLE_CLIENT_SECRET) {
          return jsonResponse({ error: "Server configuration error" }, 500, corsHeaders);
        }

        const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: client_id,
            client_secret: env.GOOGLE_CLIENT_SECRET,
            refresh_token: refresh_token,
            grant_type: "refresh_token"
          })
        });

        const tokenData = await tokenResponse.json();
        return jsonResponse(tokenData, tokenResponse.ok ? 200 : tokenResponse.status, corsHeaders);
      }

      // Email Sending Endpoint
      if (url.pathname === "/api/email") {
        // Verify Google OAuth Token to prevent abuse
        const authHeader = request.headers.get("Authorization");
        if (!authHeader || !authHeader.startsWith("Bearer ")) {
          return jsonResponse({ error: "Missing or invalid Authorization header" }, 401, corsHeaders);
        }

        const token = authHeader.split(" ")[1];

        // The extension will send the user's email and the update text
        const userEmail = data.email;
        const updateMessageRaw = data.message;

        if (!userEmail || !updateMessageRaw) {
          return jsonResponse({ error: "Missing email or message data" }, 400, corsHeaders);
        }

        const rawMsg = String(updateMessageRaw);
        if (rawMsg.length > 4000 || rawMsg.split("<br>").length > 50) {
          return jsonResponse({ error: "Message exceeds maximum allowed length" }, 400, corsHeaders);
        }

        // Sanitize the message for HTML while keeping raw plain-text lines for textContent
        const plainLines = rawMsg.split("<br>").map(s => s.trim()).filter(Boolean);
        let totalUpdateCount = plainLines.length;
        if (plainLines.length > 1) {
          const tailMatch = /^\.\.\.and (\d+) more updates?\b/i.exec(plainLines[plainLines.length - 1]);
          if (tailMatch) {
            totalUpdateCount = (plainLines.length - 1) + Number(tailMatch[1]);
          }
        }
        const emailSubject = totalUpdateCount > 1
          ? `ReFlex: Grade/Portal Update Detected! (${totalUpdateCount} updates)`
          : "ReFlex: Grade/Portal Update Detected!";
        const textContent = [
          "ReFlex Alert",
          "",
          "Hi there,",
          "ReFlex has detected a new update on your FAST-NUCES portal:",
          "",
          plainLines.map(line => `- ${line}`).join("\n"),
          "",
          "Open Flex Portal: https://flexstudent.nu.edu.pk/",
          "",
          "Sent securely via the ReFlex Extension."
        ].join("\n");
        const updateMessage = rawMsg.split("<br>").map(str => {
          return str.replace(/[&<>"']/g, match => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
          }[match]));
        }).join("<br>");

        // Verify the token with Google
        const tokenInfoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`);
        if (!tokenInfoRes.ok) {
          return jsonResponse({ error: "Invalid Google token" }, 401, corsHeaders);
        }

        const tokenInfo = await tokenInfoRes.json();
        const normEmail = String(userEmail).trim().toLowerCase();
        if (String(tokenInfo.email || "").trim().toLowerCase() !== normEmail) {
          return jsonResponse({ error: "Token email does not match requested email" }, 403, corsHeaders);
        }
        if (tokenInfo.email_verified !== true && tokenInfo.email_verified !== "true") {
          return jsonResponse({ error: "Google account email is not verified" }, 403, corsHeaders);
        }

        // Ensure the token was generated for OUR Extension Client ID
        if (tokenInfo.aud !== expectedClientId) {
          return jsonResponse({ error: "Unauthorized Client ID" }, 403, corsHeaders);
        }

        // Retrieve all available keys configured in Cloudflare secrets
        // Map each key to its specific verified sender email to prevent account linking
        const apiAccounts = [
          { name: "BREVO_API_KEY_1", key: env.BREVO_API_KEY,   email: "shayanasim.dev@gmail.com" },
          { name: "BREVO_API_KEY_2", key: env.BREVO_API_KEY_2, email: "shaneasim979@gmail.com" }
        ].filter(account => Boolean(account.key));

        if (apiAccounts.length === 0) {
          return jsonResponse({ error: "Email service unavailable" }, 500, corsHeaders);
        }

        // Atomic rate limiting + Brevo cooldown lookup via SQLite Durable Object (email hashed)
        const emailHash = await sha256Prefix(normEmail);
        const limiter = getLimiter();
        const limitRes = await limiter.checkAndConsumeEmail(
          emailHash,
          ip,
          minBucket,
          now,
          dateStr,
          apiAccounts.length
        );
        if (!limitRes.allowed) {
          return jsonResponse({ error: limitRes.error }, 429, corsHeaders);
        }

        const exhaustedFlags = limitRes.exhaustedFlags || [];
        const anyFresh = exhaustedFlags.some(flag => !flag);

        let emailResult;
        let res;

        for (let i = 0; i < apiAccounts.length; i++) {
          if (anyFresh && exhaustedFlags[i]) continue;

          res = await fetch("https://api.brevo.com/v3/smtp/email", {
            method: "POST",
            headers: {
              "api-key": apiAccounts[i].key,
              "Content-Type": "application/json",
              "Accept": "application/json"
            },
            body: JSON.stringify({
              sender: {
                name: "ReFlex Notifications",
                email: apiAccounts[i].email
              },
              to: [{ email: userEmail }],
              subject: emailSubject,
              textContent,
              htmlContent: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 500px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
                <div style="background-color: #4f46e5; padding: 24px; text-align: center;">
                  <h2 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600; letter-spacing: 0.5px;">ReFlex Alert</h2>
                </div>
                <div style="padding: 32px 24px;">
                  <p style="color: #374151; font-size: 16px; margin-top: 0;">Hi there,</p>
                  <p style="color: #4b5563; font-size: 15px; line-height: 1.5;">ReFlex has detected a new update on your FAST-NUCES portal:</p>
                  
                  <div style="background-color: #f3f4f6; border-left: 4px solid #4f46e5; padding: 16px; margin: 24px 0; border-radius: 0 8px 8px 0;">
                    <p style="color: #111827; font-size: 15px; font-weight: 600; margin: 0; line-height: 1.4;">${updateMessage}</p>
                  </div>
                  
                  <div style="text-align: center; margin-top: 32px;">
                    <a href="https://flexstudent.nu.edu.pk/" style="display: inline-block; background-color: #4f46e5; color: #ffffff; font-weight: 600; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-size: 15px;">
                      Open Flex Portal
                    </a>
                  </div>
                </div>
                <div style="background-color: #f9fafb; padding: 16px; text-align: center; border-top: 1px solid #e5e7eb;">
                  <p style="color: #9ca3af; font-size: 12px; margin: 0;">Sent securely via the ReFlex Extension.</p>
                </div>
              </div>
            `
            })
          });

          const textResponse = await res.text();
          try {
            emailResult = JSON.parse(textResponse);
          } catch (e) {
            emailResult = textResponse;
          }

          if (res.ok) {
            break;
          }

          if (res.status === 400) {
            break;
          }

          if (res.status === 402 || res.status === 429) {
            const failNow = Date.now();
            ctx.waitUntil(
              limiter.markBrevoExhausted(i, failNow + 3600000, dateStr, failNow).catch((err) => {
                console.error(JSON.stringify({ event: "brevo_cooldown_mark_failed", index: i, error: String(err) }));
              })
            );
          }
        }

        if (!res || !res.ok) {
          console.error(JSON.stringify({
            event: "brevo_delivery_failed",
            status: res ? res.status : "no-res",
            result: emailResult
          }));
          return jsonResponse(
            { error: "Email delivery failed. Please try again later." },
            res ? res.status : 503,
            corsHeaders
          );
        }

        return jsonResponse({ success: true }, 200, corsHeaders);
      }

      return jsonResponse({ error: "Endpoint not found" }, 404, corsHeaders);

    } catch (error) {
      console.error(JSON.stringify({
        event: "worker_unhandled_error",
        path: url.pathname,
        error: error && error.message ? error.message : String(error)
      }));
      return jsonResponse({ error: "Internal server error" }, 500, corsHeaders);
    }
  }
};
