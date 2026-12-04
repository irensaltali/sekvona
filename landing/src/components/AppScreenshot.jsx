import profilesScreenshot from '../assets/sekvona-profiles-demo.webp'

export default function AppScreenshot() {
  return (
    <figure className="app-screenshot">
      <div className="app-screenshot-stage">
        <a href={profilesScreenshot} aria-label="Open the full-size Sekvona screenshot">
          <img
            src={profilesScreenshot}
            alt="Sekvona’s profile library with six fictional workspaces, including Launch QA, Market Research, and Content Studio"
            width="2160"
            height="1260"
            fetchpriority="high"
          />
        </a>
      </div>
      <figcaption>
        <span>Profile library <span className="caption-detail">/ Six demo profiles</span></span>
        <a href={profilesScreenshot}>View full size</a>
      </figcaption>
    </figure>
  )
}
