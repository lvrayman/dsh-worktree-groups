---
status: accepted
---

# Use an Inline Remote Session View Backed by `dshRemoteClient` Instead of Switching Global DSH Mode

DSH's native conversation UI (`uiWorkspace.openSession`) binds to a single active Typert gateway connection, so `ds-harness-remote`'s standard Remote panel must switch the entire DSH application to the remote host. To let users browse and interact with a pinned Remote Host (e.g. `Remote-MBP14`) without disrupting local DSH sessions, we render a dedicated inline **Remote Session View** (`main.panel` slot) backed by `ds-harness-remote`'s host-side `dshRemoteClient` background connection, and provide a one-click escape hatch to switch into full `ds-harness-remote` mode whenever native approvals, remote terminals, or file previews are needed.

## Considered Options

- **Inline Remote Session View + full-mode escape hatch (chosen)**: Preserves local DSH state during routine remote reading, messaging, session creation, and interruption, while delegating native approvals and rich workspace tools to full Remote mode on demand.
- **Inline-only with no full-mode switch**: Leaves users stuck when a remote session blocks on native approval or user-question prompts.
- **Sidebar browse-only + switch full DSH on session click**: Defeats the primary goal of not switching the entire DSH window during normal remote interaction.

## Consequences

- `dsh-worktree-groups` must maintain a host-side HTTP proxy layer over `ds-harness-remote`'s `dshRemoteClient` service and a lightweight React conversation panel in `main.panel`.
- While DSH is already switched into full `ds-harness-remote` mode, pinned `Remote Host Section` entries are hidden to avoid duplicating the remote host's workspaces in the sidebar.
