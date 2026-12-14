using System.Globalization;
using System.IO.Ports;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Text;

namespace FillingBridge
{
    public static class Program
    {
        public static string Version =
            (Assembly.GetExecutingAssembly().GetName().Version ?? new Version(1, 0, 0)).ToString(3);

        public static string Dir, ConfigPath;
        public static int HttpPort = 8093;
        public static volatile BridgeConfig Cfg = new BridgeConfig();
        public static volatile Reader Reader;
        public static volatile FillTracker Tracker;
        public static bool DemoMode;
        public static string DemoReason = "";
        static readonly object reloadLock = new object();
        static volatile bool clearScreen;
        static readonly List<string> log = new List<string>();
        static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

        public static void Log(string s)
        {
            lock (log) { log.Add(DateTime.Now.ToString("dd/MM HH:mm", Inv) + "  " + s); while (log.Count > 6) log.RemoveAt(0); }
        }

        public static string[] ComPorts() { try { return SerialPort.GetPortNames(); } catch { return new string[0]; } }

        /// <summary>Settings as saved by the user, or null when nothing is saved yet.</summary>
        public static BridgeConfig SavedConfig()
        {
            try { return File.Exists(ConfigPath) ? BridgeConfig.Load(ConfigPath) : null; } catch { return null; }
        }

        /// <summary>(Re)start reading with the saved settings. Safe to call while running.</summary>
        public static string Reload(bool forceDemo)
        {
            lock (reloadLock)
            {
                string reason = "";
                BridgeConfig cfg;
                if (!File.Exists(ConfigPath)) { cfg = new BridgeConfig { Type = "demo" }; reason = "no connection set up yet"; }
                else
                {
                    try { cfg = BridgeConfig.Load(ConfigPath); }
                    catch (Exception e) { cfg = new BridgeConfig { Type = "demo" }; reason = "filling.json has a mistake: " + e.Message; }
                }
                if (forceDemo) reason = "started with --demo";
                else if (string.Equals(cfg.Type, "demo", StringComparison.OrdinalIgnoreCase) && reason == "") reason = "Demo selected in Settings";
                else if (string.Equals(cfg.Type, "tcp", StringComparison.OrdinalIgnoreCase) && string.IsNullOrWhiteSpace(cfg.Host)) reason = "no scale IP address set yet";
                else if (string.Equals(cfg.Type, "serial", StringComparison.OrdinalIgnoreCase) && !ComPorts().Contains(cfg.ComPort ?? "", StringComparer.OrdinalIgnoreCase))
                    reason = (cfg.ComPort ?? "COM port") + " not found on this PC";
                bool demo = reason != "";

                var old = Reader;
                if (old != null) { old.Stop(); old.Join(3000); }

                // Demo keeps its own made-up history so it never mixes with the real records.
                string data = Path.Combine(Dir, demo ? "data-demo" : "data");
                if (demo) FillTracker.SeedDemo(data, cfg);
                var tr = Tracker != null && Tracker.DataDir == data ? Tracker : new FillTracker(data, cfg);
                tr.SetConfig(cfg);

                Cfg = cfg;
                Tracker = tr;
                DemoMode = demo;
                DemoReason = reason;
                var rd = new Reader(cfg, tr, demo);
                Reader = rd;
                rd.Start();
                clearScreen = true;
                return demo ? "Running in demo mode (" + reason + ")" : "Connecting to the indicator with the new settings";
            }
        }

        public static int Main(string[] args)
        {
            try { Console.Title = "Filling Station " + Version; Console.OutputEncoding = Encoding.UTF8; } catch { }
            Dir = AppContext.BaseDirectory;
            ConfigPath = Path.Combine(Dir, "filling.json");
            bool demo = args.Any(a => a.Equals("--demo", StringComparison.OrdinalIgnoreCase));

            var saved = SavedConfig();
            if (saved != null && saved.HttpPort > 0) HttpPort = saved.HttpPort;

            Updater.CleanupOld();
            Admin.Load(Dir);

            var web = new WebServer(HttpPort);
            try { web.Start(); }
            catch (Exception e)
            {
                Console.WriteLine("Cannot open port " + HttpPort + ": " + e.Message);
                Console.WriteLine("Is the Filling Station program already running? Press any key to close.");
                try { Console.ReadKey(true); } catch { }
                return 1;
            }
            Reload(demo);
            Updater.BeforeRestart = () => { var r = Reader; r?.Stop(); r?.Join(3000); web.Stop(); Thread.Sleep(300); };
            AppDomain.CurrentDomain.ProcessExit += (s, e) => { try { Reader?.Stop(); Reader?.Join(2000); } catch { } };

            if (!args.Any(a => a.Equals("--no-browser", StringComparison.OrdinalIgnoreCase)))
            {
                try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("http://localhost:" + HttpPort + "/") { UseShellExecute = true }); }
                catch { }
            }

            try { Console.Clear(); Console.CursorVisible = false; } catch { }
            while (true)
            {
                if (clearScreen) { clearScreen = false; try { Console.Clear(); } catch { } }
                Draw(web);
                Thread.Sleep(500);
                try
                {
                    if (Console.KeyAvailable)
                    {
                        var k = Console.ReadKey(true).Key;
                        if (k == ConsoleKey.Q) break;
                        if (k == ConsoleKey.U) Updater.Start();
                    }
                }
                catch { }
            }
            Reader?.Stop(); Reader?.Join(3000);
            return 0;
        }

        static List<string> ipCache; static DateTime ipTime;
        static List<string> LocalIps()
        {
            var list = new List<string>();
            try
            {
                foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up || ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (var ua in ni.GetIPProperties().UnicastAddresses)
                        if (ua.Address.AddressFamily == AddressFamily.InterNetwork && !ua.Address.ToString().StartsWith("169.254"))
                            list.Add(ua.Address.ToString());
                }
            }
            catch { }
            return list.Distinct().ToList();
        }

        static void Draw(WebServer web)
        {
            if (ipCache == null || (DateTime.UtcNow - ipTime).TotalSeconds > 30) { ipCache = LocalIps(); ipTime = DateTime.UtcNow; }
            var sb = new StringBuilder();
            int width = 78;
            try { width = Math.Max(60, Console.WindowWidth - 1); } catch { }
            Action<string> L = s => sb.AppendLine((s ?? "").Length > width ? s.Substring(0, width) : (s ?? "").PadRight(width));
            var cfg = Cfg; var rd = Reader; var tr = Tracker;

            L(cfg.Name + "  " + Version + "   (read only - nothing is changed on the ZM510)");
            L(new string('=', Math.Min(width, 78)));
            if (DemoMode) { L("DEMO MODE - simulated weight (" + DemoReason + ")."); L("Real indicator: open Settings in the screen in your browser."); L(""); }
            L("Screen on this PC:  http://localhost:" + HttpPort);
            L("Phones (same network):");
            foreach (var ip in ipCache) L("   http://" + ip + ":" + HttpPort);
            if (ipCache.Count == 0) L("   (no network found)");
            L("");
            if (rd != null)
            {
                var lv = rd.Live;
                lock (lv)
                {
                    L("Connection: " + rd.Describe() + (lv.Online ? "   OK" : lv.Connected ? "   CONNECTED, NO WEIGHT" : "   NOT CONNECTED"));
                    if (!lv.Online && lv.Error != "") L("   " + lv.Error);
                    L("Weight: " + F(lv.Weight, lv.Dp, lv.Unit) + (lv.Mode == "N" ? " net" : lv.Mode == "G" ? " gross" : "") + (lv.Motion == true ? "   motion" : ""));
                    L("Lines in: " + lv.Lines + "   weights: " + lv.Weights + "   not understood: " + lv.BadLines + (lv.Asking ? "   (asking SMA W)" : ""));
                }
            }
            if (tr != null)
            {
                var job = tr.GetJob();
                L("Filling: " + (job.Container == "210" ? "210 L drums" : "20 L pails") + (job.Product != "" ? "   product " + job.Product : "") + (job.Batch != "" ? "   batch " + job.Batch : ""));
                var sum = tr.Summary(DateTime.Now.Date, DateTime.Now.Date);
                L("Today: " + sum["20"].Count + " pails (" + sum["20"].Net.ToString("N1", Inv) + " kg)   " + sum["210"].Count + " drums (" + sum["210"].Net.ToString("N1", Inv) + " kg)");
            }
            L("");
            L("Last fills:");
            lock (log) { if (log.Count == 0) L("   (none since the program started)"); foreach (var x in log) L("   " + x); }
            L("");
            L("Requests from screens: " + web.Requests);
            if (Updater.Status != "") L("Update: " + Updater.Status);
            L("Press U to update, Q to stop.  Keep this window open - fills are only recorded while it runs.");
            for (int i = 0; i < 3; i++) L("");
            try { Console.SetCursorPosition(0, 0); } catch { }
            Console.Write(sb.ToString());
        }

        static string F(double? v, int dp, string unit)
        {
            if (!v.HasValue) return "-";
            return v.Value.ToString("N" + dp, Inv) + (unit == "" ? "" : " " + unit);
        }
    }
}
