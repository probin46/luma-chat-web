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

    const chat = chatSnap.data() ?? {};
    const message = messageSnap.data() ?? {};
    const participants = Array.isArray(chat.participants)
      ? chat.participants.filter((v: unknown): v is string => typeof v === "string")
      : [];
    if (!participants.includes(uid) || message.sender_id !== uid) {
      return json(403, { error: "Not allowed to notify for this message" });
    }

    const type = String(message.type || "text").toLowerCase();
    if (type === "system" || message.system === true || message.is_silent === true ||
        message.sent_to_fcm === true || message.scheduled_at) {
      return json(200, { ok: true, skipped: true });
    }

    const recipients = [...new Set(participants)].filter((id) => id !== uid);
    if (!recipients.length) return json(200, { ok: true, sent: 0 });

    const claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(messageRef);
      if (!snap.exists) return false;
      const data = snap.data() ?? {};
      if (data.sent_to_fcm === true) return false;
      const claimedAt = data.notification_claimed_at?.toMillis?.() ?? 0;
      if (data.notification_status === "sending" && Date.now() - claimedAt < 120_000) return false;
      tx.update(messageRef, { notification_status: "sending", notification_claimed_at: Timestamp.now() });
      return true;
    });
    if (!claimed) return json(200, { ok: true, skipped: true });

    try {
      const senderSnap = await db.collection("users").doc(uid).get();
      const sender = senderSnap.data() ?? {};
      const senderName = String(message.sender_name || sender.username || sender.display_name || "Someone").slice(0, 80);
      const senderAvatar = String(message.sender_avatar || sender.avatar_url || "");
      const chatType = String(chat.type || "private").toLowerCase();
      const chatName = String(chat.name || "Luma Chat").slice(0, 100);
      const rawText = String(message.text || message.content || "");
      const preview = type === "image" ? "📷 Photo"
        : type === "video" ? "🎥 Video"
        : ["audio", "voice"].includes(type) ? "🎙️ Voice message"
        : ["file", "document"].includes(type) ? "📎 File"
        : ["location", "live_location"].includes(type) ? "📍 Location"
        : type === "sticker" ? "Sticker"
        : rawText.slice(0, 120) || "Sent a message";
      const isGroup = chatType === "group";
      const isChannel = chatType === "channel";
      const title = isGroup || isChannel ? chatName : senderName;
      const notificationBody = isGroup ? senderName + ": " + preview : preview;

      const tokens: Array<{ token: string; recipientId: string; deviceId?: string }> = [];
      for (const recipientId of recipients) {
        const [userSnap, devicesSnap, settingsSnap] = await Promise.all([
          db.collection("users").doc(recipientId).get(),
          db.collection("users").doc(recipientId).collection("devices").get(),
          db.collection("user_settings").doc(recipientId).get(),
        ]);
        if (!userSnap.exists) continue;
        const user = userSnap.data() ?? {};
        const settings = settingsSnap.data() ?? {};
        const muted = (Array.isArray(user.muted_for) && user.muted_for.includes(chatId)) ||
          chat.participants_data?.[recipientId]?.is_muted === true;
        if (muted || settings.message_notifications === false ||
            (isGroup && settings.group_notifications === false) ||
            (isChannel && settings.channel_notifications === false)) continue;

        devicesSnap.forEach((device) => {
          const token = device.data().token;
          if (typeof token === "string" && token.length > 20) tokens.push({ token, recipientId, deviceId: device.id });
        });
        const legacyToken = user.fcm_token;
        if (typeof legacyToken === "string" && legacyToken.length > 20) tokens.push({ token: legacyToken, recipientId });
      }

      const unique = [...new Map(tokens.map((entry) => [entry.token, entry])).values()];
      if (!unique.length) {
        await messageRef.update({ notification_status: "no_devices" });
        return json(200, { ok: true, sent: 0, reason: "no_registered_devices" });
      }

      let sent = 0;
      for (let i = 0; i < unique.length; i += 500) {
        const owners = unique.slice(i, i + 500);
        const result = await messaging.sendEachForMulticast({
          tokens: owners.map((entry) => entry.token),
          notification: { title, body: notificationBody },
          data: {
            kind: "message", chatId, messageId, senderId: uid, senderName, senderAvatar,
            chatTitle: chatName, isGroup: String(isGroup), isChannel: String(isChannel),
            body: notificationBody, ts: String(Date.now()),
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
            if (owner.deviceId) removals.push(
              db.collection("users").doc(owner.recipientId).collection("devices").doc(owner.deviceId).delete().catch(() => undefined)
            );
            else removals.push(db.collection("users").doc(owner.recipientId).set({ fcm_token: FieldValue.delete() }, { merge: true }).catch(() => undefined));
          }
        });
        await Promise.all(removals);
      }

      await messageRef.update({
        sent_to_fcm: true, notification_status: "sent",
        notification_sent_at: FieldValue.serverTimestamp(), notification_sent_count: sent,
      });
      return json(200, { ok: true, sent });
    } catch (error) {
      await messageRef.update({ notification_status: "failed", notification_error: "fcm_send_failed" }).catch(() => undefined);
      console.error("FCM send failed", error);
      return json(502, { error: "Notification delivery failed" });
    }
  } catch (error) {
    console.error("Notification API error", error);
    return json(500, { error: "Notification service unavailable" });
  }
}
