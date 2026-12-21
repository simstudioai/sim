using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32;

/// <summary>
/// Answers the questions Sim Desktop has to ask Windows that Node cannot, each in well under the
/// time PowerShell takes to start. Written for the C# 5 compiler every Windows ships, so building it
/// needs no toolchain (scripts/build-native.ts).
/// </summary>
static class WindowsHelper
{
    const uint SnapshotProcesses = 0x2;
    const uint QueryLimitedInformation = 0x1000;
    static readonly IntPtr InvalidHandle = new IntPtr(-1);
    static readonly DateTime UnixEpoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "processes") return PrintProcesses();
        if (args.Length == 3 && args[0] == "policy") return PrintPolicy(args[1], args[2]);
        Console.Error.WriteLine("Usage: SimHelper processes | policy <domain> <name>");
        return 2;
    }

    /// <summary>
    /// One "pid parentPid createdAtEpochMs" line per process. A process this user may not query is
    /// left out: it is not one Sim could end.
    /// </summary>
    static int PrintProcesses()
    {
        IntPtr snapshot = CreateToolhelp32Snapshot(SnapshotProcesses, 0);
        if (snapshot == InvalidHandle) throw new Win32Exception();
        ProcessEntry entry = new ProcessEntry();
        entry.Size = (uint)Marshal.SizeOf(typeof(ProcessEntry));
        for (bool found = Process32First(snapshot, ref entry); found; found = Process32Next(snapshot, ref entry))
        {
            IntPtr process = OpenProcess(QueryLimitedInformation, false, entry.ProcessId);
            if (process == IntPtr.Zero) continue;
            long created, exited, kernel, user;
            if (GetProcessTimes(process, out created, out exited, out kernel, out user))
            {
                long createdAt = (long)Math.Floor((DateTime.FromFileTimeUtc(created) - UnixEpoch).TotalMilliseconds);
                Console.WriteLine("{0} {1} {2}", entry.ProcessId, entry.ParentProcessId, createdAt);
            }
            CloseHandle(process);
        }
        return 0;
    }

    /// <summary>
    /// "true" or "false" for a DWORD of 1 or 0 under Software\Policies\domain, where only an
    /// administrator can write, and nothing when it is unset. The machine's value wins over the user's.
    /// </summary>
    static int PrintPolicy(string domain, string name)
    {
        foreach (RegistryKey hive in new[] { Registry.LocalMachine, Registry.CurrentUser })
        {
            using (RegistryKey key = hive.OpenSubKey("Software\\Policies\\" + domain))
            {
                object value = key == null ? null : key.GetValue(name);
                if (!(value is int) || ((int)value != 0 && (int)value != 1)) continue;
                Console.WriteLine((int)value == 1 ? "true" : "false");
                return 0;
            }
        }
        return 0;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcessEntry
    {
        public uint Size;
        public uint Usage;
        public uint ProcessId;
        public IntPtr DefaultHeapId;
        public uint ModuleId;
        public uint Threads;
        public uint ParentProcessId;
        public int BasePriority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string ExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")]
    static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")]
    static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);
}
