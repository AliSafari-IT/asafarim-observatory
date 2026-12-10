<script lang="ts">
  const source = 'https://github.com/AliSafari-IT/asafarim-observatory';
  const pipeline = [
    { tool: 'Go + Git', label: 'Collect', detail: 'Capture branches and uncommitted changes.' },
    { tool: 'Python', label: 'Compare', detail: 'Measure changes across saved snapshots.' },
    {
      tool: 'OpenAI',
      label: 'Explain',
      detail: 'Generate findings with references to recorded metrics.'
    },
    {
      tool: 'SvelteKit + TypeScript',
      label: 'Explore',
      detail: 'Inspect repositories, history and AI evidence.'
    }
  ];
</script>

<section class="intro" aria-labelledby="project-title">
  <div class="hero">
    <div class="story">
      <p class="byline">Ali Safari <span>AI full-stack developer &amp; QA engineer</span></p>
      <h1 id="project-title">See what changed across my Git workspace</h1>
      <p class="lede">
        I built Observatory to track changes across my Git repositories. This demo uses saved scans
        from my laptop so you can explore unfinished work, compare snapshots and inspect the
        evidence behind AI-generated findings.
      </p>
      <div class="actions">
        <a class="primary" href="#workspace"
          >Explore the dashboard <span aria-hidden="true">↓</span></a
        >
        <a class="secondary" href={source}
          >View source on GitHub <span aria-hidden="true">↗</span></a
        >
      </div>
      <p class="guest-note">
        Browse my public snapshots without signing in. To analyze your own repositories,
        <a href={`${source}/tree/main/cmd/observatory`}>run the open-source collector locally</a>.
      </p>
    </div>

    <div class="pipeline">
      <h2>From Git to the dashboard</h2>
      <ol>
        {#each pipeline as step}
          <li>
            <span class="node" aria-hidden="true"></span>
            <div>
              <div class="stage"><strong>{step.label}</strong><span>{step.tool}</span></div>
              <p>{step.detail}</p>
            </div>
          </li>
        {/each}
      </ol>
    </div>
  </div>

  <section class="evidence" aria-labelledby="evidence-title">
    <h2 id="evidence-title">Engineering decisions you can verify</h2>
    <div class="cards">
      <article>
        <h3>Full-stack architecture</h3>
        <p>
          A Go collector saves point-in-time Git observations. A Go HTTP API serves snapshots and
          analysis to SvelteKit, and an auth gateway separates public browsing from admin actions.
        </p>
        <a href={`${source}/tree/main/api`}>Read the Go API <span aria-hidden="true">↗</span></a>
      </article>
      <article>
        <h3>AI grounded in workspace data</h3>
        <p>
          Python derives the metrics first. The summary pipeline sends selected metrics to OpenAI
          and validates that each finding cites evidence from the supplied data.
        </p>
        <a href={`${source}/blob/main/analysis/observatory_analysis/ai_summary.py`}
          >Read the summary code <span aria-hidden="true">↗</span></a
        >
      </article>
      <article>
        <h3>Quality gates before release</h3>
        <p>
          Tests cover access rules, summary validation and browser workflows. CI checks the Go code,
          builds the container and runs Playwright before deploying changes from main.
        </p>
        <a href={`${source}/blob/main/.github/workflows/ci.yml`}
          >Read the CI workflow <span aria-hidden="true">↗</span></a
        >
      </article>
    </div>
  </section>
</section>

<style>
  .intro {
    margin-bottom: clamp(2.5rem, 6vw, 5rem);
    color: var(--ink);
  }
  .hero {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
    gap: clamp(1.75rem, 4vw, 4rem);
    align-items: center;
    padding: clamp(1.5rem, 4vw, 4rem);
    border: 1px solid var(--border);
    border-radius: 24px;
    background:
      radial-gradient(
        ellipse at 95% 0%,
        color-mix(in srgb, var(--mint) 13%, transparent),
        transparent 60%
      ),
      var(--surface);
  }
  .byline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem 0.85rem;
    margin: 0 0 1.3rem;
    color: var(--mint);
    font-size: 0.95rem;
    font-weight: 750;
  }
  .byline span {
    color: var(--muted);
    font-weight: 550;
  }
  h1 {
    max-width: 13ch;
    margin: 0;
    font-size: clamp(2.3rem, 4.8vw, 4.75rem);
    font-weight: 760;
    letter-spacing: -0.065em;
    line-height: 1.02;
    text-wrap: balance;
  }
  .lede {
    max-width: 53ch;
    margin: 1.35rem 0 1.55rem;
    color: var(--muted);
    font-size: clamp(1rem, 1.3vw, 1.16rem);
    line-height: 1.65;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
  }
  .actions a {
    display: inline-flex;
    min-height: 44px;
    align-items: center;
    justify-content: center;
    gap: 0.55rem;
    padding: 0.6rem 0.9rem;
    border: 1px solid transparent;
    border-radius: 10px;
    font-size: 0.9rem;
    font-weight: 730;
    text-decoration: none;
  }
  .actions .primary {
    background: var(--mint);
    color: var(--on-mint);
  }
  .actions .secondary {
    border-color: var(--border);
    color: var(--ink);
  }
  .actions a:hover {
    text-decoration: underline;
  }
  .guest-note {
    margin: 0.8rem 0 0;
    color: var(--muted);
    font-size: 0.85rem;
  }
  .guest-note a {
    color: var(--mint);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }
  .pipeline {
    padding: clamp(1rem, 2.5vw, 1.8rem);
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--surface);
  }
  .pipeline h2 {
    margin: 0 0 1.3rem;
    font-size: 1.05rem;
  }
  ol {
    display: grid;
    gap: 1rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    position: relative;
    display: grid;
    grid-template-columns: 12px minmax(0, 1fr);
    gap: 0.75rem;
  }
  li:not(:last-child)::before {
    position: absolute;
    top: 0.7rem;
    bottom: -1.45rem;
    left: 5px;
    width: 1px;
    background: var(--border);
    content: '';
  }
  .node {
    z-index: 1;
    width: 11px;
    height: 11px;
    margin-top: 0.3rem;
    border: 2px solid var(--mint);
    border-radius: 50%;
    background: var(--surface);
  }
  .stage {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.15rem 0.65rem;
  }
  .stage span {
    color: var(--mint);
    font-family: ui-monospace, monospace;
    font-size: 0.78rem;
    font-weight: 600;
  }
  .pipeline p {
    margin: 0.2rem 0 0;
    color: var(--muted);
    font-size: 0.86rem;
    line-height: 1.45;
  }
  .evidence {
    margin-top: clamp(1.65rem, 3vw, 2.6rem);
  }
  .evidence h2 {
    margin: 0 0 0.9rem;
    font-size: clamp(1.35rem, 2.4vw, 1.85rem);
    letter-spacing: -0.035em;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.85rem;
  }
  article {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    padding: clamp(1rem, 2vw, 1.5rem);
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--surface);
  }
  article h3 {
    margin: 0;
    font-size: 1rem;
  }
  article p {
    margin: 0.55rem 0 0.8rem;
    color: var(--muted);
    font-size: 0.9rem;
    line-height: 1.55;
  }
  article a {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    min-height: 44px;
    margin-top: auto;
    color: var(--mint);
    font-size: 0.88rem;
    font-weight: 700;
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }
  @media (max-width: 950px) {
    .hero {
      grid-template-columns: minmax(0, 1fr);
    }
    h1 {
      max-width: 17ch;
    }
  }
  @media (max-width: 720px) {
    .cards {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
