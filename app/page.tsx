export default function HomePage() {
  return (
    <main className="shell">
      <div className="brand"><span className="brand-mark">L</span><span>Luma</span></div>
      <section className="hero">
        <p className="eyebrow">A more connected way to chat</p>
        <h1>Your conversations,<br /><span>all in one place.</span></h1>
        <p className="intro">Luma Chat brings your people, groups and channels together.</p>
        <div className="actions">
          <a className="primary" href="/login">Open Luma Chat</a>
          <a className="secondary" href="/register">Create account</a>
        </div>
      </section>
      <footer>Private conversations. Thoughtful connections.</footer>
    </main>
  );
}
