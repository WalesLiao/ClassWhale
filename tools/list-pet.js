/**
 * 列出本项目自己的窗口（按进程 ID 过滤，排除同名资源管理器窗口）。
 */

const { execFileSync } = require('node:child_process');

const ps = `
Add-Type @'
using System;
using System.Text;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public class PetWin2 {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

  public struct RECT { public int L, T, R, B; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);

  public static string Dump() {
    var pids = new HashSet<uint>();
    foreach (var p in Process.GetProcessesByName("electron")) pids.Add((uint)p.Id);

    var sb = new StringBuilder();
    EnumWindows((h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains(pid)) return true;

      var b = new StringBuilder(256);
      GetWindowTextW(h, b, 256);
      if (!b.ToString().Contains("ClassWhale")) return true;

      RECT r;
      GetWindowRect(h, out r);
      sb.AppendLine("  " + (r.R - r.L) + "x" + (r.B - r.T) + " @" + r.L + "," + r.T + " vis=" + IsWindowVisible(h));
      return true;
    }, IntPtr.Zero);

    return sb.ToString();
  }
}
'@
[PetWin2]::Dump()
`;

try {
  const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], {
    encoding: 'utf8',
    timeout: 20000,
  });
  console.log(out.trim() || '(没有窗口)');
} catch (error) {
  console.error('失败:', error.message);
  process.exit(1);
}
