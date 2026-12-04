// Guides for the add-ons that connect Neon to something outside it. Shown on the add-on's card in Settings > Add-ons:
//   what it is -> 1. Get it (I need one / I already have one) -> 2. Connect (values, tokens) -> 3. Test.
// Plain data on purpose: the page renders it, and a test checks every link and every token name. A step is a string, or { text, code } (the code gets a Copy button).
// Tokens are only ever WRITTEN here (Settings > Tokens keeps them; assistants use them through the credential broker and never read them).

export const GUIDES = Object.freeze({
  homeAssistant: {
    what: 'Home Assistant is the open-source hub that runs a smart home. Neon can read your to-dos and calendar and, when you allow it, switch lights, media and climate.',
    get: {
      need: { title: 'I do not have Home Assistant yet', steps: [
        'Home Assistant runs on a small always-on computer: a Raspberry Pi, a mini PC or a NAS. Pick the install for your hardware and follow it.',
        'When it is running, open its address in a browser (usually http://homeassistant.local:8123) and create your account.',
      ], links: [{ label: 'Install Home Assistant', url: 'https://www.home-assistant.io/installation/' }] },
      have: { title: 'I already have it', steps: ['Use the address you open it at in a browser. A local address like http://192.168.1.20:8123 is fine; Neon only needs to reach it.'] },
    },
    connect: { steps: [
      'Enter the address below and save.',
      'In Home Assistant open your profile (your name, bottom left), then the Security tab, then Long-lived access tokens, then Create token. Name it Neon and copy it: Home Assistant shows it only once.',
      'Paste the token below and save it. Neon keeps it locked away; assistants use it but never see it.',
      'Press Test connection.',
    ], links: [{ label: 'About access tokens', url: 'https://www.home-assistant.io/docs/authentication/' }] },
    tokens: [{ name: 'homeassistant', label: 'Long-lived access token' }],
  },

  nextcloud: {
    what: 'Nextcloud is a self-hosted place for your files and calendar. Neon can list and read files; each text-file write requires your approval.',
    get: {
      need: { title: 'I do not have Nextcloud yet', steps: [
        'Run your own Nextcloud, or sign up with a provider that hosts one for you.',
        'Create your account and open the Files app once so you can see it works.',
      ], links: [{ label: 'Install Nextcloud', url: 'https://nextcloud.com/install/' }, { label: 'Hosting providers', url: 'https://nextcloud.com/providers/' }] },
      have: { title: 'I already have it', steps: ['You need the address you sign in at, and a user name.'] },
    },
    connect: { steps: [
      'In Nextcloud open Files, then Settings (bottom left). The WebDAV address is shown there: copy it. It looks like https://cloud.example.com/remote.php/dav/files/you/ . Paste it below with your user name, and save.',
      'Make an app password so Neon never sees your real one: your avatar, Personal settings, Security, Devices and sessions, "Create new app password", name it Neon, and copy it.',
      'Paste the app password below and save it.',
      'Press Test connection.',
    ], links: [] },
    tokens: [{ name: 'nextcloud', label: 'App password' }],
  },

  railway: {
    what: 'Railway hosts apps and databases. Neon can look at your projects and services. Reading runs directly; any change asks you first.',
    get: {
      need: { title: 'I do not have a Railway account yet', steps: [
        'Sign up at railway.com (a GitHub sign-in is the quickest) and create a project, or deploy something into one.',
      ], links: [{ label: 'Railway', url: 'https://railway.com' }] },
      have: { title: 'I already have an account', steps: ['That is all you need: a token for it, next.'] },
    },
    connect: { steps: [
      'In Railway open Account settings, then Tokens, and create a token named Neon. An account or workspace token lets Neon see all your projects; a project token only sees one.',
      'Paste the token below and save it.',
      'Press Connect. Neon sets up the "railway-api" credential for you (a pointer to that token, never the token itself).',
      'Press Test connection.',
    ], links: [{ label: 'Railway API tokens', url: 'https://docs.railway.com/guides/public-api' }] },
    tokens: [{ name: 'railway', label: 'Railway token' }],
  },

  cad: {
    what: 'CAD lets Neon design 3D-printable parts. It writes a CadQuery script, builds it on one of your Windows PCs, and checks the result (validity, size, holes, STL and STEP files).',
    get: {
      need: { title: 'I need to set up the PC', steps: [
        'Pair the Windows PC in Settings > Devices: make a code, then run the one-line installer on the PC.',
        'On the PC install Python 3.12 (tick "Add python.exe to PATH").',
        'Make a folder for CAD, for example C:\\Users\\you\\cad. Copy cadtool.py and the parts folder into it (they are in this install, under modules/cad/pc).',
        { text: 'In that folder, make a virtual environment:', code: 'py -3.12 -m venv .venv' },
        { text: 'Then install CadQuery into it:', code: '.venv\\Scripts\\python -m pip install cadquery ocp_vscode' },
      ], links: [{ label: 'Python for Windows', url: 'https://www.python.org/downloads/' }] },
      have: { title: 'The PC is already set up', steps: ['You need its name in Settings > Devices and the folder that holds .venv, cadtool.py and parts.'] },
    },
    connect: { steps: [
      'Choose the PC and type the folder you made (like C:\\Users\\you\\cad), then save.',
      'Press Test connection. Neon checks that the PC is online and that CadQuery imports.',
    ], links: [] },
    tokens: [],
    pair: true,
  },

  moneyMatters: {
    what: 'Money Matters is an open-source personal finance app (accounts, budgets, bank sync). It opens in its own tab, and Neon gets tools to read it.',
    runs: 'container',
    get: {
      need: { title: 'Run it with Neon', steps: [
        'Neon can run Money Matters from its official images, with its own database. There is no account to make elsewhere: you create yours inside Money Matters the first time you open its tab.',
        'This needs the Money Matters containers to be part of this installation (if the button below is greyed out, the reason is shown under it).',
      ], links: [{ label: 'The Money Matters project', url: 'https://github.com/letehaha/moneymatter' }] },
      have: { title: 'I already run it', steps: ['Enter the address you open Money Matters at, like https://money.example.com . Neon frames it in a tab, so it must allow being framed by Neon (the bundled one is set up for that).'] },
    },
    connect: { steps: [
      'Open the Money Matters tab and create your account (or sign in).',
      'Let Neon use it: press "Sign Neon in to Money Matters" below. A new tab opens: sign in to Money Matters there and approve. Neon restarts by itself when it is done. This is done once.',
      'Press Test connection.',
    ], commands: [{ text: 'No browser on this screen? From a terminal on the Neon machine instead (it asks you to paste the address you land on):', code: './neon login moneymatters' }], links: [], signin: true },
    tokens: [],
  },

  gmail: {
    what: 'Email connects Neon to your Gmail accounts so it can find receipts, order confirmations and bills and match them to your money. Reading is on from the start. Organizing (labels, archive, trash) and sending are switches for each account, off until you turn them on, and every use of them shows you an approval card first. Nothing can delete a message for good.',
    get: {
      need: { title: 'Make Neon a Google login (about 10 minutes, once)', steps: [
        'Open the Google Cloud console (the link below) and sign in with any Google account. At the top, open the project picker, press New project, name it Neon and press Create.',
        'Turn on the Gmail API: open APIs and Services, then Library, search for Gmail API and press Enable. If you also see a "Gmail MCP API", you do not need it.',
        'Open Google Auth Platform and press Get started. App name: Neon. Support email and contact email: your own address. Audience: External. Agree and press Create.',
        'Under Data Access press Add or Remove Scopes. Under "Manually add scopes" paste the two addresses below (one per line), press Add to table, then Update, then Save.',
        { text: 'First permission (read, label, archive and trash):', code: 'https://www.googleapis.com/auth/gmail.modify' },
        { text: 'Second permission (send):', code: 'https://www.googleapis.com/auth/gmail.send' },
        'Under Audience press Publish app and confirm. Do not skip this: in Testing mode Google ends the login after 7 days. Google calls the app unverified. That is expected for a private app only you use: when you connect an account, press Advanced and then Go to Neon.',
        'Under Clients press Create client: application type Web application, name Neon. Under Authorized redirect URIs press Add URI and paste the address shown just below these steps, exactly as written. Press Create, then copy the Client ID and the Client secret.',
      ], links: [{ label: 'Google Cloud console', url: 'https://console.cloud.google.com/' }] },
      have: { title: 'I already have a Google client for Neon', steps: ['Use its Client ID and Client secret, and add the redirect address shown just below to its Authorized redirect URIs.'] },
    },
    connect: { steps: [
      'Paste the Client ID and the Client secret below and save them. Neon keeps them locked away; assistants never see them.',
      'Press "Connect a Gmail account", give it a name (like Personal), and approve at Google. Leave every box ticked: they are what lets you switch on organizing and sending later. Do this once for each account.',
      'Press Test connection.',
    ], links: [], email: true },
    tokens: [{ name: 'google-client-id', label: 'Google client ID' }, { name: 'google-client-secret', label: 'Google client secret' }],
  },

  memory: {
    what: 'Memory is a vault of notes that Neon and its assistants keep, one fact per file, in git. Every engine can search it; assistants propose notes and you keep or drop each one. It is what lets Neon remember you from one conversation to the next.',
    runs: 'container',
    get: {
      need: { title: 'Build a new vault with Neon', steps: [
        'Neon builds two containers: memq, which keeps the notes in a git repository and takes proposals, and qmd, which searches them. It makes the two tokens they use to talk to Neon and connects everything. Nothing leaves your machine.',
        'When it is built, Settings > Memory has "Add to memory": tell Neon about yourself or point it at notes you already have, and Neon sets up the structure and files them for you.',
        'The first search downloads about 2 GB of search models, so the first index takes a few minutes.',
      ], links: [] },
      have: { title: 'I already have a vault', steps: ['Use this if you already run memq and qmd with a vault organised the way Neon expects. Enter their two addresses, and save their two tokens below.'] },
    },
    connect: { steps: [
      'To build one: press "Run Memory with Neon". To use yours: enter its two addresses, save the tokens, and press "Connect to my Memory".',
      'Neon restarts by itself when it is done. Then press Test connection.',
      'Open Settings > Memory and use "Add to memory" to give it something to remember.',
    ], links: [] },
    tokens: [
      { name: 'memory-mcp', label: 'memq token (for assistants to propose notes)', existingOnly: true },
      { name: 'memory-curator', label: 'memq curator token (for Neon to review notes)', existingOnly: true },
    ],
    after: { tab: 'memory', label: 'Open Settings > Memory' },
  },

  writing: {
    what: 'Writing is the document workbench: your Word documents open inside Neon, an assistant can read, comment on and suggest changes in the one you have open, and Grading (rubric grading of papers on the private model) is part of it. Student material is only ever read by the private local model.',
    runs: 'container',
    get: {
      need: { title: 'Run a new workbench with Neon', steps: [
        'Neon starts a workbench container of its own, with its own empty set of documents. It needs the Compose files that define it (a standard install has them).',
        'Use this if you do not already run a workbench. Nothing from an existing one is copied.',
      ], links: [] },
      have: { title: 'I already run a workbench', steps: [
        'Use this if you already run the workbench. Enter its address as Neon reaches it, and save the token Neon uses to sign in to it (the shell credential, named like ui-you-shell).',
        'The workbench accepts the assistants\' document delegation only from the machine it runs on. If Neon runs in a container, reach it through a private relay (docs/SIDE-RELAY.md) and enter the relay\'s address here.',
      ], links: [] },
    },
    connect: { steps: [
      'To use yours: enter its address, save its token below, and press "Connect to my Writing".',
      'Neon restarts by itself when it is done. Then press Test connection: it asks the workbench for its document tools.',
      'Grading is its own switch in this list; it needs Writing and uses the same workbench.',
    ], links: [] },
    tokens: [
      { name: 'writing-workbench', label: 'Workbench token (the shell credential)', existingOnly: true },
    ],
  },

  phone: {
    what: 'The phone app makes your Android phone one of Neon\'s devices: Neon can notify you, speak, ring the phone and read what you allow; approval cards arrive as notifications.',
    runs: 'container',
    apk: true,
    pair: true,
    get: {
      need: { title: 'Run the phone gateway with Neon', steps: [
        'The phone talks to a small service called the phone gateway, which pairs the phone with a one-time code and enforces what it may do.',
        'This needs the phone-gateway container to be part of this installation (if the button below is greyed out, the reason is shown under it). The phone must be able to reach it: your home network, or a VPN such as Tailscale.',
      ], links: [] },
      have: { title: 'I already run a phone gateway', steps: ['Enter its address, and its three tokens (they are in its configuration).'] },
    },
    connect: { steps: [
      'Install the Neon phone app on the phone (the download is above).',
      'In Settings > Devices make a phone code. In the app open Pair and enter the gateway address and the code within 5 minutes.',
      'Press Test connection.',
    ], links: [] },
    tokens: [
      { name: 'phone-neon', label: 'Gateway tool token', existingOnly: true },
      { name: 'phone-ask', label: 'Phone question token', existingOnly: true },
      { name: 'phone-admin', label: 'Gateway admin token', existingOnly: true },
    ],
  },
});

// The side-loading steps for the Android app. Shown with the download on the Phone card.
export const SIDELOAD = Object.freeze([
  'Get the file onto the phone. Either open the download link on the phone itself (copy it and send it to yourself, for example in a message or an email), or download it here and move it over by cable or a cloud folder.',
  'Open the file on the phone. Android asks whether to let that app (your browser or Files) install other apps: allow it. You can turn this off again afterwards.',
  'Choose Install. If Play Protect says the app is unknown, choose "Install anyway": this app is built from your own Neon, not from Google Play.',
  'Open the app. Pairing it is the last step below.',
]);
