const CONFIG = {
  VPLINK_API: "96666f5d096581a7d44abd0e08716d3e261286ac",
  API_SECRET: "PrimeXAthu",
  BOT_USERNAME: "PrimeXEarnXBot",
  PORTAL_URL: "https://safe-secure-portal.pages.dev",
  TURNSTILE_SECRET: "PASTE_YOUR_TURNSTILE_SECRET_HERE",
  CHECK_TURNSTILE_SERVER: false // Jab upar TURNSTILE_SECRET daal do toh isko true kar dena
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }

    // 1. CREATE VPLINK TASK
    if (request.method === "POST" && url.pathname === "/api/create-task") {
      try {
        if (!env.DB) {
          return new Response(JSON.stringify({ ok: false, error: "KV DB binding missing in Worker Settings!" }), { headers: cors });
        }

        const { userId, secret } = await request.json();
        if (secret !== CONFIG.API_SECRET) {
          return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { headers: cors });
        }

        const cd = await env.DB.get(`cd:${userId}`);
        if (cd) {
          return new Response(JSON.stringify({ ok: false, error: "cooldown" }), { headers: cors });
        }

        const token = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
        await env.DB.put(`task:${token}`, JSON.stringify({
          userId: String(userId),
          createdAt: Date.now(),
          verified: false
        }), { expirationTtl: 1800 });

        const portalDestination = `${CONFIG.PORTAL_URL}?token=${token}`;
        const vpApiUrl = `https://vplink.in/api?api=${CONFIG.VPLINK_API}&url=${encodeURIComponent(portalDestination)}`;

        let finalShortUrl = "";
        try {
          const vpRes = await fetch(vpApiUrl);
          const vpData = await vpRes.json();
          if (vpData && vpData.status === "success" && vpData.shortenedUrl) {
            finalShortUrl = vpData.shortenedUrl;
          }
        } catch (err) {}

        if (!finalShortUrl) {
          finalShortUrl = `https://vplink.in/st?api=${CONFIG.VPLINK_API}&url=${encodeURIComponent(portalDestination)}`;
        }

        return new Response(JSON.stringify({ ok: true, shortUrl: finalShortUrl }), { headers: cors });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: "Exception: " + e.message }), { headers: cors });
      }
    }

    // 2. VERIFY PORTAL (Anti-Bypass + Turnstile)
    if (request.method === "POST" && url.pathname === "/api/verify-portal") {
      try {
        const { token, cfTurnstileResponse } = await request.json();
        if (!token) {
          return new Response(JSON.stringify({ ok: false, error: "🚫 Bypass Detected! Direct access allowed nahi hai." }), { headers: cors });
        }

        const raw = await env.DB.get(`task:${token}`);
        if (!raw) {
          return new Response(JSON.stringify({ ok: false, error: "❌ Link expire ho gaya ya invalid hai! Bot se phir se task lo." }), { headers: cors });
        }

        const task = JSON.parse(raw);

        if ((Date.now() - task.createdAt) / 1000 < 8) {
          return new Response(JSON.stringify({ ok: false, error: "⚠️ Bypass Detected! Tumne VPLink skip kiya. Phir se karo." }), { headers: cors });
        }

        if (CONFIG.CHECK_TURNSTILE_SERVER) {
          const fd = new FormData();
          fd.append("secret", CONFIG.TURNSTILE_SECRET);
          fd.append("response", cfTurnstileResponse);
          const tsRes = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: fd });
          const tsJson = await tsRes.json();

          if (!tsJson.success) {
            return new Response(JSON.stringify({ ok: false, error: "❌ Turnstile verification fail! Phir se try karo." }), { headers: cors });
          }
        } else if (!cfTurnstileResponse) {
          return new Response(JSON.stringify({ ok: false, error: "❌ Please Turnstile captcha solve karo." }), { headers: cors });
        }

        task.verified = true;
        await env.DB.put(`task:${token}`, JSON.stringify(task), { expirationTtl: 1800 });

        return new Response(JSON.stringify({
          ok: true,
          botRedirect: `https://t.me/${CONFIG.BOT_USERNAME}?start=claim_${token}`
        }), { headers: cors });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: "Verify error: " + e.message }), { headers: cors });
      }
    }

    // 3. CLAIM REWARD (+12 Coins)
    if (request.method === "POST" && url.pathname === "/api/claim-reward") {
      try {
        const { userId, token, secret } = await request.json();
        if (secret !== CONFIG.API_SECRET) {
          return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { headers: cors });
        }

        const raw = await env.DB.get(`task:${token}`);
        if (!raw) {
          return new Response(JSON.stringify({ ok: false, error: "invalid_or_used" }), { headers: cors });
        }

        const task = JSON.parse(raw);
        if (!task.verified || task.userId !== String(userId)) {
          return new Response(JSON.stringify({ ok: false, error: "not_verified" }), { headers: cors });
        }

        await env.DB.delete(`task:${token}`);
        await env.DB.put(`cd:${userId}`, "1", { expirationTtl: 86400 });

        const uRaw = await env.DB.get(`user:${userId}`);
        const user = uRaw ? JSON.parse(uRaw) : { coins: 0, tasks: 0 };
        user.coins += 12;
        user.tasks += 1;
        await env.DB.put(`user:${userId}`, JSON.stringify(user));

        return new Response(JSON.stringify({ ok: true, coins: user.coins, tasks: user.tasks }), { headers: cors });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e.message }), { headers: cors });
      }
    }

    // 4. GET USER BALANCE
    if (request.method === "GET" && url.pathname === "/api/balance") {
      if (!env.DB) {
        return new Response(JSON.stringify({ ok: false, error: "KV DB binding missing!" }), { headers: cors });
      }
      const userId = url.searchParams.get("userId");
      const uRaw = await env.DB.get(`user:${userId}`);
      const user = uRaw ? JSON.parse(uRaw) : { coins: 0, tasks: 0 };
      return new Response(JSON.stringify({ ok: true, ...user }), { headers: cors });
    }

    return new Response("PrimeX Earn Worker Active");
  }
};
