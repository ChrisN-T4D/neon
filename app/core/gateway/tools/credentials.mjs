
export function register({ credentials, add }) {
  // ---- credentials (gateway/credentials.mjs): the assistant names a credential, the shell injects the secret into ONE allow-listed command or API call.
  // The secret walls above are unchanged; this is a second door that never shows the value. Reads of the registry run directly; every change asks the user.
  if (credentials) {
    add('list_credentials', 'List the service credentials you can USE through run_command (`credential` parameter): their names, what they are for, the folder they run in, and exactly which commands they allow. You never see a secret value, only names.', {}, [], async (_a, caller) => {
      const { items, problems } = credentials.list(caller.class);
      const text = items.length ? items.map((c) => `${c.name} (${c.kind})${c.description ? ` - ${c.description}` : ''}\n  ${c.device ? `device: ${c.device}; ` : ''}${c.folder ? `folder: ${c.folder}\n  ` : ''}${c.commands.map((x) => `- ${x}`).join('\n  ')}`).join('\n\n') : 'No credentials are set up for this mode.';
      return { text: `${text}${problems.length ? `\n\nSetup problems (tell the user): ${problems.join('; ')}` : ''}` };
    });
  }

}
