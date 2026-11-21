# Task source handoffs

A card description is not an access grant. Card agents do not inherit the chat assistant's host permissions, and provider adapters do not consistently support additional directory hooks.

An operator-owned file at ~/agentboard/task-access-grants.json (or AGENTBOARD_TASK_ACCESS_FILE) can authorize exact current source files for one task:

{
  "version": 1,
  "tasks": {
    "task-id": {
      "expiresAt": "2026-11-10T13:00:00Z",
      "instructions": "Explicit interface contract for this task.",
      "sources": [{
        "label": "related-app",
        "repoPath": "/absolute/canonical/git/repo",
        "files": ["src/example.ts"]
      }]
    }
  }
}

Before creating a model session, the Board validates every dependency and copies the selected current source into a fresh task-source-context-* directory inside the task workspace. This includes selected uncommitted files, which normal Git worktrees omit. A manifest records origins, hashes and expiry. The snapshot directory contains a Git ignore rule so ordinary git add -A will not stage it. Snapshots from prior attempts are retained with their original manifests; each retry gets fresh copies.

Source roots must exactly match registered Board projects; protected roots cannot be granted. Only exact source/document files are eligible. Hidden files, dependency/build trees, private/runtime data paths, symlinks, traversal, binaries and oversize inputs fail preflight. The format is server-owned configuration, not a task/API field; changing a title or description cannot create a grant. Editing this file is an operator action and should go through the normal approval path.

This is a source handoff, not a host filesystem permission mechanism. Provider sandbox modes and tool permissions are unchanged. Agents use the task-local source copies; they do not get permission to open original repos. For changes in a related repo, they return a patch against the supplied copy, labeled with the source repo. Applying that patch, merging, deploying and restarting services remain separate authorized actions.

The existing primary task worktree remains the main editable repository. Only the declared files are copied; whole home folders, credentials and runtime conversation stores are never handoff scope. Path/extension checks do not certify the contents of source files as free of sensitive information; operators must select appropriate source.

Missing dependencies stop the run before a model session starts and appear in the task error events. To revoke a grant, remove its task entry. Expiry prevents future handoffs; it does not delete already supplied copies or terminate an already running session.

File descriptors and identity checks reject observed source swaps during preflight. This is not a claim of complete filesystem isolation against a hostile process racing ancestor directories; provider/OS isolation remains the security boundary. Source grants are intended for explicitly approved project code, not untrusted host paths.
