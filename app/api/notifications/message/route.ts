import { NextRequest, NextResponse } from "next/server";
import { getAdmin } from "@/lib/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

const asStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const timestampMs = (value: unknown): number => {
  if (!value || typeof value !== "object") return 0;
  const candidate = value as { toMillis?: () => number; toDate?: () => Date };
  if (typeof candidate.toMillis === "function") return candidate.toMillis();
  if (typeof candidate.toDate === "function") return candidate.toDate().getTime();
  return 0;
};

export async function POST(request: NextRequest) {
  let markMessage: (patch: Record<string, unknown>) => Promise<unknown> = async () => undefined;
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const match = authorization.match(/^Bearer\\s+(.+)$/i);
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
      tx.set(rateRef, {
        window_start: count === 0 ? now : windowStart,
        count: count + 1,
        updated_at: FieldValue.serverTimestamp(),
      }, { merge: true });
      return true;
    });
    if (!allowed) return json(429, { error: "Too many notification requests" });

    const chatRef = db.collection("chats").doc(chatId);
    const messageRef = chatRef.collection("messages").doc(messageId);
    markMessage = (patch) => messageRef.update(patch);
    const [chatSnap, messageSnap] = await Promise.all([chatRef.get(), messageRef.get()]);
    if (!chatSnap.exists || !messageSnap.exists) return json(404, { error: "Message not found" });

    const chat = chatSnap.data() ?? {};
    const message = messageSnap.data() ?? {};
    const participants = asStringList(chat.participants);
    if (!participants.includes(uid) || message.sender_id !== uid) {
      return json(403, { error: "Not allowed to notify for this message" });
    }

    const type = String(message.type || "text").toLowerCase();
    if (type === "system" || message.system === true || message.is_silent === true ||
        message.sent_to_fcm === true || message.scheduled_at) {
      return json(200, { ok: true, skipped: true });
    }

    const chatType = String(chat.type || "private").toLowerCase();
    const isGroup = chatType === "group";
    const isChannel = chatType === "channel";
    const recipients = [...new Set(participants)].filter((id) => id !== uid);
    if (!recipients.length) return json(200, { ok: true, sent: 0 });

    const claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(messageRef);
      if (!snap.exists) return false;
      const data = snap.data() ?? {};
      if (data.sent_to_fcm === true) return false;
      const claimedAt = timestampMs(data.notification_claimed_at);
      if (data.notification_status === "sending" && Date.now() - claimedAt < 30_000) return false;
      tx.update(messageRef, { notification_status: "sending", notification_claimed_at: Timestamp.now() });
      return true;
    });
    if (!claimed) return json(200, { ok: true, skipped: true });

    try {
      const senderSnap = await db.collection("users").doc(uid).get();
      const sender = senderSnap.data() ?? {};
      const senderName = String(message.sender_name || sender.username || sender.display_name || "Someone").slice(0, 80);
      const senderAvatar = String(message.sender_avatar || sender.avatar_url || "");
      const chatName = String(chat.name || "Luma Chat").slice(0, 100);
      const rawText = String(message.text || message.content || "");
      const preview = type === "image" ? "📷 Photo"
        : type === "video" ? "🎥 Video"
        : ["audio", "voice"].includes(type) ? "🎙️ Voice message"
        : ["file", "document"].includes(type) ? "📎 File"
        : ["location", "live_location"].includes(type) ? "📍 Location"
        : type === "sticker" ? "Sticker"
        : rawText.slice(0, 120) || "Sent a message";
      const title = isGroup || isChannel ? chatName : senderName;
      const notificationBody = isGroup ? senderName + ": " + preview : preview;

      const recipientData = await Promise.all(recipients.map(async (recipientId) => {
        const [userSnap, devicesSnap, settingsSnap, latestMessageSnap] = await Promise.all([
          db.collection("users").doc(recipientId).get(),
          db.collection("users").doc(recipientId).collection("devices").get(),
          db.collection("user_settings").doc(recipientId).get(),
          // Re-read immediately before deciding whether this recipient still needs a push.
          messageRef.get(),
        ]);
        if (!userSnap.exists || !latestMessageSnap.exists) {
          return { tokens: [] as string[], sound: null as string | null, preview: true };
        }
        const user = userSnap.data() ?? {};
        const settings = settingsSnap.data() ?? {};
        const latestMessage = latestMessageSnap.data() ?? {};
        const participantData = chat.participants_data?.[recipientId] ?? {};
        const mutedChats = asStringList(settings.muted_chats);
        const mutedFor = asStringList(user.muted_for);
        const chatMutedFor = asStringList(chat.muted_for);
        const muted = mutedChats.includes(chatId) || mutedFor.includes(chatId) ||
          chatMutedFor.includes(recipientId) || participantData.is_muted === true;
        const enabled = settings.message_notifications !== false &&
          settings.notifications_enabled !== false &&
          !(isGroup && settings.group_notifications === false) &&
          !(isChannel && settings.channel_notifications === false);
        if (muted || !enabled) return { tokens: [] as string[], sound: null as string | null, preview: true };

        const readBy = asStringList(latestMessage.read_by);
        const alreadyRead = readBy.includes(recipientId) || latestMessage.is_read === true;
        const messageAt = timestampMs(latestMessage.created_at);
        const lastReadAt = timestampMs(participantData.last_read_at);
        if (alreadyRead || (messageAt > 0 && lastReadAt >= messageAt)) {
          return { tokens: [] as string[], sound: null as string | null, preview: true };
        }

        const tonesEnabled = settings.message_tones !== false &&
          participantData.message_tones !== false;
        const requestedSound = participantData.notification_sound ??
          settings.message_sound ?? settings.notification_sound ?? "default";
        const sound = !tonesEnabled || requestedSound === "none" || requestedSound === false
          ? null
          : (typeof requestedSound === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(requestedSound)
              ? requestedSound
              : "default");

        const tokens: string[] = [];
        devicesSnap.forEach((device) => {
          const token = device.data().token;
          if (typeof token === "string" && token.length > 20) tokens.push(token);
        });
        const legacyToken = user.fcm_token;
        if (typeof legacyToken === "string" && legacyToken.length > 20) tokens.push(legacyToken);
        return { tokens: [...new Set(tokens)], sound, preview: settings.show_preview !== false };
      }));

      const soundGroups = new Map<string, string[]>();
      for (const recipient of recipientData) {
        const key = `${recipient.sound ?? "__silent__"}|${recipient.preview ? "preview" : "hidden"}`;
        const list = soundGroups.get(key) ?? [];
        list.push(...recipient.tokens);
        soundGroups.set(key, list);
      }

      const uniqueGroups = [...soundGroups.entries()].map(([key, tokens]) => {
        const [soundKey, previewKey] = key.split("|");
        return {
          sound: soundKey === "__silent__" ? null : soundKey,
          preview: previewKey !== "hidden",
          tokens: [...new Set(tokens)],
        };
      }).filter((group) => group.tokens.length > 0);

      if (!uniqueGroups.length) {
        await markMessage({
          sent_to_fcm: true,
          notification_status: "skipped_no_eligible_recipients",
          notification_sent_at: FieldValue.serverTimestamp(),
          notification_sent_count: 0,
        });
        return json(200, { ok: true, sent: 0, reason: "no_eligible_recipients" });
      }

      let sent = 0;
      const invalidCodes = new Set([
        "messaging/invalid-registration-token",
        "messaging/registration-token-not-registered",
      ]);
      for (const group of uniqueGroups) {
        for (let i = 0; i < group.tokens.length; i += 500) {
          const tokens = group.tokens.slice(i, i + 500);
          const deliveryBody = group.preview ? notificationBody : "New message";
          const androidNotification: Record<string, unknown> = {
            channelId: group.sound ? "luma_messages" : "luma_silent",
          };
          const aps: Record<string, unknown> = {
            alert: { title, body: deliveryBody },
          };
          if (group.sound) {
            androidNotification.sound = group.sound;
            aps.sound = group.sound === "default" ? "default" : group.sound;
          }
          const result = await messaging.sendEachForMulticast({
            tokens,
            // Data-only delivery is intentional: the app checks the live read receipt
            // before creating its local notification. A notification payload would be
            // auto-displayed by Android/iOS in the background and could duplicate or
            // show after the conversation has already been read.
            data: {
              kind: "message",
              chatId,
              messageId,
              senderId: uid,
              senderName,
              senderAvatar,
              chatTitle: chatName,
              isGroup: String(isGroup),
              isChannel: String(isChannel),
              body: deliveryBody,
              silent: String(!group.sound),
              sound: group.sound ?? "",
              ts: String(Date.now()),
            },
            android: {
              priority: "high",
            },
            apns: {
              headers: { "apns-push-type": "background", "apns-priority": "5" },
              payload: { aps: { "content-available": 1 } },
            },
          });
          sent += result.successCount;
          const removals: Promise<unknown>[] = [];
          result.responses.forEach((response, index) => {
            if (!response.success && response.error && invalidCodes.has(response.error.code)) {
              const token = tokens[index];
              removals.push(
                db.collectionGroup("devices").where("token", "==", token).get()
                  .then((snapshot) => Promise.all(snapshot.docs.map((doc) => doc.ref.delete())))
                  .catch(() => undefined),
              );
            }
          });
          await Promise.all(removals);
        }
      }

      await markMessage({
        sent_to_fcm: true,
        notification_status: "sent",
        notification_sent_at: FieldValue.serverTimestamp(),
        notification_sent_count: sent,
      });
      return json(200, { ok: true, sent });
    } catch (error) {
      await markMessage({
        notification_status: "failed",
        notification_error: "fcm_send_failed",
      }).catch(() => undefined);
      console.error("FCM send failed", error);
      return json(502, { error: "Notification delivery failed" });
    }
  } catch (error) {
    console.error("Notification API error", error);
    return json(500, { error: "Notification service unavailable" });
  }
}
