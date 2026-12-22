"use client";

import { useEffect, useState } from "react";
import { onAuthStateChanged, User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { auth } from "@/lib/firebase";

export default function JoinInviteButton({ code, type }: { code: string; type: "group" | "channel" }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => onAuthStateChanged(auth, (next) => {
    setUser(next);
    setAuthReady(true);
  }), []);

  const path = "/" + type + "/" + encodeURIComponent(code);

  async function join() {
    if (!user) {
      router.push("/login?next=" + encodeURIComponent(path));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/invitations/" + encodeURIComponent(code) + "/join", {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not join");
      router.push("/chat/" + encodeURIComponent(result.chatId));
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not join");
    } finally {
      setBusy(false);
    }
  }

  return <div className="invite-actions">
    <button className="primary wide" onClick={join} disabled={!authReady || busy}>
      {!authReady ? "Loading…" : busy ? "Joining…" : user ? "Join " + (type === "group" ? "group" : "channel") : "Sign in to join"}
    </button>
    <a className="secondary wide link-button" href={"luma://invite/" + type + "/" + encodeURIComponent(code)}>Open in Luma Chat app</a>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
