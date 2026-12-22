"use client";
import { FormEvent, useState } from "react";
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, updateProfile } from "firebase/auth";
import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { useRouter } from "next/navigation";

export default function AuthForm({ mode, redirectTo = "/chat" }: { mode: "login" | "register"; redirectTo?: string }) {
 const router=useRouter(); const [email,setEmail]=useState(""); const [password,setPassword]=useState("");
 const [name,setName]=useState(""); const [username,setUsername]=useState(""); const [error,setError]=useState(""); const [busy,setBusy]=useState(false);
 async function submit(e:FormEvent){e.preventDefault();setBusy(true);setError("");
 try {
  if(mode==="register"){
   const cred=await createUserWithEmailAndPassword(auth,email.trim(),password);
   await updateProfile(cred.user,{displayName:name.trim()});
   await setDoc(doc(db,"users",cred.user.uid),{id:cred.user.uid,email:email.trim().toLowerCase(),username:username.trim().replace(/^@/,"").toLowerCase(),display_name:name.trim(),bio:"",avatar_url:"",created_at:serverTimestamp(),web_registered:true});
  } else {
   const cred=await signInWithEmailAndPassword(auth,email.trim(),password);
   const profile=await getDoc(doc(db,"users",cred.user.uid));
   if(!profile.exists()) await setDoc(doc(db,"users",cred.user.uid),{id:cred.user.uid,email:cred.user.email,display_name:cred.user.displayName||"Luma user",username:(cred.user.email||"user").split("@")[0].toLowerCase(),created_at:serverTimestamp(),web_registered:true},{merge:true});
  }
  const safeTarget = redirectTo.startsWith("/") && !redirectTo.startsWith("//") ? redirectTo : "/chat";
  router.replace(safeTarget); router.refresh();
 } catch(err){setError(err instanceof Error?err.message.replace("Firebase: ",""):"Could not authenticate");} finally{setBusy(false);}
 }
 return <form className="auth-form" onSubmit={submit}>
  {mode==="register"&&<><label>Display name<input required maxLength={60} value={name} onChange={e=>setName(e.target.value)} placeholder="Your name"/></label><label>Username<input required minLength={3} maxLength={24} pattern="[A-Za-z0-9_.]+" value={username} onChange={e=>setUsername(e.target.value)} placeholder="yourname"/></label></>}
  <label>Email<input required type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com"/></label>
  <label>Password<input required type="password" minLength={8} autoComplete={mode==="login"?"current-password":"new-password"} value={password} onChange={e=>setPassword(e.target.value)} placeholder="At least 8 characters"/></label>
  {error&&<p className="error" role="alert">{error}</p>}
  <button className="primary wide" disabled={busy}>{busy?"Please wait…":mode==="login"?"Sign in":"Create account"}</button>
 </form>;
}
