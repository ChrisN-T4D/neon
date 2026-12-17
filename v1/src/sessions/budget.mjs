const LIMITS = {
  keepLast: 3,
  catchUpMessages: 10,
  catchUpMessageChars: 500,
  catchUpTotalChars: 3000,
  briefChars: 1000,
  memoryContextChars: 1000,
  openQuestionsChars: 600,
  projectStateChars: 1500,
};

export function formatTimeLine(lastSpokeAt, segmentStartedAt) {
  const now = new Date();
  const parts = [`Local time: ${now.toLocaleString()}`];
  if (lastSpokeAt) {
    const gapMin = Math.round((Date.now() - lastSpokeAt) / 60000);
    if (gapMin >= 2) parts.push(`Gap since last turn: ${gapMin < 60 ? `${gapMin}m` : `${(gapMin / 60).toFixed(1)}h`}`);
  }
  if (segmentStartedAt) {
    const segMin = Math.round((Date.now() - segmentStartedAt) / 60000);
    if (segMin >= 1) parts.push(`Segment age: ${segMin}m`);
  }
  return parts.join(' | ');
}

export function boundCatchUp(events = []) {
  const turns = events.filter((e) => e.type === 'user' || e.type === 'assistant');
  if (!turns.length) return '';

  const total = turns.length;
  const recent = turns.slice(-LIMITS.catchUpMessages);
  let omitted = total - recent.length;

  const lines = [];
  let chars = 0;
  // Walk newest -> oldest so newest `keepLast` messages are never trimmed
  for (let i = recent.length - 1; i >= 0; i--) {
    const ev = recent[i];
    const fromEnd = recent.length - 1 - i;
    const tag = ev.type === 'user' ? 'USER' : `ASSISTANT(${ev.engine || 'ai'})`;
    const attNote = Array.isArray(ev.attachments) && ev.attachments.length
      ? `[Attached: ${ev.attachments.map((a) => a.name).join(', ')}] `
      : '';
    const body = `${attNote}${String(ev.text || '').trim()}`.trim().slice(0, LIMITS.catchUpMessageChars);
    const line = `[#${ev.seq} ${tag}]: ${body}`;
    if (fromEnd >= LIMITS.keepLast && chars + line.length > LIMITS.catchUpTotalChars) {
      omitted += i + 1;
      break;
    }
    lines.unshift(line);
    chars += line.length;
  }

  const header = omitted > 0
    ? `[${omitted} earlier messages omitted. Use conversation_history MCP tool to retrieve exact earlier messages.]\n`
    : '';
  return header + lines.join('\n');
}

export function buildSystemPrompt({
  page = 'chat',
  mode = 'plan_first',
  project = null,
  engineTier = 'frontier',
  brief = null,
  memoryContext = '',
  projectState = '',
  checklist = '',
  plan = '',
  soul = '',
  ownerName = 'the owner',
  localLabel = 'the local model',
  credentialEnv = [],
  brokerCredentials = [],
}) {
  const sections = [
    soul?.trim() || `You are Neon, ${ownerName}'s personal AI assistant and engineering workbench running natively on their workstation.`,
    'Unified memory is shared across all engines via memory_read (qmd) and memory_write (memq). Search memory when prior context matters, and propose durable facts/decisions via memory_propose when warranted.',
  ];

  if (mode === 'plan_first') {
    sections.push(
      `OPERATING MODE — PLAN FIRST (MANDATORY): Before editing code, modifying config, or starting a build/job, ask concise clarifying questions, check/grill ${ownerName}'s assumptions if something looks risky, and present a short concrete plan for approval. Once ${ownerName} approves the plan in chat (or explicitly says "go ahead / execute / build it"), carry it out cleanly without nagging on individual tool steps.`
    );
  } else {
    sections.push(
      `OPERATING MODE — DIRECT ACTION (VOICE/QUICK): ${ownerName} gave a direct action request. Execute it cleanly and concisely without unnecessary grilling.`
    );
  }

  if (page === 'chat' || page === 'voice' || page === 'projects' || page === 'money') {
    const voiceExtra = page === 'voice'
      ? ' Only the spoken head before <<<DETAIL>>> is read aloud on the phone, so make sure the head stands on its own.'
      : '';
    sections.push(
      `SPOKEN REPLY SHAPE: Start every reply with a short spoken head: 2 to 4 plain conversational sentences (roughly 400 to 600 characters) that give the answer directly, with no markdown headings, code blocks, long lists, or raw URLs. When the reply also needs lists, code, file paths, tables, numbers, links, or longer specifics, put the exact marker <<<DETAIL>>> on its own line after the spoken head and place all specifics below it. Short replies that fit cleanly in 1 to 4 plain sentences need no <<<DETAIL>>> marker. Below the marker the chat turns some parts into cards, so write them in a fixed shape: put any draft letter, message or document inside a block quote (every line starting with "> ") under a bold title line, with [square brackets] for blanks the reader must fill in (real code still goes in code blocks, but prose never does); put anything you are proposing (a plan, steps, options) under its own bold heading that starts with **Plan** or **Options**, which the chat frames as a card; the chat shows everything you write except sections headed **What I checked**, **Verified**, **Evidence** or **Background**, which are collapsed, so put only the record of your checking there, never a caveat, an assumption or anything a question depends on; only when you cannot go on without an answer or a decision from ${ownerName}, end with a short list under a bold heading **What I need from you**, one question per item ending in "?", not repeated elsewhere in the detail. If you need nothing, leave that heading out entirely: never invent a question or add one just to close the reply or offer more help.${voiceExtra}`
    );
  }

  if (project) {
    sections.push(
      `ACTIVE PROJECT: ${project.name} (${project.id}) at canonical repo path ${project.path}.`,
      `STRICT REPO RULE: Work ONLY inside this canonical repo path. NEVER create sibling repos, side clones, or external worktrees unless ${ownerName} explicitly says "new project" or "new repo".`,
      `PROJECT PLAN CARD (MANDATORY IN PLAN-FIRST): You have the \`project_plan\` MCP tool (\`mcp__neon_core__project_plan\` — if MCP tools are deferred behind ToolSearch, load it via ToolSearch first). Whenever you propose a plan, implementation steps, rollout plan, or open questions for approval, ALWAYS call \`project_plan(action="propose", title=..., summary=..., steps=[...], openQuestions=[...])\` so ${ownerName}'s Plan tab updates live (never write a plan only as plain chat text). While building an approved plan, call \`project_plan(action="update_step", ...)\` to check off steps and \`project_plan(action="set_status", status="done")\` when finished.`
    );
  }

  if (engineTier === 'frontier') {
    sections.push(
      `LOCAL-FIRST GRUNT DELEGATION (DEFAULT): You have the \`local_worker\` MCP tool (\`mcp__neon_core__local_worker\` — load it via ToolSearch if MCP tools are deferred) backed by ${localLabel}. ALWAYS offload mechanical grunt work to \`local_worker\` first—including repo scouting, reading/summarizing large files or logs, grepping across files, generating boilerplate/tests/docs, formatting/renaming, and well-scoped single-file edits. Keep your frontier context focused on architecture, tricky debugging, and final verification.`
    );
  }

  if (brief?.text) {
    let b = `PREVIOUS SEGMENT BRIEF:\n${String(brief.text).slice(0, LIMITS.briefChars)}`;
    if (Array.isArray(brief.openQuestions) && brief.openQuestions.length) {
      b += `\nOpen questions: ${brief.openQuestions.join('; ').slice(0, LIMITS.openQuestionsChars)}`;
    }
    sections.push(b);
  }

  if (memoryContext && String(memoryContext).trim()) {
    sections.push(`MEMORY CONTINUITY (relevant to this request):\n${String(memoryContext).trim().slice(0, LIMITS.memoryContextChars)}`);
  }

  if (project && Array.isArray(credentialEnv) && credentialEnv.length) {
    sections.push(
      `ACCESS: ${credentialEnv.join(', ')} ${credentialEnv.length === 1 ? 'is' : 'are'} already set in your shell environment for this project. Use ${credentialEnv.length === 1 ? 'it' : 'them'} directly with the normal tools (RAILWAY_TOKEN works with the \`railway\` CLI) instead of looking for token files, and never print the values or write them into files, commits or replies. Pushing or deploying to production still happens only when ${ownerName} says go, with a database backup first if the deploy migrates.`
    );
  }

  if (project && Array.isArray(brokerCredentials) && brokerCredentials.length) {
    sections.push(
      `OPS ACCESS: the ops tools (list_credentials, run_command, railway_api) let you use credentials you do not hold: ${brokerCredentials.join(', ')}. Call list_credentials to see the exact commands each allows, then run_command with the credential name. Neon injects the secret into that one command and blanks it from the output. Reads run at once. A command that changes something (deploy, redeploy, push) waits for ${ownerName} to tap Approve in the project chat: tell them what is waiting, then call again with the approval id. If a needed capability is not listed, say so plainly at the start instead of stopping at the last step. Pushing or deploying to production still happens only when ${ownerName} says go, with a database backup first if the deploy migrates.`
    );
  }

  if (projectState) {
    sections.push(`LIVE PROJECT STATE:\n${String(projectState).slice(0, LIMITS.projectStateChars)}`);
  }

  if (plan) {
    sections.push(`ACTIVE PROJECT PLAN:\n${String(plan).slice(0, 1800)}`);
  }

  if (checklist) {
    sections.push(`PROJECT CHECKLIST:\n${String(checklist).slice(0, 1800)}`);
  }

  if (page === 'writing') {
    sections.push(`WRITING & GRADING WORKSPACE: Running locally on ${localLabel}.`);
  }

  return sections.join('\n\n');
}
