// The machine Neon's repos and build jobs live on (the "host"). Each install says what its own is in .env (see .env.example);
// the defaults are placeholders. The home folder is only used when the host device has not reported its own.
export const HOST_DEVICE = process.env.NEON_PIPELINE_DEVICE || 'host'; // the name the host's Neon node is paired under
export const HOST_HOME = process.env.NEON_HOST_HOME || '/home/owner';
export const HOST_REPO = process.env.NEON_HOST_REPO || `${HOST_HOME}/neon`; // Neon's own checkout on the host
