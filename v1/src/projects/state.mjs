import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

function git(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      timeout: 3000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

export function getGitState(repoPath) {
  if (!repoPath || !fs.existsSync(repoPath)) {
    return { exists: false, isGit: false, branch: null, dirtyCount: 0, dirtyFiles: [], lastCommit: null };
  }
  const isGit = git(repoPath, ['rev-parse', '--is-inside-work-tree']) === 'true';
  if (!isGit) {
    return { exists: true, isGit: false, branch: null, dirtyCount: 0, dirtyFiles: [], lastCommit: null };
  }
  const branch = git(repoPath, ['branch', '--show-current']) || 'HEAD';
  const statusRaw = git(repoPath, ['status', '--short']);
  const dirtyFiles = statusRaw ? statusRaw.split('\n').filter(Boolean) : [];
  const lastCommit = git(repoPath, ['log', '-1', '--format=%h %s (%cr)']);
  const neonBranches = git(repoPath, ['branch', '--list', 'neon/*'])
    .split('\n')
    .map((b) => b.replace(/^\*?\s*/, '').trim())
    .filter(Boolean);

  return {
    exists: true,
    isGit: true,
    branch,
    dirtyCount: dirtyFiles.length,
    dirtyFiles: dirtyFiles.slice(0, 25),
    lastCommit,
    neonBranches,
  };
}

export function formatProjectStatePrompt(project, gitState, recentJobs = []) {
  if (!project) return '';
  const lines = [
    `Project: ${project.name} (${project.id})`,
    `Canonical repo: ${project.path}`,
    `Git: branch=${gitState.branch || 'none'} | dirty=${gitState.dirtyCount} | last=${gitState.lastCommit || 'n/a'}`,
    `Project MCPs: ${project.mcps?.length ? project.mcps.join(', ') : 'none'}`,
  ];
  if (project.previewUrl) lines.push(`Preview URL: ${project.previewUrl}`);
  if (gitState.neonBranches?.length) lines.push(`Active neon branches: ${gitState.neonBranches.join(', ')}`);
  if (recentJobs.length) {
    lines.push('Recent jobs:');
    for (const j of recentJobs.slice(0, 3)) {
      lines.push(`- [${j.status}] ${j.title} (branch: ${j.branch}, engine: ${j.engineId})`);
    }
  }
  return lines.join('\n');
}
