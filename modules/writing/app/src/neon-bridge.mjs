// Only Neon's own credential (WB_NEON_AGENT, ui-<owner>-shell) may delegate its caller class. Outside Docker it must also come from loopback;
// in Docker (WB_NEON_NETWORK=1) Neon calls from its own container on the compose network, and the token alone identifies it.
export function neonBridgeClass(req,who) {
  const name=process.env.WB_NEON_AGENT||'ui-owner-shell', local=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
  if(who!==name||(!local&&process.env.WB_NEON_NETWORK!=='1'))return null;
  const klass=req.headers?.['x-neon-agent-class'];
  return klass==='local'||klass==='cloud'?klass:null;
}
export function delegatedMayTouch(klass,path,isProtected) {
  return klass==='local'||(klass==='cloud'&&!isProtected(path));
}
