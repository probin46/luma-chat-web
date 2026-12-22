import JoinInviteButton from "@/components/JoinInviteButton";
import { getInvitationPreview } from "@/lib/share-links";

export const dynamic = "force-dynamic";

export default async function ChannelLink({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const channel = await getInvitationPreview(decodeURIComponent(slug), "channel");

  return <main className="auth-page">
    <a className="brand" href="/">◈ Luma</a>
    <section className="auth-card invite-card">
      <p className="eyebrow">Luma channel invitation</p>
      {channel ? <>
        <div className="share-avatar">
          {channel.avatarUrl ? <img src={channel.avatarUrl} alt="" /> : <span>{channel.name.slice(0, 1).toUpperCase()}</span>}
        </div>
        <h1>{channel.name}</h1>
        <p className="muted">{channel.description || "You have been invited to follow this Luma channel."}</p>
        <p className="invite-count">{channel.memberCount} {channel.memberCount === 1 ? "subscriber" : "subscribers"}</p>
        <JoinInviteButton code={channel.code} type="channel" />
      </> : <>
        <h1>Invitation unavailable</h1>
        <p className="muted">This channel link is invalid, expired, revoked, or the channel no longer exists.</p>
        <a className="primary wide link-button" href="/">Open Luma</a>
      </>}
    </section>
  </main>;
}
