import AppScreenshot from './AppScreenshot'

export default function Hero() {
  return (
    <section className="hero-wrap" aria-labelledby="hero-title">
      <div className="inner">
        <div className="hero-intro">
          <h1 id="hero-title">A browser profile<br /><em>for every project.</em></h1>
          <div className="hero-details">
            <p>Keep logins, cookies, and proxies separate. Open a profile yourself or let your AI agent drive it through MCP.</p>
            <a href="#download" className="btn-primary">Download Sekvona</a>
          </div>
        </div>
        <AppScreenshot />
      </div>
    </section>
  )
}
