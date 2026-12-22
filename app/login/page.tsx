import AuthForm from "@/components/AuthForm";

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  const redirectTo = typeof params.next === "string" && params.next.startsWith("/") && !params.next.startsWith("//")
    ? params.next
    : "/chat";
  return <main className="auth-page"><a className="brand" href="/">◈ Luma</a><section className="auth-card"><p className="eyebrow">Welcome back</p><h1>Sign in to Luma</h1><p className="muted">Continue to your conversations.</p><AuthForm mode="login" redirectTo={redirectTo}/><p className="auth-foot">New to Luma? <a href={"/register?next=" + encodeURIComponent(redirectTo)}>Create an account</a></p></section></main>;
}
