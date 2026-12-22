import AuthForm from "@/components/AuthForm";

export default async function Register({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  const redirectTo = typeof params.next === "string" && params.next.startsWith("/") && !params.next.startsWith("//")
    ? params.next
    : "/chat";
  return <main className="auth-page"><a className="brand" href="/">◈ Luma</a><section className="auth-card"><p className="eyebrow">Join Luma</p><h1>Create your account</h1><p className="muted">Make a place for your conversations.</p><AuthForm mode="register" redirectTo={redirectTo}/><p className="auth-foot">Already have an account? <a href={"/login?next=" + encodeURIComponent(redirectTo)}>Sign in</a></p></section></main>;
}
