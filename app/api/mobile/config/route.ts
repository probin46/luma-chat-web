import { NextRequest, NextResponse } from "next/server";
import { getAdmin } from "@/lib/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });

function serialise(value: unknown): unknown {
  if (value && typeof value === "object") {
    const item = value as { toDate?: () => Date };
    if (typeof item.toDate === "function") return item.toDate().toISOString();
    if (Array.isArray(value)) return value.map(serialise);
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([key, child]) => [key, serialise(child)]));
  }
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return json(401, { error: "Authentication required" });

    const { auth, db } = getAdmin();
    const decoded = await auth.verifyIdToken(match[1], true);
    const uid = decoded.uid;
    const [flagsSnap, userSnap, broadcastsSnap, statusesSnap] = await Promise.all([
      db.collection("app_remote_config").get(),
      db.collection("users").doc(uid).get(),
      db.collection("admin_broadcasts").where("status", "==", "published").get(),
      db.collection("official_statuses").where("status", "==", "published").get(),
    ]);

    const now = Date.now();
    const flags = Object.fromEntries(flagsSnap.docs.map((doc) =>
      [doc.id, doc.data().enabled === true]));
    const user = userSnap.exists ? serialise(userSnap.data() ?? {}) : {};
    const active = (doc: FirebaseFirestore.QueryDocumentSnapshot) => {
      const data = doc.data();
      const expiry = data.expires_at;
      return !expiry || typeof expiry.toMillis !== "function" || expiry.toMillis() > now;
    };
    const broadcasts: Array<Record<string, unknown>> = broadcastsSnap.docs
      .filter(active)
      .map((doc): Record<string, unknown> => ({
        id: doc.id,
        ...(serialise(doc.data() ?? {}) as Record<string, unknown>),
      }))
      .filter((item) => item.audience == null || item.audience === "all")
      .sort((a, b) => String(b["published_at"] ?? b["created_at"] ?? "")
        .localeCompare(String(a["published_at"] ?? a["created_at"] ?? "")));
    const officialStatuses: Array<Record<string, unknown>> = statusesSnap.docs
      .filter(active)
      .map((doc): Record<string, unknown> => ({
        id: doc.id,
        ...(serialise(doc.data() ?? {}) as Record<string, unknown>),
      }))
      .sort((a, b) => String(b["published_at"] ?? b["created_at"] ?? "")
        .localeCompare(String(a["published_at"] ?? a["created_at"] ?? "")));

    return json(200, {
      ok: true,
      uid,
      server_time: new Date(now).toISOString(),
      flags,
      user,
      latest_broadcast: broadcasts[0] ?? null,
      official_statuses: officialStatuses,
    });
  } catch (error) {
    console.error("Mobile config API failed", error);
    return json(500, { error: "Unable to load app controls" });
  }
}
