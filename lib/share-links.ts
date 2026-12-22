import { getAdmin } from "@/lib/firebase-admin";

export type ShareChatType = "group" | "channel";

export async function getInvitationPreview(code: string, expectedType: ShareChatType) {
  try {
    const { db } = getAdmin();
    const matches = await db.collection("invitations")
      .where("code", "==", code)
      .limit(1)
      .get();
    if (matches.empty) return null;

    const invitationDoc = matches.docs[0];
    const invitation = invitationDoc.data();
    if (invitation.is_active !== true) return null;
    if (String(invitation.chat_type || "").toLowerCase() !== expectedType) return null;

    const expiry = invitation.expires_at?.toDate?.();
    if (expiry instanceof Date && expiry.getTime() <= Date.now()) return null;
    const maxUses = typeof invitation.max_uses === "number" ? invitation.max_uses : null;
    const usedCount = Number(invitation.used_count || 0);
    if (maxUses !== null && usedCount >= maxUses) return null;

    const chatId = String(invitation.chat_id || "");
    if (!chatId) return null;
    const chatDoc = await db.collection("chats").doc(chatId).get();
    if (!chatDoc.exists) return null;
    const chat = chatDoc.data() || {};
    const participants = Array.isArray(chat.participants) ? chat.participants : [];

    return {
      code,
      chatId,
      type: expectedType,
      name: String(chat.name || invitation.chat_name || (expectedType === "group" ? "Group" : "Channel")),
      description: String(chat.description || ""),
      avatarUrl: typeof chat.avatar_url === "string" ? chat.avatar_url : "",
      memberCount: participants.length,
    };
  } catch (error) {
    console.error("Could not load Luma invitation preview", error);
    return null;
  }
}

export async function getPublicProfile(userId: string) {
  try {
    const { db } = getAdmin();
    const userDoc = await db.collection("users").doc(userId).get();
    if (!userDoc.exists) return null;
    const user = userDoc.data() || {};
    const settingsDoc = await db.collection("user_settings").doc(userId).get();
    const settings = settingsDoc.data() || {};
    const photoVisible = settings.profile_photo_visible !== false;
    return {
      id: userId,
      username: String(user.username || ""),
      displayName: String(user.display_name || user.name || user.username || "Luma user"),
      bio: String(user.bio || ""),
      avatarUrl: photoVisible && typeof user.avatar_url === "string" ? user.avatar_url : "",
    };
  } catch (error) {
    console.error("Could not load Luma public profile", error);
    return null;
  }
}

export async function getPublicProfileByUsername(username: string) {
  try {
    const { db } = getAdmin();
    const matches = await db.collection("users")
      .where("username", "==", username.replace(/^@/, "").toLowerCase())
      .limit(1)
      .get();
    if (matches.empty) return null;
    return getPublicProfile(matches.docs[0].id);
  } catch (error) {
    console.error("Could not find Luma username", error);
    return null;
  }
}
