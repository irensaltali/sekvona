export default function Nav() {
  return (
    <nav className="nav">
      <div className="inner nav-inner">
        <a href="/" className="nav-logo" aria-label="Sekvona home">
          <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 128 128" aria-hidden="true">
            <defs>
              <linearGradient id="g1" x2=".75" y2="1" gradientUnits="objectBoundingBox">
                <stop stopColor="#203e60"/><stop offset="1" stopColor="#0b192b"/>
              </linearGradient>
            </defs>
            <rect x="4" y="4" width="120" height="120" rx="28" fill="url(#g1)"/>
            <g transform="rotate(-8 64 64)">
              <path fill="#e3f4ff" d="M98 32v9a5 5 0 0 1-5 5H55l-9 10 24 7-12 12-23-7c-9-3-12-11-6-19l14-16a13 13 0 0 1 10-5h17l5 4z"/>
              <path fill="#89cfff" transform="rotate(180 64 64)" d="M98 32v9a5 5 0 0 1-5 5H55l-9 10 24 7-12 12-23-7c-9-3-12-11-6-19l14-16a13 13 0 0 1 10-5h17l5 4z"/>
            </g>
          </svg>
          Sekvona
        </a>
        <ul className="nav-links">
          <li><a href="#features">Features</a></li>
          <li><a href="#how-it-works">How it works</a></li>
          <li><a href="#compare">Compare</a></li>
          <li><a href="https://github.com/irensaltali/sekvona" target="_blank" rel="noopener">Docs</a></li>
        </ul>
        <div className="nav-actions">
          <a href="#download" className="btn-primary-sm">Download</a>
        </div>
      </div>
    </nav>
  )
}
