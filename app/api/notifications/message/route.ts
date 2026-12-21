import { NextRequest, NextResponse } from "next/server";
import { getAdmin } from "@/lib/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return json(401, { error: "Authentication required" });

    const { auth, db, messaging, FieldValue, Timestamp } = getAdmin();
    const decoded = await auth.verifyIdToken(match[1], true);
    const uid = decoded.uid;

    const body = await request.json().catch(() => null);
    const chatId = typeof body?.chatId === "string" ? body.chatId.trim() : "";
    const messageId = typeof body?.messageId === "string" ? body.messageId.trim() : "";
    if (!chatId || !messageId || chatId.length > 180 || messageId.length > 180) {
      return json(400, { error: "Invalid message reference" });
    }

    // Per-user request ceiling to prevent notification endpoint abuse.
    const rateRef = db.collection("api_rate_limits").doc("notify_" + uid);
    const allowed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(rateRef);
      const now = Date.now();
      const data = snap.data() ?? {};
      const windowStart = Number(data.window_start ?? 0);
      const count = windowStart > now - 60_000 ? Number(data.count ?? 0) : 0;
      if (count >= 60) return false;
      tx.set(rateRef, { window_start: count === 0 ? now : windowStart, count: count + 1, updated_at: FieldValue.serverTimestamp() }, { merge: true });
      return true;
    });
    if (!allowed) return json(429, { error: "Too many notification requests" });

    const chatRef = db.collection("chats").doc(chatId);
    const messageRef = chatRef.collection("messages").doc(messageId);
    const [chatSnap, messageSnap] = await Promise.all([chatRef.get(), messageRef.get()]);
    if (!chatSnap.exists || !messageSnap.exists) return json(404, { error: "Message not found" });

    const message = messageSnap.data() ?? {};
    if (message.sender_id !== uid) return json(403, { error: "Not allowed to notify for this message" });
    if (message.system === true || message.is_silent === true || message.sent_to_fcm === true) return json(200, { ok: true, skipped: true });

    const chat = chatSnap.data() ?? {};
    const participants: string[] = Array.isArray(chat.participants) ? chat.participants.filter((v: unknown): v is string => typeof v === "string") : [];
    const recipients = [...new Set(participants)].filter((id) => id !== uid);
    if (recipients.length === 0) return json(200, { ok: true, sent: 0 });

    // Claim once; retry only after a stale processing lease.
    const claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(messageRef);
      if (!snap.exists) return false;
      const data = snap.data() ?? {};
      if (data.sent_to_fcm === true) return false;
      const claimedAt = data.notification_claimed_at?.toMillis?.() ?? 0;
      if (data.notification_status === "sending" && Date.now() - claimedAt < 120_000) return false;
      tx.update(messageRef, {
        notification_status: "sending",
        notification_claimed_at: Timestamp.now(),
      });
      return true;
    });
    if (!claimed) return json(200, { ok: true, skipped: true });

    const senderSnap = await db.collection("users").doc(uid).get();
    const sender = senderSnap.data() ?? {};
    const senderName = String(sender.username || sender.display_name || "Someone").slice(0, 80);
    const senderAvatar = String(sender.avatar_url || "");
    const chatType = String(chat.type || "direct");
    const chatName = String(chat.name || "Luma Chat").slice(0, 100);
    const messageType = String(message.type || "text");
    const rawText = String(message.text || message.content || "");
    const text = messageType === "image" ? "📷 Photo"
      : messageType === "video" ? "🎥 Video"
      : ["audio", "voice"].includes(messageType) ? "🎙️ Voice message"
      : ["file", "document"].includes(messageType) ? "📎 File"
      : messageType === "location" || messageType === "live_location" ? "📍 Location"
      : rawText.slice(0, 120) || "Sent a message";

    let sent = 0;
    const tokenOwners: Array<{ token: string; recipientId: string }> = [];
    for (const recipientId of recipients) {
      const [userSnap, devicesSnap] = await Promise.all([
        db.collection("users").doc(recipientId).get(),
        db.collection("users").doc(recipientId).collection("devices").get(),
      ]);
      if (!userSnap.exists) continue;
      const user = userSnap.data() ?? {};
      const muted = Array.isArray(user.muted_for) && user.muted_for.includes(chatId);
      const settingsSnap = await db.collection("user_settings").doc(recipientId).get();
      const settings = settingsSnap.data() ?? {};
      if (muted || settings.message_notifications === false) continue;
      if (chatType === "group" && settings.group_notifications === false) continue;
      if (chatType === "channel" && settings.channel_notifications === false) continue;
      devicesSnap.forEach((device) => {
        const token = device.data().token;
        if (typeof token === "string" && token.length > 20) tokenOwners.push({ token, recipientId });
      });
    }

    try {
      for (let i = 0; i < tokenOwners.length; i += 500) {
        const owners = tokenOwners.slice(i, i + 500);
        const batch = owners.map((entry) => entry.token);
        if (!batch.length) continue;
        const title = chatType === "direct" ? senderName : chatName;
        const notificationBody = chatType === "group" ? senderName + ": " + text : text;
        const result = await messaging.sendEachForMulticast({
          tokens: batch,
          notification: { title, body: notificationBody },
          data: {
            kind: "message",
            chatId,
            messageId,
            senderId: uid,
            senderName,
            senderAvatar,
            chatTitle: chatName,
            isGroup: chatType === "group" ? "true" : "false",
            isChannel: chatType === "channel" ? "true" : "false",
            body: notificationBody,
          },
          android: { priority: "high", notification: { channelId: "luma_messages", sound: "default" } },
          apns: { payload: { aps: { alert: { title, body: notificationBody }, sound: "default" } } },
        });
        sent += result.successCount;
        const invalidCodes = new Set(["messaging/invalid-registration-token", "messaging/registration-token-not-registered"]);
        const removals: Promise<unknown>[] = [];
        result.responses.forEach((response, index) => {
          if (!response.success && response.error && invalidCodes.has(response.error.code)) {
            const owner = owners[index];
            removals.push(
              db.collection("users").doc(owner.recipientId)
                .collection("devices").doc(owner.token).delete().catch(() => undefined)
            );
          }
        });
        await Promise.all(removals);
      }
      await messageRef.update({ sent_to_fcm: true, notification_status: "sent", notification_sent_at: FieldValue.serverTimestamp() });
      return json(200, { ok: true, sent });
    } catch (error) {
      await messageRef.update({ notification_status: "failed", notification_error: "fcm_send_failed" }).catch(() => undefined);
      console.error("FCM send failed", error);
      return json(502, { error: "Notification delivery failed" });
    }
  } catch (error) {
    console.error("Notification API error", error);
    return json(401, { error: "Request could not be authenticated" });
  }
}
