// Fixed-host helper. No process handles, executable paths, arguments or tokens are opened.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal static class ProcessSnapshot
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry
    {
        public uint size, usage, pid;
        public UIntPtr heap;
        public uint module, threads, parent;
        public int priority;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
    }

    sealed class SnapshotHandle : SafeHandleZeroOrMinusOneIsInvalid
    {
        private SnapshotHandle() : base(true) {}
        protected override bool ReleaseHandle() { return CloseHandle(handle); }
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SnapshotHandle CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    static extern bool Process32FirstW(SnapshotHandle snapshot, ref Entry entry);
    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    static extern bool Process32NextW(SnapshotHandle snapshot, ref Entry entry);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static int Main()
    {
        try { WriteSnapshot(); return 0; }
        catch (Win32Exception e) { Console.Error.WriteLine("Process snapshot failed: " + e.NativeErrorCode); return 1; }
    }

    static void WriteSnapshot()
    {
        const uint TH32CS_SNAPPROCESS = 2;
        const int ERROR_NO_MORE_FILES = 18;
        using (var handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0))
        {
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            var entry = new Entry { size = (uint)Marshal.SizeOf(typeof(Entry)) };
            if (!Process32FirstW(handle, ref entry)) throw new Win32Exception(Marshal.GetLastWin32Error());
            var rows = new StringBuilder();
            do
            {
                rows.Append(entry.pid).Append('\t').Append(entry.parent).Append('\t').Append(entry.name).Append('\n');
            } while (Process32NextW(handle, ref entry));
            int error = Marshal.GetLastWin32Error();
            if (error != ERROR_NO_MORE_FILES) throw new Win32Exception(error);
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.Write(rows.ToString());
        }
    }
}
