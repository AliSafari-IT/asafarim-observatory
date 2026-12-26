<script lang="ts">
  import { onMount } from 'svelte';
  import ThemeToggle from '#lib/ThemeToggle.svelte';
  import ProjectOverview from '#lib/ProjectOverview.svelte';
  import SummaryPanel from '#lib/SummaryPanel.svelte';
  import {
    APIError,
    filterRepositories,
    groupWorktrees,
    snapshotAttention,
    readJSON,
    generateSummary,
    workspaceURL,
    type WorkspaceID,
    type AISummaryState,
    statusOf,
    type Analysis,
    type Snapshot
  } from '#lib/client.ts';

  let snapshot = $state<Snapshot | null>(null);
  let analysis = $state<Analysis | null>(null);
  let health = $state<{ status: string; version: string } | null>(null);
  let loading = $state(false);
  let snapshotError = $state('');
  let analysisError = $state('');
  let missingHistory = $state(false);
  let search = $state('');
  let filter = $state('all');
  let expanded = $state<string | null>(null);
  let refreshed = $state<Date | null>(null);
  let controller: AbortController | undefined;
  let summaryController: AbortController | undefined;
  let aiState = $state<AISummaryState | null>(null);
  let aiError = $state('');
  let generating = $state(false);
  let authenticatedHosting = $state(false);
  let activeSection = $state('overview');
  let workspace = $state<WorkspaceID>('local');
  let pendingSnapshot = $state<{ file: File; root: string; repositories: number } | null>(null);
  let snapshotImportError = $state('');
  let publishing = $state(false);
  let publishedRoot = $state('');

  let workspaces = $state<{ id: WorkspaceID; label: string }[]>([
    { id: 'local', label: 'Local workspace' }
  ]);
  let contextLoaded = false;
  const workspaceLabel = $derived(
    workspaces.find((item) => item.id === workspace)?.label ?? 'Local workspace'
  );
  const sectionNames: Record<string, string> = {
    overview: 'Overview',
    workspace: 'Workspace dashboard',
    repositories: 'Repositories',
    history: 'Saved history'
  };
  let accessRole = $state('viewer');
  let canReview = $state(false);
  let onboarded = $state(true);
  let signedIn = $state(false);
  let sessionReady = $state(false);
  let activeAccount = $state(false);
  let csrf = $state('');
  const canManage = $derived(sessionReady && (!authenticatedHosting || accessRole === 'admin'));
  async function checkSession() {
    try {
      const response = await fetch('/auth/context', { cache: 'no-store' });
      if (response.ok) {
        const context = await response.json();
        authenticatedHosting = true;
        // Anonymous visitors get the public laptop workspace only; VPS needs an active account.
        signedIn = context.authenticated !== false;
        // The gateway's initial hint is presentation-only. The session endpoint owns UI state.
        delete document.documentElement.dataset.observatorySession;
        activeAccount = signedIn && context.active !== false;
        accessRole = context.role ?? 'viewer';
        canReview = context.canReview === true;
        onboarded = context.onboarded !== false;
        csrf = context.csrf ?? '';
        workspaces = context.workspaces?.length
          ? context.workspaces
          : [{ id: 'local', label: 'Laptop workspace' }];
        if (!contextLoaded) {
          const selected = new URL(location.href).searchParams.get('workspace');
          if (workspaces.some((item) => item.id === selected)) workspace = selected as WorkspaceID;
          contextLoaded = true;
        }
      } else if (authenticatedHosting && [401, 403].includes(response.status))
        location.assign('/login');
      else if (authenticatedHosting && response.status >= 500) {
        snapshot = null;
        analysis = null;
        aiState = null;
        snapshotError =
          'Your session could not be verified. Refresh after the identity service recovers.';
      }
    } catch {
      if (authenticatedHosting) {
        snapshot = null;
        analysis = null;
        aiState = null;
      }
    } finally {
      sessionReady = !document.documentElement.dataset.observatorySession;
    }
  }

  const repositories = $derived(snapshot?.repositories ?? []);
  const changed = $derived(
    repositories.filter((repo) => !repo.error && repo.changed_files > 0).length
  );
  const unavailable = $derived(repositories.filter((repo) => repo.error).length);
  const clean = $derived(repositories.length - changed - unavailable);
  const visible = $derived(filterRepositories(repositories, search, filter));
  const groups = $derived(groupWorktrees(visible));
  const attention = $derived(
    snapshotAttention(
      snapshot,
      refreshed?.getTime() ?? Date.now(),
      workspace === 'vps' ? 30 * 60_000 : 24 * 60 * 60_000
    )
  );
  const summaries = $derived(
    new Map(analysis?.repositories.map((repo) => [repo.name, repo]) ?? [])
  );
  const signals = $derived(
    (analysis?.repositories ?? [])
      .filter((repo) => repo.observed_count_changes > 0)
      .toSorted((a, b) => b.observed_count_changes - a.observed_count_changes)
  );
  const maxSignal = $derived(Math.max(1, ...signals.map((repo) => repo.observed_count_changes)));
  const ring = $derived(
    repositories.length
      ? `conic-gradient(var(--mint) 0 ${(clean / repositories.length) * 100}%, var(--amber) 0 ${((clean + changed) / repositories.length) * 100}%, var(--rose) 0)`
      : 'var(--border)'
  );

  function date(value: string | null | undefined): string {
    return value
      ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      : 'Not available';
  }

  function message(reason: unknown): string {
    return reason instanceof APIError
      ? reason.message
      : 'Cannot reach the local API. Start observatory-api, then refresh.';
  }

  let lostWorkspace = false;
  async function refresh(force = false) {
    if (!force && (loading || generating)) return;
    loading = true;
    const currentController = new AbortController();
    controller = currentController;
    const requestedWorkspace = workspace;
    const timer = setTimeout(() => currentController.abort(), 20_000);
    try {
      const [h, s, a, ai] = await Promise.allSettled([
        readJSON<{ status: string; version: string }>('/healthz', controller.signal),
        readJSON<Snapshot>(workspaceURL('/api/snapshot', workspace), controller.signal),
        readJSON<Analysis>(workspaceURL('/api/analysis', workspace), controller.signal),
        readJSON<AISummaryState>(workspaceURL('/api/summary', workspace), controller.signal)
      ]);
      if (controller !== currentController || workspace !== requestedWorkspace) return;
      health = h.status === 'fulfilled' ? h.value : null;
      snapshotError = s.status === 'rejected' ? message(s.reason) : '';
      analysisError = a.status === 'rejected' ? message(a.reason) : '';
      missingHistory =
        s.status === 'rejected' && s.reason instanceof APIError && s.reason.status === 404;
      if (s.status === 'fulfilled') {
        if (snapshot?.root !== s.value.root) {
          analysis = null;
          aiState = null;
        }
        snapshot = s.value;
      }
      lostWorkspace =
        requestedWorkspace === 'vps' &&
        s.status === 'rejected' &&
        s.reason instanceof APIError &&
        [401, 403].includes(s.reason.status);
      if (a.status === 'fulfilled' && (!snapshot || a.value.root === snapshot.root))
        analysis = a.value;
      if (ai.status === 'fulfilled') {
        aiState = !ai.value.root || !snapshot || ai.value.root === snapshot.root ? ai.value : null;
        aiError = '';
      } else {
        aiError =
          ai.reason instanceof APIError && ai.reason.status === 404
            ? 'Restart the updated API server to enable AI summaries.'
            : message(ai.reason);
      }
      refreshed = new Date();
    } finally {
      clearTimeout(timer);
      if (controller === currentController) loading = false;
    }
    if (lostWorkspace) {
      lostWorkspace = false;
      await returnToPublicWorkspace();
    }
  }

  // Signed out or deactivated while viewing the VPS workspace: fall back to the public one.
  async function returnToPublicWorkspace() {
    await checkSession();
    if (workspace !== 'local' && !workspaces.some((item) => item.id === workspace)) {
      workspace = 'local';
      await selectWorkspace();
    }
  }

  async function generate() {
    if (!canManage || generating || loading || publishing) return;
    generating = true;
    aiError = '';
    const requestedWorkspace = workspace;
    summaryController = new AbortController();
    const timer = setTimeout(() => summaryController?.abort(), 70_000);
    try {
      const result = await generateSummary(
        summaryController.signal,
        fetch,
        csrf,
        requestedWorkspace
      );
      if (
        workspace === requestedWorkspace &&
        (!result.root || !snapshot || result.root === snapshot.root)
      )
        aiState = result;
    } catch (error) {
      if (workspace !== requestedWorkspace) return;
      aiError =
        error instanceof APIError
          ? error.message
          : 'Summary generation did not complete. Check the API connection; the previous summary is preserved.';
    } finally {
      clearTimeout(timer);
      generating = false;
    }
  }

  async function selectWorkspace() {
    controller?.abort();
    summaryController?.abort();
    snapshot = null;
    analysis = null;
    aiState = null;
    aiError = '';
    snapshotError = '';
    analysisError = '';
    const url = new URL(location.href);
    url.searchParams.set('workspace', workspace);
    history.replaceState(null, '', url);
    await refresh(true);
  }

  async function chooseSnapshot(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    pendingSnapshot = null;
    publishedRoot = '';
    snapshotImportError = '';
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      snapshotImportError = 'Choose a snapshot smaller than 8 MB.';
      return;
    }
    try {
      const data = JSON.parse(await file.text());
      if (input.files?.[0] !== file) return;
      if (
        data?.schema_version !== 1 ||
        typeof data.root !== 'string' ||
        !data.root.startsWith('/') ||
        !Array.isArray(data.repositories)
      )
        throw new Error('Invalid snapshot');
      pendingSnapshot = { file, root: data.root, repositories: data.repositories.length };
    } catch {
      if (input.files?.[0] === file)
        snapshotImportError = 'Choose a JSON snapshot produced by the Observatory collector.';
    }
  }

  async function publishSnapshot() {
    if (
      !pendingSnapshot ||
      !authenticatedHosting ||
      !canManage ||
      workspace !== 'local' ||
      publishing ||
      loading ||
      generating
    )
      return;
    publishing = true;
    snapshotImportError = '';
    try {
      const response = await fetch('/api/workspace/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: pendingSnapshot.file,
        signal: AbortSignal.timeout(30_000)
      });
      const result = await response.json().catch(() => null);
      if (!response.ok)
        throw new APIError(
          response.status,
          result?.error?.message ??
            'Could not publish the snapshot. Check your admin access and retry.'
        );
      publishedRoot = result.root;
      pendingSnapshot = null;
      if (workspace === 'local') await selectWorkspace();
    } catch (error) {
      snapshotImportError =
        error instanceof APIError
          ? error.message
          : 'Could not confirm publication. Reload the dashboard before retrying.';
    } finally {
      publishing = false;
    }
  }

  async function refreshAction() {
    if (!canManage || publishing) return;
    if (authenticatedHosting) {
      const result = await fetch(workspaceURL('/api/refresh', workspace), {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf }
      });
      if (!result.ok) {
        snapshotError = 'Admin access is required or your session needs refreshing.';
        await checkSession();
        return;
      }
    }
    await refresh();
  }

  onMount(() => {
    void (async () => {
      await checkSession();
      await refresh();
    })();
    const fromHash = () => {
      const section = location.hash.slice(1);
      if (Object.hasOwn(sectionNames, section)) activeSection = section;
      const requested = new URL(location.href).searchParams.get('workspace') ?? 'local';
      if (
        contextLoaded &&
        requested !== workspace &&
        workspaces.some((item) => item.id === requested)
      ) {
        workspace = requested as WorkspaceID;
        void selectWorkspace();
      }
    };
    fromHash();
    let navigationFrame = 0;
    const restoreSection = () => {
      cancelAnimationFrame(navigationFrame);
      navigationFrame = requestAnimationFrame(() => {
        const section = location.hash.slice(1);
        if (Object.hasOwn(sectionNames, section))
          document.getElementById(section)?.scrollIntoView({ block: 'start', behavior: 'instant' });
        fromHash();
      });
    };
    window.addEventListener('hashchange', restoreSection);
    window.addEventListener('popstate', restoreSection);
    let frame = 0;
    const trackScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        let current = 'overview';
        for (const id of ['workspace', 'repositories', 'history']) {
          if (id === 'workspace' && signedIn) continue;
          const element = document.getElementById(id);
          if (element && element.getBoundingClientRect().top <= 180) current = id;
        }
        if (
          window.scrollY > 0 &&
          window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4
        )
          current = 'history';
        activeSection = current;
      });
    };
    window.addEventListener('scroll', trackScroll, { passive: true });
    const poll = setInterval(() => void checkSession(), 60_000);
    const foreground = () => {
      if (document.visibilityState === 'visible') void checkSession();
    };
    document.addEventListener('visibilitychange', foreground);
    return () => {
      clearInterval(poll);
      window.removeEventListener('hashchange', restoreSection);
      window.removeEventListener('popstate', restoreSection);
      window.removeEventListener('scroll', trackScroll);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(navigationFrame);
      document.removeEventListener('visibilitychange', foreground);
      controller?.abort();
      summaryController?.abort();
    };
  });
</script>

<svelte:head>
  <title>ASafariM Observatory — Ali Safari’s Git workspace dashboard</title>
  <meta
    name="description"
    content="Explore Ali Safari’s Git workspace dashboard and the Go, Python, OpenAI and SvelteKit engineering behind it."
  />
</svelte:head>

<a class="skip" href="#main">Skip to content</a>
<div class="shell">
  <aside class="sidebar">
    <a class="brand" href="#overview" aria-label="Observatory home"
      ><span class="brand-mark" aria-hidden="true">◎</span><span
        >ASafariM<span class="brand-sub">OBSERVATORY</span></span
      ></a
    >
    <div class="workspace-label">WORKSPACE</div>
    <nav aria-label="Dashboard navigation">
      <a
        href="#overview"
        class:active={activeSection === 'overview'}
        aria-current={activeSection === 'overview' ? 'location' : undefined}
        onclick={() => (activeSection = 'overview')}
        ><span aria-hidden="true">◫</span> Overview {#if activeSection === 'overview'}<span
            class="nav-dot"
          ></span>{/if}</a
      >
      {#if !signedIn}
        <a
          href="#workspace"
          class="guest-only"
          class:active={activeSection === 'workspace'}
          aria-current={activeSection === 'workspace' ? 'location' : undefined}
          onclick={() => (activeSection = 'workspace')}
          ><span aria-hidden="true">▤</span> Workspace dashboard</a
        >
      {/if}
      <a
        href="#repositories"
        class:active={activeSection === 'repositories'}
        aria-current={activeSection === 'repositories' ? 'location' : undefined}
        onclick={() => (activeSection = 'repositories')}
        ><span aria-hidden="true">⌘</span> Repositories
        <small>{snapshot ? repositories.length : '—'}</small></a
      >
      <a
        href="#history"
        class:active={activeSection === 'history'}
        aria-current={activeSection === 'history' ? 'location' : undefined}
        onclick={() => (activeSection = 'history')}
        ><span aria-hidden="true">◷</span> Saved history</a
      >
      {#if authenticatedHosting && signedIn}<a href="/account"
          ><span aria-hidden="true">◎</span> Account &amp; sign out</a
        >{:else if authenticatedHosting}<a href="/login"
          ><span aria-hidden="true">◎</span> Sign in</a
        >{/if}
    </nav>
    <div class="sidebar-note">
      <span class="tiny-dot"></span>
      {workspaceLabel}
      <p>
        {workspace === 'vps'
          ? 'Saved observations collected on the VPS.'
          : authenticatedHosting
            ? 'Saved observations uploaded from Ali Safari’s laptop.'
            : 'Signals from your code. A little more perspective.'}
      </p>
    </div>
    <div class="sidebar-footer">
      Go <span>↔</span> Python <span>↔</span> Svelte<small>Dashboard v0.8.1</small>
    </div>
  </aside>

  <main id="main">
    <header class="topbar">
      <span
        >Workspace <span class="slash">/</span> <strong>{sectionNames[activeSection]}</strong></span
      >{#if signedIn}<span class:online={health?.status === 'ok'} class="connection"
          ><span class="tiny-dot"></span>{health
            ? `API v${health.version} connected`
            : loading
              ? 'Connecting to API'
              : 'API unavailable'}</span
        >{/if}
      <ThemeToggle />
    </header>
    <div class="content" id="overview">
      {#if !signedIn}<div class="guest-only"><ProjectOverview /></div>{/if}
      <header class="workspace-hero" id="workspace" aria-labelledby="workspace-title" tabindex="-1">
        <div class="workspace-intro">
          <div class="workspace-kicker"><span class="tiny-dot"></span>{workspaceLabel}</div>
          <svelte:element
            this={signedIn ? 'h1' : 'h2'}
            class="workspace-title"
            id="workspace-title"
          >
            Workspace overview
          </svelte:element>
          <p>Inspect repository status and compare saved Git scans.</p>
          <div class="workspace-actions">
            <a class="workspace-primary" href="#repositories"
              >Browse repositories <span aria-hidden="true">↓</span></a
            >
            <a class="workspace-secondary" href="#ai-summary"
              >{aiState?.summary?.findings.length ? 'Read AI findings' : 'AI summary'}
              <span aria-hidden="true">↓</span></a
            >
          </div>
          <div class="workspace-scan">
            <span>Last saved scan</span>
            <strong
              >{snapshot
                ? date(snapshot.scanned_at)
                : loading
                  ? 'Loading…'
                  : 'Not available'}</strong
            >
          </div>
        </div>
        <div class="workspace-composition">
          <div
            class="ring"
            style:background={ring}
            role="img"
            aria-label={snapshot
              ? `${clean} clean, ${changed} uncommitted, ${unavailable} unavailable repositories`
              : 'No repository counts available'}
          >
            <div>
              <strong>{snapshot ? repositories.length : '—'}</strong>
              <small>checkouts</small>
            </div>
          </div>
          <div class="workspace-key" aria-hidden="true">
            <span><i class="mint-bg"></i>Clean</span>
            <span><i class="amber-bg"></i>Uncommitted</span>
            <span><i class="rose-bg"></i>Unavailable</span>
          </div>
        </div>
      </header>
      {#if workspaces.length > 1}
        <label class="workspace-select"
          >Workspace
          <select
            bind:value={workspace}
            onchange={selectWorkspace}
            disabled={loading || generating || publishing}
          >
            {#each workspaces as item}<option value={item.id}>{item.label}</option>{/each}
          </select>
        </label>
      {/if}
      {#if authenticatedHosting && !signedIn}
        <section class="panel access-status" aria-label="Your workspace access">
          <strong>Public view</strong>
          <p>Read-only access to the saved laptop workspace.</p>
          <a href="/login">Sign in</a>
        </section>
      {:else if authenticatedHosting && !activeAccount}
        <section class="panel access-notice" aria-label="Your workspace access">
          <strong>Account not active</strong>
          <p>
            Your ASafariM account is not active, so only the public laptop workspace is shown. An
            ASafariM administrator can activate it.
          </p>
          <a href="/account">Account &amp; sign out</a>
        </section>
      {:else if authenticatedHosting}
        <section class="panel access-notice" aria-label="Your workspace access">
          <strong>{accessRole === 'admin' ? 'Admin access' : 'Viewer access'}</strong>
          <p>
            {!onboarded
              ? 'Welcome! You can browse immediately. Choose viewer access or request admin tools.'
              : accessRole === 'viewer'
                ? 'Browse saved observations and summaries. Admin approval unlocks refresh and generation.'
                : 'You can refresh saved data and generate AI summaries.'}
          </p>
          <a href="/access"
            >{canReview
              ? 'Manage access and review requests'
              : !onboarded
                ? 'Choose your role'
                : 'Your role and requests'}</a
          >
        </section>
      {/if}
      {#if authenticatedHosting && canManage && workspace === 'local'}
        <section
          class="panel access-notice workspace-import"
          aria-labelledby="workspace-import-heading"
        >
          <h2 id="workspace-import-heading">Publish a laptop workspace</h2>
          <p>
            Run the collector on the machine that has your repositories. Replace the example path
            with that machine’s repository folder.
          </p>
          <pre><code>./bin/observatory -root "/path/to/repos" -format json &gt; snapshot.json</code
            ></pre>
          <p>
            For a GitHub SSH alias, add <code>-github-ssh-aliases YOUR_ALIAS</code> to the collector command.
          </p>
          <p>
            Publishing shares the folder path, repository names, GitHub links, branches and change
            counts on the public dashboard.
          </p>
          <label for="workspace-snapshot">Collector snapshot (JSON)</label>
          <input
            id="workspace-snapshot"
            type="file"
            accept=".json,application/json"
            onchange={chooseSnapshot}
            disabled={publishing}
          />
          {#if pendingSnapshot}
            <p>
              Folder <code>{pendingSnapshot.root}</code> · {pendingSnapshot.repositories} checkouts
            </p>
            <button
              type="button"
              class="refresh"
              onclick={publishSnapshot}
              disabled={publishing || loading || generating}
            >
              {publishing ? 'Publishing…' : 'Publish public snapshot'}
            </button>
          {/if}
          {#if snapshotImportError}<p role="alert">{snapshotImportError}</p>{/if}
          {#if publishedRoot}<p role="status">
              Published workspace <code>{publishedRoot}</code>.
            </p>{/if}
        </section>
      {/if}
      <div class="workspace-controls">
        {#if snapshot}<code title={snapshot.root}>{snapshot.root}</code>{/if}
        <button
          class="refresh"
          onclick={refreshAction}
          disabled={!canManage || loading || generating || publishing}
          ><span aria-hidden="true" class:spinning={loading}>↻</span>{loading
            ? 'Refreshing…'
            : 'Reload saved data'}</button
        >
      </div>
      <div class="sr-only" role="status" aria-live="polite">
        {loading ? 'Loading workspace data' : `Showing ${visible.length} repositories`}
      </div>

      {#if snapshotError}
        <div class="notice" role="alert">
          <strong
            >{missingHistory
              ? 'Your workspace is waiting for its first snapshot.'
              : 'Workspace data could not be refreshed.'}</strong
          >
          <p>
            {authenticatedHosting && !signedIn
              ? 'Public observations are temporarily unavailable. The project overview and source links are still available.'
              : snapshotError}
          </p>
          {#if snapshot}<small
              >Showing the previous successful response from {date(snapshot.scanned_at)}.</small
            >{/if}{#if missingHistory && canManage}<code
              >./bin/observatory -root /path/to/repos -save</code
            >{/if}
        </div>
      {/if}

      <section class="stats" aria-label="Latest saved snapshot totals">
        <div class="stat">
          <span>Repositories</span><strong>{snapshot ? repositories.length : '—'}</strong><small
            >Checkouts in this workspace</small
          ><span class="stat-icon" aria-hidden="true">⌘</span>
        </div>
        <div class="stat">
          <span>Uncommitted</span><strong class="amber">{snapshot ? changed : '—'}</strong><small
            >Repositories with changed files</small
          ><span class="stat-icon amber" aria-hidden="true">◐</span>
        </div>
        <div class="stat">
          <span>Unavailable</span><strong>{snapshot ? unavailable : '—'}</strong><small
            >Repositories with scan errors</small
          ><span class="stat-icon" aria-hidden="true">⊘</span>
        </div>
        <div class="stat">
          <span>Saved snapshots</span><strong>{analysis ? analysis.snapshot_count : '—'}</strong
          ><small>Observations across time</small><span class="stat-icon" aria-hidden="true">◷</span
          >
        </div>
      </section>

      <section class="panel repository-panel" id="repositories">
        <div class="panel-heading">
          <div>
            <h2>Repositories <span class="count">{snapshot ? repositories.length : '—'}</span></h2>
            <p class="directory-description">
              Open projects on GitHub or inspect their saved branches and working-tree status.
            </p>
          </div>
          <label class="search"
            ><span aria-hidden="true">⌕</span><input
              type="search"
              bind:value={search}
              placeholder="Search name or branch…"
              aria-label="Search repositories by name or branch"
            /></label
          >
        </div>
        <div class="filters" aria-label="Filter repositories">
          {#each [['all', 'All repositories'], ['changed', 'Uncommitted'], ['clean', 'Clean'], ['unavailable', 'Unavailable']] as [value, label]}<button
              class:active={filter === value}
              aria-pressed={filter === value}
              onclick={() => (filter = value)}>{label}</button
            >{/each}<span>{visible.length} shown</span>
        </div>
        <div class="table-wrap">
          <!-- svelte-ignore a11y_no_redundant_roles (Preserve table semantics when CSS presents the rows as mobile cards.) -->
          <table role="table" aria-label="Repository status">
            <thead
              ><tr
                ><th role="columnheader" scope="col">Repository</th><th
                  role="columnheader"
                  scope="col">Branch</th
                ><th role="columnheader" scope="col">Changed files</th><th
                  role="columnheader"
                  scope="col">Status</th
                ><th role="columnheader" scope="col">History</th></tr
              ></thead
            >
            <!-- svelte-ignore a11y_no_redundant_roles (Mobile rows use grid.) -->
            <tbody role="rowgroup">
              {#each groups as group}
                {#if group.length > 1}
                  <!-- svelte-ignore a11y_no_redundant_roles (Mobile rows use grid.) -->
                  <tr role="row" class="worktree-group"
                    ><th role="rowheader" colspan="5" scope="rowgroup"
                      >Related worktrees: {group[0].name} and {group.length - 1} more</th
                    ></tr
                  >{/if}
                {#each group as repo}
                  {@const github = repo.github_url?.match(
                    /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)$/
                  )}
                  <!-- svelte-ignore a11y_no_redundant_roles (Mobile rows use grid.) -->
                  <tr role="row" class="repository-row"
                    ><td role="cell" class="repository-identity"
                      ><button
                        class="repo-button"
                        aria-expanded={expanded === repo.name}
                        onclick={() => (expanded = expanded === repo.name ? null : repo.name)}
                        ><span class="repo-icon" aria-hidden="true">⌘</span><span>{repo.name}</span
                        ><span class="expand-icon" aria-hidden="true"
                          >{expanded === repo.name ? '−' : '+'}</span
                        ></button
                      >
                      {#if github}
                        <a
                          class="repo-github"
                          href={github[0]}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`GitHub repository ${github[1]} (opens in a new tab)`}
                        >
                          {github[1]} <span aria-hidden="true">↗</span>
                        </a>
                      {/if}
                    </td><td role="cell" class="branch-cell"
                      ><span class="mobile-label" aria-hidden="true">Branch</span><span
                        class="branch"
                        title={repo.branch}>{repo.branch || 'Unknown'}</span
                      ></td
                    ><td role="cell" class="changes-cell"
                      ><span class="mobile-label" aria-hidden="true">Changed files</span><span
                        class:amber={!repo.error && repo.changed_files > 0}
                        class="file-count">{repo.error ? '?' : repo.changed_files}</span
                      ></td
                    ><td role="cell" class="status-cell"
                      ><span
                        class="status-pill"
                        class:dirty={!repo.error && repo.changed_files > 0}
                        class:failed={Boolean(repo.error)}
                        ><span class="tiny-dot"></span>{statusOf(repo)}</span
                      ></td
                    ><td role="cell" class="history-cell"
                      ><span class="mobile-label" aria-hidden="true">History</span
                      >{#if summaries.has(repo.name)}{summaries.get(repo.name)?.observations} observations{:else}—{/if}</td
                    ></tr
                  >
                  {#if expanded === repo.name}
                    <!-- svelte-ignore a11y_no_redundant_roles (Mobile rows use grid.) -->
                    <tr role="row" class="detail-row"
                      ><td role="cell" colspan="5"
                        ><div>
                          {#if repo.path}<code>{repo.path}</code>{/if}{#if repo.error}<p class="inline-error">
                              {repo.error}
                            </p>{/if}{#if summaries.get(repo.name)}{@const summary = summaries.get(
                              repo.name
                            )!}
                            <p>
                              Observed branch switches: <strong
                                >{summary.observed_branch_switches}</strong
                              ><span>·</span> Failed observations:
                              <strong>{summary.failed_observations}</strong><span>·</span> Peak
                              changed files: <strong>{summary.peak_changed_files ?? '?'}</strong>
                            </p>{/if}
                        </div></td
                      ></tr
                    >{/if}
                {/each}
              {/each}
            </tbody>
          </table>
          {#if !visible.length}<div class="empty-table">
              {loading
                ? 'Loading repositories…'
                : !snapshot
                  ? 'Save a snapshot and connect the API to see your repositories.'
                  : repositories.length
                    ? 'No repositories match these filters.'
                    : 'No repositories were found in the saved snapshot.'}
            </div>{/if}
        </div>
      </section>

      <section class="panel access-notice attention-panel" aria-labelledby="attention-heading">
        <h2 id="attention-heading">Needs attention</h2>
        {#if attention.length}
          <ul>
            {#each attention as item}<li>{item}</li>{/each}
          </ul>
        {:else}<p>No issues detected in the latest saved scan.</p>{/if}
      </section>

      <div class="workspace-insights">
        <section class="panel signals">
          <div class="panel-heading">
            <div>
              <h2>Changes between scans</h2>
            </div>
            <span class="label">File-count changes</span>
          </div>
          {#if analysisError}<p class="inline-error" role="alert">
              {analysisError}{analysis ? ' Showing the previous analysis response.' : ''}
            </p>{/if}
          {#if signals.length}
            <div class="signal-bars">
              {#each signals.slice(0, 5) as repo}<div class="signal-row">
                  <span title={repo.name}>{repo.name}</span>
                  <div class="track">
                    <div
                      class="bar"
                      style:width={`${(repo.observed_count_changes / maxSignal) * 100}%`}
                    ></div>
                  </div>
                  <strong>{repo.observed_count_changes}</strong>
                </div>{/each}
            </div>
          {:else}<div class="quiet-state">
              <span aria-hidden="true">∿</span>
              <p>
                {analysis
                  ? 'No file-count changes observed yet.'
                  : loading
                    ? 'Reading your saved history…'
                    : 'History analysis is not available.'}
              </p>
              <small
                >{analysis
                  ? 'Save more snapshots as you work to see changes here.'
                  : 'Analysis will appear when the API can read your snapshots.'}</small
              >
            </div>{/if}
          <p class="panel-footnote">
            Changes between saved observations. Equal file counts can still contain different edits.
          </p>
        </section>
        <SummaryPanel
          summaryState={aiState}
          error={aiError}
          {generating}
          disabled={!canManage || loading || publishing || !snapshot}
          onGenerate={generate}
        />
      </div>

      <section class="panel history-panel" id="history">
        <div class="panel-heading">
          <div>
            <span class="eyebrow">FOLLOW THE EVIDENCE</span>
            <h2>Saved history</h2>
          </div>
          <span class="label">{analysis?.snapshot_count ?? '—'} snapshots</span>
        </div>
        <p>Analysis covers {date(analysis?.period_start)} through {date(analysis?.period_end)}.</p>
        <details>
          <summary>View source snapshot files</summary>
          <ul>
            {#each analysis?.sources ?? [] as source}<li><code>{source}</code></li>{/each}
          </ul>
          {#if !analysis?.sources.length}<p>No source snapshots available.</p>{/if}
        </details>
      </section>
      <footer>
        <span>ASafariM Observatory <span class="footer-separator">/</span> Dashboard v0.8.1</span
        ><span
          >Saved data · {refreshed
            ? `View refreshed ${refreshed.toLocaleTimeString()}`
            : 'Waiting for API'}<span class="footer-separator">/</span> Refresh reads saved history; it
          does not run a new scan.</span
        >
      </footer>
    </div>
  </main>
</div>
