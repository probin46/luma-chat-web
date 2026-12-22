import JoinInviteButton from "@/components/JoinInviteButton";
import { getInvitationPreview } from "@/lib/share-links";

export const dynamic = "force-dynamic";

export default async function GroupLink({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const group = await getInvitationPreview(decodeURIComponent(slug), "group");

  return <main className="auth-page">
    <a className="brand" href="/">◈ Luma</a>
    <section className="auth-card invite-card">
      <p className="eyebrow">Luma group invitation</p>
      {group ? <>
        <div className="share-avatar">
          {group.avatarUrl ? <img src={group.avatarUrl} alt="" /> : <span>{group.name.slice(0, 1).toUpperCase()}</span>}
        </div>
        <h1>{group.name}</h1>
        <p className="muted">{group.description || "You have been invited to join this Luma group."}</p>
        <p className="invite-count">{group.memberCount} {group.memberCount === 1 ? "member" : "members"}</p>
        <JoinInviteButton code={group.code} type="group" />
      </> : <>
        <h1>Invitation unavailable</h1>
        <p className="muted">This group link is invalid, expired, revoked, or the group no longer exists.</p>
        <a className="primary wide link-button" href="/">Open Luma</a>
      </>}
    </section>
  </main>;
}
