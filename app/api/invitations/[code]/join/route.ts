import { NextRequest, NextResponse } from "next/server";
import { getAdmin } from "@/lib/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const match = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
    if (!match) return reply(401, { error: "Sign in to join this chat" });

    const { code } = await context.params;
    if (!code || code.length > 100 || !/^[a-z0-9-]+$/i.test(code)) {
      return reply(400, { error: "Invalid invitation link" });
    }

    const { auth, db, FieldValue, Timestamp } = getAdmin();
    const decoded = await auth.verifyIdToken(match[1], true);
    const uid = decoded.uid;

    const rateRef = db.collection("api_rate_limits").doc("invite_join_" + uid);
    const allowed = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(rateRef);
      const now = Date.now();
      const data = snapshot.data() ?? {};
      const windowStart = Number(data.window_start ?? 0);
      const count = windowStart > now - 60_000 ? Number(data.count ?? 0) : 0;
      if (count >= 20) return false;
      transaction.set(rateRef, {
        window_start: count === 0 ? now : windowStart,
        count: count + 1,
        updated_at: FieldValue.serverTimestamp(),
      }, { merge: true });
      return true;
    });
    if (!allowed) return reply(429, { error: "Too many invitation attempts. Please wait and try again." });
    const invitationQuery = await db.collection("invitations").where("code", "==", code).limit(1).get();
    if (invitationQuery.empty) return reply(404, { error: "Invitation not found or expired" });

    const invitationRef = invitationQuery.docs[0].ref;
    const initialInvitation = invitationQuery.docs[0].data();
    const chatId = String(initialInvitation.chat_id || "");
    if (!chatId) return reply(404, { error: "This chat no longer exists" });
    const chatRef = db.collection("chats").doc(chatId);

    const result = await db.runTransaction(async (transaction) => {
      const [inviteSnap, chatSnap] = await Promise.all([
        transaction.get(invitationRef),
        transaction.get(chatRef),
      ]);
      if (!inviteSnap.exists || !chatSnap.exists) throw new Error("This invitation is no longer available");
      const invitation = inviteSnap.data() || {};
      const chat = chatSnap.data() || {};
      if (invitation.is_active !== true) throw new Error("This invitation has been revoked");
      const expiresAt = invitation.expires_at?.toDate?.();
      if (expiresAt instanceof Date && expiresAt.getTime() <= Date.now()) throw new Error("This invitation has expired");
      const maxUses = typeof invitation.max_uses === "number" ? invitation.max_uses : null;
      if (maxUses !== null && Number(invitation.used_count || 0) >= maxUses) throw new Error("This invitation has reached its use limit");

      const participants = Array.isArray(chat.participants) ? chat.participants : [];
      if (participants.includes(uid)) return { alreadyMember: true };
      const banned = Array.isArray(chat.banned_users) ? chat.banned_users : [];
      if (banned.includes(uid)) throw new Error("You are banned from this chat");

      const chatType = String(chat.type || invitation.chat_type || "group").toLowerCase();
      const role = chatType === "channel" ? "subscriber" : "member";
      transaction.update(chatRef, {
        participants: FieldValue.arrayUnion(uid),
        ["participants_data." + uid]: {
          role,
          joined_at: FieldValue.serverTimestamp(),
          joined_via: "invitation",
          invitation_id: invitationRef.id,
        },
        member_count: FieldValue.increment(1),
      });
      transaction.update(invitationRef, {
        used_count: FieldValue.increment(1),
        used_by: FieldValue.arrayUnion({
          user_id: uid,
          user_name: String(decoded.name || decoded.email || "Luma user").slice(0, 80),
          joined_at: Timestamp.now(),
        }),
      });
      return { alreadyMember: false };
    });

    return reply(200, { ok: true, chatId, alreadyMember: result.alreadyMember });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not join this chat";
    return reply(400, { error: message });
  }
}
