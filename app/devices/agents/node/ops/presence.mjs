import { spawn } from 'node:child_process';
import { WIN, CFG } from '../lib/base.mjs';

// ---- presence (Windows): how long since the owner last touched the keyboard or mouse, and the NAME of the program in front (never window titles).
let lastPresence = null;
function startPresence() {
  if (!WIN || CFG.presence === false) return;
  const ps = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Diagnostics; public class NI { [StructLayout(LayoutKind.Sequential)] struct LII { public uint cb; public uint t; } [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII p); [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); public static string Get() { var l = new LII(); l.cb = (uint)Marshal.SizeOf(l); GetLastInputInfo(ref l); uint idle = ((uint)Environment.TickCount - l.t) / 1000; string app = ""; try { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); app = Process.GetProcessById((int)pid).ProcessName; } catch {} return idle + "|" + app; } }'; while ($true) { [NI]::Get(); Start-Sleep 20 }`;
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  let buf = ''; p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); const m = /^(\d+)\|(.*)$/.exec(line); if (m) lastPresence = { idleSeconds: Number(m[1]), app: m[2].replace(/[^A-Za-z0-9._ -]/g, '').slice(0, 40), at: Date.now() }; } });
  p.on('close', () => { setTimeout(startPresence, 30000); });
}

export const getPresence = () => lastPresence;
export { startPresence };
