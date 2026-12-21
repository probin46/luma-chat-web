"use client";
import { useEffect, useMemo, useState } from "react";
import { User, onAuthStateChanged, signOut } from "firebase/auth";
import { collection, doc, getDoc, onSnapshot, orderBy, query, where, serverTimestamp, updateDoc, setDoc } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { useRouter } from "next/navigation";

type Chat = { id: string; name?: string; type?: string; participants?: string[]; last_message?: string; last_message_at?: any; username?: string };
type Msg = { id: string; text?: string; content?: string; sender_id?: string; created_at?: any; type?: string };

export default function ChatWorkspace({ chatId }: { chatId?: string }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<any>(null);
  const [chats, setChats] = useState<Chat[]>([]);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [active, setActive] = useState<Chat | null>(null);
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => onAuthStateChanged(auth, async (u) => {
    setUser(u);
    if (!u) { router.replace("/login"); return; }
    try {
      const p = await getDoc(doc(db, "users", u.uid));
      setProfile(p.data() || {});
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load profile"); }
    setLoading(false);
  }), [router]);

  useEffect(() => {
    if (!user) return;
    return onSnapshot(query(collection(db, "chats"), where("participants", "array-contains", user.uid)), (s) => {
      const rows = s.docs.map((d) => ({ id: d.id, ...d.data() } as Chat));
      rows.sort((a, b) => (b.last_message_at?.seconds || 0) - (a.last_message_at?.seconds || 0));
      setChats(rows);
      if (chatId) {
        const found = rows.find((x) => x.id === chatId);
        if (found) setActive(found);
      }
    }, (e) => setError(e.message));
  }, [user, chatId]);

  useEffect(() => {
    if (!user || !active) return;
    return onSnapshot(query(collection(db, "chats", active.id, "messages"), orderBy("created_at", "asc")), (s) => {
      setMessages(s.docs.map((d) => ({ id: d.id, ...d.data() } as Msg)));
    }, (e) => setError(e.message));
  }, [user, active?.id]);

  const visible = useMemo(() => chats.filter((c) => (c.name || "Conversation").toLowerCase().includes(search.toLowerCase())), [chats, search]);

  async function send() {
    if (!user || !active || !draft.trim()) return;
    const text = draft.trim();
    setDraft("");
    const messageRef = doc(collection(db, "chats", active.id, "messages"));
    try {
      // Match the Flutter app Firestore message schema (it reads text).
      await setDoc(messageRef, {
        id: messageRef.id, chat_id: active.id, sender_id: user.uid,
        text, content: text, type: "text", media_type: "text",
        is_read: false, read_by: [user.uid], delivered_to: [user.uid],
        sent_to_fcm: false, notification_api_requested: true, created_at: serverTimestamp(),
      });
      await updateDoc(doc(db, "chats", active.id), {
        last_message: text, last_message_at: serverTimestamp(), last_message_sender_id: user.uid,
      });
      try {
        const token = await user.getIdToken();
        await fetch("/api/notifications/message", {
          method: "POST",
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ chatId: active.id, messageId: messageRef.id }),
        });
      } catch {
        // Push delivery must not roll back a message already saved to Firestore.
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Message failed");
      setDraft(text);
    }
  }

  if (loading) return <main className="loading">Opening Luma…</main>;

  return <main className="workspace">
    <aside className="sidebar">
      <div className="side-top"><a className="brand" href="/">◈ Luma</a><button className="icon-button" onClick={() => router.push("/settings")} aria-label="Settings">⚙</button></div>
      <div className="self"><div className="avatar">{(profile?.display_name || user?.email || "L").slice(0, 1).toUpperCase()}</div><div><b>{profile?.display_name || user?.displayName || "Luma user"}</b><small>@{profile?.username || "member"}</small></div></div>
      <input className="search" placeholder="Search conversations" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="list-heading">MESSAGES <span>{visible.length}</span></div>
      <div className="chat-list">
        {visible.map((c) => <button key={c.id} className={"chat-row " + (active?.id === c.id ? "selected" : "")} onClick={() => { setActive(c); router.push("/chat/" + c.id); }}>
          <div className="avatar small">{(c.name || "L").slice(0, 1).toUpperCase()}</div>
          <div className="chat-row-copy"><b>{c.name || "Conversation"}</b><small>{c.last_message || "Start a conversation"}</small></div>
        </button>)}
        {!visible.length && <p className="empty">No conversations yet. Your existing chats will appear here when your account is connected.</p>}
      </div>
      <button className="logout" onClick={async () => { await signOut(auth); router.replace("/login"); }}>Sign out</button>
    </aside>
    <section className="conversation">
      {active ? <>
        <header className="conversation-head"><div className="avatar">{(active.name || "L").slice(0, 1).toUpperCase()}</div><div><b>{active.name || "Conversation"}</b><small>{active.type || "private"} chat</small></div><button className="icon-button" onClick={() => navigator.clipboard.writeText(location.origin + "/chat/" + active.id)}>↗ Share</button></header>
        <div className="messages">{messages.map((m) => <div key={m.id} className={"bubble " + (m.sender_id === user?.uid ? "mine" : "")}>{m.text || m.content || (m.type === "image" ? "📷 Photo" : m.type === "voice" ? "🎙️ Voice message" : "Message")}<small>{m.created_at?.toDate ? m.created_at.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : " "}</small></div>)}</div>
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}><input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Write a message…" maxLength={10000} /><button className="primary" disabled={!draft.trim()}>Send</button></form>
      </> : <div className="welcome"><div className="welcome-mark">◈</div><h1>Your Luma space</h1><p>Choose a conversation to continue, or use a share link to open a chat.</p><button className="secondary" onClick={() => router.push("/settings")}>Account settings</button></div>}
    </section>
    {error && <div className="toast" role="alert">{error}</div>}
  </main>;
}
