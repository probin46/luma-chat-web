import { NextRequest, NextResponse } from "next/server";
import { getAdmin } from "@/lib/firebase-admin";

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

    const { auth, db } = getAdmin();
    const decoded = await auth.verifyIdToken(match[1], true);
    const userSnap = await db.collection("users").doc(decoded.uid).get();
    const user = userSnap.data() ?? {};
    const now = Date.now();

    const paidExpiry = user.premium_expires_at?.toDate?.();
    const paidClaimExpiry = Number(decoded.luma_premium_expires_at ?? 0) * 1000;
    const paid = user.is_premium === true &&
      user.premium_verified === true &&
      paidExpiry instanceof Date &&
      paidExpiry.getTime() > now &&
      decoded.luma_premium === true &&
      paidClaimExpiry > now;

    const adminExpiry = user.admin_premium_expires_at?.toDate?.();
    const adminClaimExpiry = Number(decoded.luma_admin_premium_expires_at ?? 0) * 1000;
    const adminGrant = user.admin_premium_grant_source === "admin_grant" &&
      adminExpiry instanceof Date &&
      adminExpiry.getTime() > now &&
      adminClaimExpiry > now;

    if (!paid && !adminGrant) {
      return json(403, { error: "Verified Luma Premium is required for this AI feature" });
    }

    const body = await request.json().catch(() => null);
    const feature = typeof body?.feature === "string" ? body.feature : "";
    if (!allowedFeatures.has(feature)) return json(400, { error: "Unsupported Premium AI feature" });

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return json(503, { error: "Luma AI is not configured" });

    const model = process.env.GEMINI_MODEL || "gemini-2.0-flash";
    let parts: Array<Record<string, unknown>>;
    if (feature === "voice_transcription") {
      const audioBase64 = typeof body?.audioBase64 === "string" ? body.audioBase64 : "";
      const mimeType = typeof body?.mimeType === "string" ? body.mimeType : "audio/mp4";
      if (!audioBase64 || audioBase64.length > 28_000_000) {
        return json(400, { error: "Audio is missing or exceeds the transcription limit" });
      }
      parts = [
        { text: "Transcribe the spoken words in this audio exactly. Return only the transcript. If no speech is present, say that no speech was detected." },
        { inline_data: { mime_type: mimeType, data: audioBase64 } },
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
