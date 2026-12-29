import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Cache-Control": "no-store",
};

const json = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: corsHeaders });

const allowedFeatures = new Set([
  "ai_assistant",
  "message_translation",
  "ai_chat_summaries",
  "smart_replies",
  "ai_wallpaper_creator",
  "advanced_search",
  "voice_transcription",
]);

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}

export async function POST(request: NextRequest) {
  try {
    const bearer = request.headers.get("authorization") ?? "";
    const match = bearer.match(/^Bearer\s+(.+)$/i);
    if (!match) return json(401, { error: "Authentication required" });

    const token = match[1];
    const tokenParts = token.split(".");
    if (tokenParts.length !== 3) return json(401, { error: "Invalid authentication token" });
    let claims: Record<string, unknown>;
    try {
      claims = JSON.parse(Buffer.from(tokenParts[1], "base64url").toString("utf8"));
    } catch {
      return json(401, { error: "Invalid authentication token" });
    }

    const projectId = "luma-chat-2b103";
    const uid = typeof claims.user_id === "string" ? claims.user_id
      : typeof claims.sub === "string" ? claims.sub : "";
    const now = Date.now();
    if (!uid ||
        claims.aud !== projectId ||
        claims.iss !== "https://securetoken.google.com/" + projectId ||
        typeof claims.exp !== "number" ||
        claims.exp * 1000 <= now) {
      return json(401, { error: "Your Luma session is invalid or expired" });
    }

    // Firestore validates the Firebase ID-token signature and the user's
    // access to their own document. This avoids requiring a service-account
    // private key for this endpoint.
    const userResponse = await fetch(
      "https://firestore.googleapis.com/v1/projects/" + projectId +
        "/databases/(default)/documents/users/" + encodeURIComponent(uid),
      {
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
      },
    );
    if (!userResponse.ok) {
      return json(userResponse.status === 404 ? 403 : 401, {
        error: "Unable to verify your Luma Premium account",
      });
    }
    const userDocument = await userResponse.json();
    const fields = userDocument?.fields ?? {};
    const boolField = (name: string) => fields[name]?.booleanValue === true;
    const stringField = (name: string) => fields[name]?.stringValue;
    const timestampField = (name: string) => {
      const value = fields[name]?.timestampValue;
      return typeof value === "string" ? Date.parse(value) : 0;
    };

    const paid = boolField("is_premium") &&
      boolField("premium_verified") &&
      timestampField("premium_expires_at") > now &&
      claims.luma_premium === true &&
      typeof claims.luma_premium_expires_at === "number" &&
      claims.luma_premium_expires_at * 1000 > now;

    const adminGrant = stringField("admin_premium_grant_source") === "admin_grant" &&
      timestampField("admin_premium_expires_at") > now &&
      typeof claims.luma_admin_premium_expires_at === "number" &&
      claims.luma_admin_premium_expires_at * 1000 > now;

    const body = await request.json().catch(() => null);
    const feature = typeof body?.feature === "string" ? body.feature : "";
    if (!allowedFeatures.has(feature)) return json(400, { error: "Unsupported AI feature" });

    // These everyday AI tools are free for every signed-in Luma user.
    // All other features in this endpoint continue to require verified Premium.
    const freeFeatures = new Set(["ai_assistant", "message_translation", "voice_transcription"]);
    if (!freeFeatures.has(feature) && !paid && !adminGrant) {
      return json(403, { error: "Verified Luma Premium is required for this AI feature" });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return json(503, { error: "Luma AI is not configured" });

    const model = process.env.GEMINI_MODEL || "gemini-2.0-flash";
    if (feature === "ai_wallpaper_creator") {
      const description = typeof body?.prompt === "string" ? body.prompt.trim() : "";
      if (!description || description.length > 1200) return json(400, { error: "Describe the wallpaper in 1,200 characters or less." });
      const imageModel = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";
      const imageResponse = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(imageModel) +
          ":generateContent?key=" + encodeURIComponent(apiKey),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text:
              "Create a polished, seamless, portrait smartphone chat wallpaper. No text, letters, logos, people, UI, borders or watermarks. Keep the centre calm and low-contrast so chat bubbles remain readable. Visual direction: " + description
            }] }],
            generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
          }),
          cache: "no-store",
        },
      );
      const imagePayload = await imageResponse.json().catch(() => ({}));
      if (!imageResponse.ok) {
        const message = typeof imagePayload?.error?.message === "string" ? imagePayload.error.message : "Wallpaper image generation failed";
        return json(imageResponse.status === 429 ? 429 : 502, { error: message });
      }
      const responseParts = imagePayload?.candidates?.[0]?.content?.parts;
      const imagePart = Array.isArray(responseParts) ? responseParts.find((part: any) =>
        typeof part?.inlineData?.data === "string" || typeof part?.inline_data?.data === "string") : undefined;
      const imageBase64 = imagePart?.inlineData?.data ?? imagePart?.inline_data?.data;
      const mimeType = imagePart?.inlineData?.mimeType ?? imagePart?.inline_data?.mime_type ?? "image/png";
      if (typeof imageBase64 !== "string" || imageBase64.length > 12_000_000) return json(502, { error: "Luma AI did not return a usable wallpaper image." });
      return json(200, { imageBase64, mimeType });
    }

    let parts: Array<Record<string, unknown>>;
    if (feature === "voice_transcription") {
      const audioUrl = typeof body?.audioUrl === "string" ? body.audioUrl : "";
      const audioBase64 = typeof body?.audioBase64 === "string" ? body.audioBase64 : "";
      let data = audioBase64;
      let mimeType = typeof body?.mimeType === "string" ? body.mimeType : "audio/mp4";
      if (audioUrl) {
        let parsed: URL;
        try { parsed = new URL(audioUrl); } catch { return json(400, { error: "Invalid audio URL." }); }
        const allowedHosts = new Set(["firebasestorage.googleapis.com", "storage.googleapis.com", "res.cloudinary.com"]);
        if (parsed.protocol !== "https:" || !allowedHosts.has(parsed.hostname)) return json(400, { error: "Audio must be stored in Luma's secure media storage." });
        const audioResponse = await fetch(parsed, { cache: "no-store", signal: AbortSignal.timeout(25000) });
        if (!audioResponse.ok) return json(400, { error: "Could not retrieve this voice message." });
        const declaredLength = Number(audioResponse.headers.get("content-length") || 0);
        if (declaredLength > 20_000_000) return json(413, { error: "Voice messages must be 20MB or smaller to transcribe." });
        const audioBytes = new Uint8Array(await audioResponse.arrayBuffer());
        if (audioBytes.length > 20_000_000) return json(413, { error: "Voice messages must be 20MB or smaller to transcribe." });
        data = Buffer.from(audioBytes).toString("base64");
        const responseMime = audioResponse.headers.get("content-type")?.split(";")[0] || "";
        const extension = parsed.pathname.toLowerCase().split(".").pop() || "";
        mimeType = responseMime.startsWith("audio/") ? responseMime
          : extension === "mp3" ? "audio/mpeg"
          : extension === "wav" ? "audio/wav"
          : extension === "ogg" ? "audio/ogg"
          : "audio/mp4";
      }
      if (!data || data.length > 27_000_000) return json(400, { error: "Audio is missing or exceeds the 20MB transcription limit." });
      parts = [
        { text: "Transcribe the spoken words in this audio exactly. Return only the transcript. If no speech is present, say that no speech was detected." },
        { inline_data: { mime_type: mimeType, data } },
      ];
    } else {
      const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt || prompt.length > 30000) return json(400, { error: "Prompt is empty or too long" });
      const systemInstruction = typeof body?.systemInstruction === "string"
        ? body.systemInstruction.slice(0, 4000)
        : "You are Luma AI, a helpful assistant inside Luma Chat. Be accurate, clear and concise.";
      parts = [{ text: prompt }];
      const response = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" +
          encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents: [{ role: "user", parts }],
            generationConfig: {
              temperature: typeof body?.temperature === "number"
                ? Math.max(0, Math.min(1, body.temperature))
                : 0.7,
              maxOutputTokens: 4096,
            },
          }),
          cache: "no-store",
        },
      );
      return await readGeminiResponse(response);
    }

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: { temperature: 0.1, maxOutputTokens: 4096 },
        }),
        cache: "no-store",
      },
    );
    return await readGeminiResponse(response);
  } catch (error) {
    console.error("Premium AI request failed", error);
    return json(500, { error: "Luma AI is temporarily unavailable" });
  }
}

async function readGeminiResponse(response: Response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof payload?.error?.message === "string"
      ? payload.error.message
      : "AI request failed";
    return json(response.status === 429 ? 429 : 502, { error: message });
  }
  const candidates = Array.isArray(payload?.candidates) ? payload.candidates : [];
  const parts = candidates[0]?.content?.parts;
  const text = Array.isArray(parts)
    ? parts.map((part: { text?: unknown }) => typeof part.text === "string" ? part.text : "").join("\n").trim()
    : "";
  if (!text) return json(502, { error: "Luma AI did not return a response" });
  return json(200, { text });
}
