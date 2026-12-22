import { getPublicProfile } from "@/lib/share-links";

export const dynamic = "force-dynamic";

export default async function PublicUserLink({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  const profile = await getPublicProfile(decodeURIComponent(userId));
  const next = "/user/" + encodeURIComponent(userId);

  return <main className="auth-page">
    <a className="brand" href="/">◈ Luma</a>
    <section className="auth-card invite-card">
      <p className="eyebrow">Luma public profile</p>
      {profile ? <>
        <div className="share-avatar">
          {profile.avatarUrl ? <img src={profile.avatarUrl} alt="" /> : <span>{profile.displayName.slice(0, 1).toUpperCase()}</span>}
        </div>
        <h1>{profile.displayName}</h1>
        {profile.username && <p className="profile-handle">@{profile.username}</p>}
        {profile.bio && <p className="muted profile-bio">{profile.bio}</p>}
        <a className="primary wide link-button" href={"/login?next=" + encodeURIComponent(next)}>Sign in to connect</a>
        <a className="secondary wide link-button" href={"luma://invite/user/" + encodeURIComponent(profile.id)}>Open in Luma Chat app</a>
      </> : <>
        <h1>Profile unavailable</h1>
        <p className="muted">This profile does not exist or is no longer available.</p>
        <a className="primary wide link-button" href="/">Open Luma</a>
      </>}
    </section>
  </main>;
}
