# The safety guard for desktop control. While Neon drives the PC this shows a red border around every screen with a banner, and listens for a
# stop hotkey (Ctrl+Alt+Esc or Ctrl+Alt+Pause). It is click-through, so it never blocks what is underneath. The node refuses to operate the
# desktop unless this is running, and refuses again after you stop it.
# Output: "READY" when the border is up, then "STOP" (exit code 99) if you pressed the hotkey, or "DONE" (exit 0) when it times out or is closed.
param([int]$Seconds = 300, [string]$Label = 'Neon is driving this PC')
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System; using System.Drawing; using System.Windows.Forms; using System.Runtime.InteropServices;
public class NeonGuardForm : Form {
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mod, uint vk);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
  public bool Stopped = false; public string Banner;
  public NeonGuardForm(string label, Rectangle b) {
    Banner = label + "   |   stop: Ctrl+Alt+Esc";
    FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual;
    Bounds = b; BackColor = Color.Magenta; TransparencyKey = Color.Magenta; DoubleBuffered = true;
  }
  protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x80000 | 0x20 | 0x80 | 0x8000000 | 0x8; return p; } } // layered, click-through, tool window, no-activate, topmost
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override void OnPaint(PaintEventArgs e) {
    using (var pen = new Pen(Color.Red, 8)) { e.Graphics.DrawRectangle(pen, 4, 4, Width - 8, Height - 8); }
    using (var bar = new SolidBrush(Color.FromArgb(230, 200, 0, 0))) using (var f = new Font("Segoe UI", 11, FontStyle.Bold)) {
      var sz = e.Graphics.MeasureString(Banner, f); float x = (Width - sz.Width) / 2 - 12;
      e.Graphics.FillRectangle(bar, x, 0, sz.Width + 24, sz.Height + 10); e.Graphics.DrawString(Banner, f, Brushes.White, x + 12, 5);
    }
  }
  protected override void WndProc(ref Message m) { if (m.Msg == 0x0312) { Stopped = true; Close(); } base.WndProc(ref m); }
  protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); RegisterHotKey(Handle, 1, 0x0003, 0x1B); RegisterHotKey(Handle, 2, 0x0003, 0x13); } // Ctrl+Alt+Esc, Ctrl+Alt+Pause
  protected override void OnHandleDestroyed(EventArgs e) { UnregisterHotKey(Handle, 1); UnregisterHotKey(Handle, 2); base.OnHandleDestroyed(e); }
}
"@
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$form = New-Object NeonGuardForm($Label, $bounds)
$timer = New-Object System.Windows.Forms.Timer; $timer.Interval = [Math]::Max(5, $Seconds) * 1000; $timer.Add_Tick({ $form.Close() }); $timer.Start()
$form.Add_Shown({ [Console]::Out.WriteLine('READY'); [Console]::Out.Flush() })
[System.Windows.Forms.Application]::Run($form)
if ($form.Stopped) { Write-Output 'STOP'; exit 99 } else { Write-Output 'DONE'; exit 0 }
