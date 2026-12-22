import { createSign, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAdmin } from "@/lib/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function base64url(value: string | Buffer) {
  return Buffer.from(value).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function googleAccessToken(serviceAccount: {
  client_email: string;
  private_key: string;
  token_uri?: string;
}) {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = serviceAccount.token_uri || "https://oauth2.googleapis.com/token";
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/androidpublisher",
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = header + "." + claims;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const assertion = unsigned + "." + base64url(signer.sign(serviceAccount.private_key));
  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Google Play authentication failed");
  const data = await response.json();
  if (typeof data.access_token !== "string") throw new Error("Google Play access token missing");
  return data.access_token as string;
}

export async function GET() {
  const configured = Boolean(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
  return json(200, { ready: configured });
}

export async function POST(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return json(401, { error: "Authentication required" });

    const { auth, db, Timestamp } = getAdmin();
    const decoded = await auth.verifyIdToken(match[1], true);
    const uid = decoded.uid;
    const body = await request.json().catch(() => null);
    const productId = typeof body?.productId === "string" ? body.productId : "";
    const purchaseToken = typeof body?.purchaseToken === "string" ? body.purchaseToken : "";
    if (!productId || !purchaseToken || purchaseToken.length > 8192) {
      return json(400, { error: "Invalid purchase details" });
    }

    const monthlyId = process.env.GOOGLE_PLAY_MONTHLY_PRODUCT_ID || "luma_premium_monthly";
    const yearlyId = process.env.GOOGLE_PLAY_YEARLY_PRODUCT_ID || "luma_premium_yearly";
    if (![monthlyId, yearlyId].includes(productId)) {
      return json(400, { error: "Unknown Premium product" });
    }

    const serviceAccountRaw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
    if (!serviceAccountRaw) {
      return json(503, { error: "Google Play purchase verification is not configured" });
    }
    const serviceAccount = JSON.parse(serviceAccountRaw);
    const accessToken = await googleAccessToken(serviceAccount);
    const packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME || "com.lumachat.app";
    const verifyUrl = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/" +
      encodeURIComponent(packageName) + "/purchases/subscriptionsv2/tokens/" + encodeURIComponent(purchaseToken);
    const playResponse = await fetch(verifyUrl, {
      headers: { Authorization: "Bearer " + accessToken },
      cache: "no-store",
    });
    if (!playResponse.ok) {
      console.warn("Google Play rejected a subscription token", playResponse.status);
      return json(402, { error: "Google Play could not verify this purchase" });
    }

    const subscription = await playResponse.json();
    const lineItems = Array.isArray(subscription.lineItems) ? subscription.lineItems : [];
    const item = lineItems.find((line: { productId?: string }) => line.productId === productId);
    const expiryDate = item?.expiryTime ? new Date(item.expiryTime) : null;
    const state = String(subscription.subscriptionState || "");
    const activeStates = new Set([
      "SUBSCRIPTION_STATE_ACTIVE",
      "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
      "SUBSCRIPTION_STATE_CANCELED",
    ]);
    if (!item || !expiryDate || !Number.isFinite(expiryDate.getTime()) ||
        expiryDate.getTime() <= Date.now() || !activeStates.has(state)) {
      return json(402, { error: "This Premium subscription is not active" });
    }

    const tokenHash = createHash("sha256").update(purchaseToken).digest("hex");
    const purchaseRef = db.collection("verified_premium_purchases").doc(tokenHash);
    const userRef = db.collection("users").doc(uid);
    const expiry = Timestamp.fromDate(expiryDate);
    const linked = await db.runTransaction(async (tx) => {
      const existing = await tx.get(purchaseRef);
      const existingUid = existing.data()?.uid;
      if (existingUid && existingUid !== uid) return false;
      tx.set(purchaseRef, {
        uid,
        product_id: productId,
        expiry_at: expiry,
        verified_at: Timestamp.now(),
      }, { merge: true });
      tx.set(userRef, {
        is_premium: true,
        premium_verified: true,
        premium_product_id: productId,
        premium_expires_at: expiry,
        premium_verified_at: Timestamp.now(),
      }, { merge: true });
      return true;
    });
    if (!linked) return json(409, { error: "This purchase is already linked to another Luma account" });
    const authUser = await auth.getUser(uid);
    await auth.setCustomUserClaims(uid, {
      ...(authUser.customClaims ?? {}),
      luma_premium: true,
      luma_premium_expires_at: Math.floor(expiryDate.getTime() / 1000),
    });
    return json(200, { verified: true, productId, expiresAt: expiryDate.toISOString() });
  } catch (error) {
    console.error("Premium purchase verification failed", error);
    return json(500, { error: "Purchase verification is temporarily unavailable" });
  }
}
