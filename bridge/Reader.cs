using System.Globalization;
using System.IO.Ports;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace FillingBridge
{
    /// <summary>Latest reading from the ZM510.</summary>
    public class LiveState
    {
        public bool Online;            // weights are coming in
        public bool Connected;         // network socket / COM port is open
        public string Error = "";
        public DateTime LastOk = DateTime.MinValue;    // last weight (UTC)
        public DateTime LastData = DateTime.MinValue;  // last data of any kind (UTC)
        public DateTime ConnectedAt = DateTime.MinValue;
        public double? Weight;
        public string Unit = "kg";
        public string Mode = "";       // G gross, N net, "" not said
        public bool? Motion;           // only when the indicator says so
        public bool Over, Under, Err;
        public int Dp = 2;
        public long Weights, Lines, BadLines, Reconnects, Bytes, Asks, Tickets;
        public string LastLine = "";
        public bool Asking;            // sending the SMA weight request
    }

    public class RawLine
    {
        public string T { get; set; }
        public string Text { get; set; }
        /// <summary>weight | ticket | other | sent | info</summary>
        public string Kind { get; set; }
    }

    /// <summary>One weight understood from a line of text.</summary>
    public class Parsed
    {
        public double W;
        public string Unit = "kg";
        public string Mode = "";
        public bool? Motion;
        public bool Over, Under, Err;
        public int Dp;
    }

    /// <summary>A PRINT ticket from the accumulation app: Chan / Trans / Gross / Tare / Net.</summary>
    public class Ticket
    {
        public double? Gross, Tare, Net;
        public string Chan = "", Trans = "";
    }

    /// <summary>
    /// Reads the ZM510 over an Ethernet socket or a COM port. It listens for the weight the indicator sends,
    /// and if nothing comes it asks with the standard SMA weight request (&lt;LF&gt;W&lt;CR&gt;).
    /// Nothing else is ever sent: no zero, no tare, no setpoints, no calibration.
    /// </summary>
    public class Reader
    {
        readonly BridgeConfig cfg;
        readonly FillTracker tracker;
        readonly bool demo;
        public readonly LiveState Live = new LiveState();
        readonly List<RawLine> raw = new List<RawLine>();
        readonly TicketParser tickets = new TicketParser();
        Thread thread;
        volatile bool running;
        TcpClient tcp;
        NetworkStream ns;
        SerialPort sp;
        readonly StringBuilder lineBuf = new StringBuilder();
        DateTime lastAsk = DateTime.MinValue;
        static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

        public Reader(BridgeConfig cfg, FillTracker tracker, bool demo)
        {
            this.cfg = cfg; this.tracker = tracker; this.demo = demo;
        }

        bool IsSerial => string.Equals(cfg.Type, "serial", StringComparison.OrdinalIgnoreCase);

        /// <summary>For the screen. The scale's IP address is not shown here on purpose.</summary>
        public string Describe()
        {
            if (demo) return "Demo (simulated ZM510)";
            if (IsSerial) return $"{cfg.ComPort} {cfg.Baud} {cfg.DataBits}{((cfg.Parity ?? "") + "N").Substring(0, 1).ToUpperInvariant()}{cfg.StopBits}";
            return "Ethernet (network socket)";
        }

        public List<RawLine> Raw() { lock (raw) return raw.ToList(); }

        void AddRaw(string text, string kind)
        {
            lock (raw)
            {
                raw.Add(new RawLine { T = DateTime.Now.ToString("HH:mm:ss.f", Inv), Text = text.Length > 120 ? text.Substring(0, 120) : text, Kind = kind });
                while (raw.Count > 60) raw.RemoveAt(0);
            }
        }

        public void Start()
        {
            running = true;
            thread = new Thread(Run) { IsBackground = true, Name = "reader" };
            thread.Start();
        }
        public void Stop() { running = false; }
        public void Join(int ms) { try { thread?.Join(ms); } catch { } }

        void Run()
        {
            if (demo) AddRaw("Demo mode – these lines are made up", "info");
            while (running)
            {
                if (demo) { DemoTick(); Sleep(200); continue; }
                try
                {
                    if (!IsOpen()) { Open(); AddRaw("Connected to the indicator", "info"); }
                }
                catch (Exception)
                {
                    Close();
                    Fail(IsSerial ? (cfg.ComPort + " cannot be opened – is the cable plugged in, or is another program using it?")
                                  : "Cannot connect to the indicator – check the network cable, the scale's IP address and port in Settings");
                    Sleep(3000);
                    continue;
                }
                try { Pump(); }
                catch (Exception e)
                {
                    AddRaw("Connection lost: " + (e.InnerException ?? e).Message, "info");
                    Fail("Connection to the indicator dropped – reconnecting");
                    Close();
                    Sleep(1500);
                }
            }
            Close();
            tracker?.Flush();
        }

        void Sleep(int ms) { for (int i = 0; i < ms / 50 && running; i++) Thread.Sleep(50); }

        bool IsOpen()
        {
            if (IsSerial) return sp != null && sp.IsOpen;
            return tcp != null && tcp.Connected && ns != null;
        }

        void Open()
        {
            Close();
            if (IsSerial)
            {
                Parity p;
                if (!Enum.TryParse(cfg.Parity ?? "None", true, out p)) p = Parity.None;
                sp = new SerialPort(cfg.ComPort, cfg.Baud, p, cfg.DataBits, cfg.StopBits == 2 ? StopBits.Two : StopBits.One)
                { ReadTimeout = 200, WriteTimeout = 500, Encoding = Encoding.ASCII };
                sp.Open();
            }
            else
            {
                var c = new TcpClient { NoDelay = true, ReceiveTimeout = 500, SendTimeout = 1000 };
                try
                {
                    var task = c.ConnectAsync(cfg.Host, cfg.Port);
                    if (!task.Wait(3000) || !c.Connected) throw new TimeoutException("no answer");
                }
                catch { try { c.Dispose(); } catch { } throw; }
                tcp = c;
                ns = c.GetStream();
            }
            lineBuf.Clear();
            lock (Live)
            {
                Live.Connected = true;
                Live.ConnectedAt = DateTime.UtcNow;
                Live.Reconnects++;
                Live.Error = "";
            }
        }

        void Close()
        {
            try { ns?.Dispose(); } catch { }
            try { tcp?.Dispose(); } catch { }
            try { if (sp != null && sp.IsOpen) sp.Close(); } catch { }
            try { sp?.Dispose(); } catch { }
            ns = null; tcp = null; sp = null;
            lock (Live) Live.Connected = false;
        }

        /// <summary>Read whatever arrives, line by line, until the connection drops or we are stopped.</summary>
        void Pump()
        {
            var buf = new byte[1024];
            while (running)
            {
                int n = 0;
                if (IsSerial)
                {
                    if (sp.BytesToRead > 0) n = sp.Read(buf, 0, Math.Min(buf.Length, sp.BytesToRead));
                }
                else
                {
                    if (ns.DataAvailable) n = ns.Read(buf, 0, buf.Length);
                    else if (tcp.Client.Poll(0, SelectMode.SelectRead) && tcp.Client.Available == 0)
                        throw new IOException("the indicator closed the connection");
                }

                var now = DateTime.UtcNow;
                if (n > 0)
                {
                    lock (Live) { Live.Bytes += n; Live.LastData = now; }
                    for (int i = 0; i < n; i++)
                    {
                        char ch = (char)buf[i];
                        if (ch == '\r' || ch == '\n' || ch == '\x03')
                        {
                            if (lineBuf.Length > 0) { HandleLine(lineBuf.ToString()); lineBuf.Clear(); }
                        }
                        else if (lineBuf.Length < 400) lineBuf.Append(ch);
                    }
                }
                else Thread.Sleep(25);

                // Ask for the weight (SMA "W") when set to, or when nothing has come for a while.
                bool quiet;
                lock (Live) quiet = (now - Live.LastOk).TotalMilliseconds > 1500 && (now - Live.ConnectedAt).TotalMilliseconds > 1500;
                bool ask = cfg.ReadMode == "ask" || (cfg.ReadMode == "auto" && quiet);
                lock (Live) Live.Asking = ask;
                if (ask && (now - lastAsk).TotalMilliseconds >= cfg.AskMs)
                {
                    lastAsk = now;
                    Send("\nW\r");
                }

                // nothing understood for 3 s: not online
                bool stale;
                lock (Live) stale = Live.Online && (now - Live.LastOk).TotalSeconds > 3;
                if (stale)
                {
                    lock (Live) { Live.Online = false; Live.Error = "No weight from the indicator for 3 seconds"; }
                    tracker?.Gap();
                }
            }
        }

        void Send(string s)
        {
            var b = Encoding.ASCII.GetBytes(s);
            if (IsSerial) sp.Write(b, 0, b.Length); else ns.Write(b, 0, b.Length);
            long asks;
            lock (Live) { Live.Asks++; asks = Live.Asks; }
            if (asks <= 3 || asks % 200 == 0) AddRaw("→ sent weight request (SMA W)" + (asks > 3 ? " #" + asks : ""), "sent");
        }

        static string Clean(string s)
        {
            var sb = new StringBuilder(s.Length);
            foreach (var ch in s) if (ch >= ' ' && ch < 127) sb.Append(ch);
            return sb.ToString();
        }

        void HandleLine(string line)
        {
            line = Clean(line);
            if (line.Trim().Length == 0) return;
            var now = DateTime.Now;
            lock (Live) { Live.Lines++; Live.LastLine = line; }

            var t = tickets.Feed(line, now, out bool consumed);
            if (consumed)
            {
                AddRaw(line, "ticket");
                if (t != null)
                {
                    lock (Live) Live.Tickets++;
                    AddRaw("PRINT ticket: net " + (t.Net.HasValue ? t.Net.Value.ToString("0.###", Inv) : "?"), "info");
                    tracker?.AddTicket(t, now);
                }
                return;
            }

            var p = WeightParser.Parse(line);
            if (p == null)
            {
                lock (Live) Live.BadLines++;
                AddRaw(line, "other");
                return;
            }
            Sample(p, line);
        }

        long sampleCount;
        void Sample(Parsed p, string line)
        {
            lock (Live)
            {
                Live.Weight = p.W; Live.Unit = p.Unit; Live.Mode = p.Mode; Live.Motion = p.Motion;
                Live.Over = p.Over; Live.Under = p.Under; Live.Err = p.Err; Live.Dp = p.Dp;
                Live.Online = !p.Err; Live.Error = p.Err ? "The indicator reports an error (see the raw data)" : "";
                if (!p.Err) Live.LastOk = DateTime.UtcNow;
                Live.Weights++;
            }
            // keep the raw view readable: continuous output is ~10 lines a second
            int have; lock (raw) have = raw.Count;
            if (++sampleCount % 10 == 1 || have < 15) AddRaw(line, "weight");
            if (p.Err || p.Over || p.Under) tracker?.Gap();
            else tracker?.Sample(DateTime.Now, p.W, p.Motion, p.Unit);
        }

        void Fail(string err)
        {
            lock (Live)
            {
                Live.Error = err;
                if ((DateTime.UtcNow - Live.LastOk).TotalSeconds > 3) Live.Online = false;
            }
            tracker?.Gap();
        }

        /// <summary>One-off try with settings that are not saved yet (the Test button). Listens for 4 seconds.</summary>
        public static object Test(BridgeConfig c)
        {
            bool serial = string.Equals(c.Type, "serial", StringComparison.OrdinalIgnoreCase);
            if (serial && Program.Reader != null && !Program.DemoMode && string.Equals(Program.Cfg.Type, "serial", StringComparison.OrdinalIgnoreCase)
                && string.Equals(Program.Cfg.ComPort, c.ComPort, StringComparison.OrdinalIgnoreCase))
                return new { ok = false, message = c.ComPort + " is in use by the running connection – just press Save.", lines = new string[0] };
            var r = new Reader(c, null, false);
            var seen = new List<string>();
            try
            {
                try { r.Open(); }
                catch (Exception e)
                {
                    return new { ok = false, message = serial ? c.ComPort + " cannot be opened (" + (e.InnerException ?? e).Message + ")" : "No answer on that address and port. Check the IP address, the port number, the network cable, and that the indicator's Ethernet port is set up as a server socket.", lines = new string[0] };
                }
                var until = DateTime.UtcNow.AddSeconds(4);
                var buf = new byte[1024];
                var sb = new StringBuilder();
                Parsed got = null;
                bool asked = false;
                var start = DateTime.UtcNow;
                while (DateTime.UtcNow < until)
                {
                    int n = 0;
                    if (serial) { if (r.sp.BytesToRead > 0) n = r.sp.Read(buf, 0, Math.Min(buf.Length, r.sp.BytesToRead)); }
                    else if (r.ns.DataAvailable) n = r.ns.Read(buf, 0, buf.Length);
                    for (int i = 0; i < n; i++)
                    {
                        char ch = (char)buf[i];
                        if (ch == '\r' || ch == '\n' || ch == '\x03')
                        {
                            var l = Clean(sb.ToString()); sb.Clear();
                            if (l.Trim().Length == 0) continue;
                            if (seen.Count < 12) seen.Add(l);
                            var p = WeightParser.Parse(l);
                            if (p != null && !p.Err && got == null) got = p;
                        }
                        else if (sb.Length < 400) sb.Append(ch);
                    }
                    if (got != null && seen.Count >= 3) break;
                    if (n == 0) Thread.Sleep(30);
                    if (got == null && c.ReadMode != "listen" && (DateTime.UtcNow - start).TotalMilliseconds > (asked ? 1200 : 1500))
                    {
                        var b = Encoding.ASCII.GetBytes("\nW\r");
                        if (serial) r.sp.Write(b, 0, b.Length); else r.ns.Write(b, 0, b.Length);
                        asked = true; start = DateTime.UtcNow;
                    }
                }
                if (got != null)
                    return new { ok = true, message = "Connected – the indicator reads " + got.W.ToString("N" + got.Dp, Inv) + " " + got.Unit + (asked ? " (it answers the SMA weight request)" : " (it sends the weight by itself)") + ". Press Save & connect.", lines = seen.ToArray() };
                if (seen.Count > 0)
                    return new { ok = false, message = "Connected and data is arriving, but no weight could be read from it. The lines are below – send them to whoever set up the app.", lines = seen.ToArray() };
                return new { ok = false, message = "Connected, but the indicator sent nothing and did not answer the weight request. The indicator's port must be set to send the weight continuously or to answer SMA requests (ask the scale company).", lines = seen.ToArray() };
            }
            catch (Exception e) { return new { ok = false, message = (e.InnerException ?? e).Message, lines = seen.ToArray() }; }
            finally { r.Close(); }
        }

        // ---------------- demo: a ZM510 filling pails and drums ----------------
        readonly Random rnd = new Random();
        double simW;
        string simStep = "empty";
        DateTime simUntil = DateTime.MinValue;
        double simTare, simTarget, simFast, simSlow;

        void DemoTick()
        {
            var now = DateTime.Now;
            var job = tracker.GetJob();
            var con = Program.Cfg.Containers;
            bool drum = job.Container == "210";
            bool motion = false;
            switch (simStep)
            {
                case "empty":
                    simW = 0;
                    if (now >= simUntil && simUntil != DateTime.MinValue)
                    {
                        simTare = drum ? 9.0 + rnd.NextDouble() * 0.6 : 0.9 + rnd.NextDouble() * 0.15;
                        simStep = "placing"; simUntil = now.AddSeconds(1.2);
                    }
                    else if (simUntil == DateTime.MinValue) simUntil = now.AddSeconds(4);
                    break;
                case "placing":
                    motion = true; simW = simTare + (rnd.NextDouble() - 0.5) * (drum ? 3 : 0.6);
                    if (now >= simUntil) { simW = simTare; simStep = "ready"; simUntil = now.AddSeconds(3 + rnd.Next(3)); }
                    break;
                case "ready":
                    simW = simTare;
                    if (now >= simUntil)
                    {
                        double t = con.Target(job.Container), tol = con.Tol(job.Container);
                        double r = rnd.NextDouble();
                        double off = r < 0.06 ? -tol * (1.3 + rnd.NextDouble()) : r < 0.10 ? tol * (1.3 + rnd.NextDouble()) : (rnd.NextDouble() - 0.5) * tol * 1.2;
                        simTarget = simTare + t + off;
                        simFast = drum ? 5.5 : 1.5; simSlow = drum ? 0.9 : 0.25;
                        simStep = "filling";
                    }
                    break;
                case "filling":
                    {
                        motion = true;
                        double left = simTarget - simW;
                        double rate = left > (drum ? 12 : 1.6) ? simFast : simSlow;
                        simW += rate * 0.2;
                        if (simW >= simTarget) { simW = simTarget; simStep = "full"; simUntil = now.AddSeconds(5 + rnd.Next(4)); }
                        break;
                    }
                case "full":
                    if (now >= simUntil) { simStep = "removing"; simUntil = now.AddSeconds(1); }
                    break;
                case "removing":
                    motion = true; simW = simW * 0.5;
                    if (now >= simUntil) { simW = 0; simStep = "empty"; simUntil = now.AddSeconds(4 + rnd.Next(6)); }
                    break;
            }
            double shown = Math.Round(simW + (motion ? 0 : (rnd.NextDouble() - 0.5) * 0.02), 2);
            if (Math.Abs(shown) < 0.015) shown = 0;
            // same shape as an SMA answer: <status><range><G/N><motion> weight unit
            string line = (shown == 0 ? "Z" : " ") + "1G" + (motion ? "M" : " ") + shown.ToString("0.00", Inv).PadLeft(11) + " kg";
            lock (Live) { Live.Connected = true; Live.Lines++; Live.LastLine = line; Live.LastData = DateTime.UtcNow; Live.Bytes += line.Length + 2; }
            var p = WeightParser.Parse(line);
            if (p != null) Sample(p, line);
        }
    }

    /// <summary>Turns a line from the indicator into a weight. Copes with SMA answers and common continuous formats.</summary>
    public static class WeightParser
    {
        static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        // SMA: <status><range><G|N|T><motion> weight unit, e.g. " 1G     12.34 kg", "Z1G     0.00 kg", " 1GM    17.20 kg"
        static readonly Regex Sma = new Regex(@"^\s*([ZOUEIzouei])?([1-5])([GNTgnt])([Mm ]?)\s*([-+]?\s*\d+(?:[.,]\d+)?)\s*([A-Za-z]{1,3})?", RegexOptions.Compiled);
        static readonly Regex Num = new Regex(@"([-+]?)\s?(\d+(?:[.,]\d+)?)\s*(kg|lb|g|t)?(?![A-Za-z])", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        static readonly Regex Gross = new Regex(@"(?<![A-Za-z])(G|GR|GS|GROSS|B)(?![A-Za-z])", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        static readonly Regex Net = new Regex(@"(?<![A-Za-z])(N|NT|NET)(?![A-Za-z])", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        static readonly Regex Motion = new Regex(@"(?<![A-Za-z])(M|MO|MOT|MOTION|US|UNSTABLE)(?![A-Za-z])", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        static readonly Regex Steady = new Regex(@"(?<![A-Za-z])(ST|STABLE)(?![A-Za-z])", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        static readonly Regex Overload = new Regex(@"(?<![A-Za-z])(OL|OVER|OVERLOAD|\^+)(?![A-Za-z])", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        static readonly Regex Underload = new Regex(@"(?<![A-Za-z])(UL|UNDER|UNDERLOAD)(?![A-Za-z])", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        static readonly Regex Dashes = new Regex(@"-{4,}|_{4,}", RegexOptions.Compiled);
        static readonly Regex DateTimeLike = new Regex(@"\d{1,2}[:/]\d{1,2}", RegexOptions.Compiled);

        static bool Num2(string s, out double v, out int dp)
        {
            s = s.Replace(" ", "").Replace(',', '.');
            int dot = s.IndexOf('.');
            dp = dot < 0 ? 0 : Math.Min(4, s.Length - dot - 1);
            return double.TryParse(s, NumberStyles.Float, Inv, out v);
        }

        static string Unit(string u)
        {
            u = (u ?? "").ToLowerInvariant();
            return u == "lb" || u == "g" || u == "t" ? u : "kg";
        }

        public static Parsed Parse(string line)
        {
            if (string.IsNullOrWhiteSpace(line)) return null;
            var m = Sma.Match(line);
            if (m.Success)
            {
                double v; int dp;
                if (Num2(m.Groups[5].Value, out v, out dp))
                {
                    var st = m.Groups[1].Value.ToUpperInvariant();
                    return new Parsed
                    {
                        W = v, Dp = dp, Unit = Unit(m.Groups[6].Value),
                        Mode = m.Groups[3].Value.ToUpperInvariant() == "N" ? "N" : "G",
                        Motion = m.Groups[4].Value.ToUpperInvariant() == "M",
                        Over = st == "O", Under = st == "U", Err = st == "E"
                    };
                }
            }

            if (Dashes.IsMatch(line) && !Num.IsMatch(line.Replace("-", " "))) return new Parsed { Err = true };

            // generic: prefer the number with a unit, otherwise the last number
            Match best = null;
            foreach (Match x in Num.Matches(line))
            {
                if (x.Groups[3].Success && x.Groups[3].Value.Length > 0) { best = x; break; }
                best = x;
            }
            if (best == null) return null;
            if (!(best.Groups[3].Success && best.Groups[3].Value.Length > 0) && DateTimeLike.IsMatch(line)) return null;   // a date or time line
            double w; int d;
            if (!Num2(best.Groups[1].Value + best.Groups[2].Value, out w, out d)) return null;
            var p = new Parsed { W = w, Dp = d, Unit = Unit(best.Groups[3].Value) };
            string rest = line.Remove(best.Index, best.Length);
            if (Net.IsMatch(rest)) p.Mode = "N"; else if (Gross.IsMatch(rest)) p.Mode = "G";
            if (Motion.IsMatch(rest)) p.Motion = true; else if (Steady.IsMatch(rest)) p.Motion = false;
            if (Overload.IsMatch(rest)) p.Over = true;
            if (Underload.IsMatch(rest)) p.Under = true;
            return p;
        }
    }

    /// <summary>
    /// The accumulation app sends a ticket out of port 1 when PRINT is pressed (or input 3):
    ///   Chan. # 1 / Trans # 2 / Gross 52 kg / Tare 25 kg / Net 27 kg.
    /// A labelled line that repeats within a second is continuous output, not a ticket.
    /// </summary>
    public class TicketParser
    {
        static readonly Regex Label = new Regex(@"^\s*(chan(?:nel)?|trans(?:action)?|gross|tare|net|id)\b\.?\s*(total)?", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        readonly Dictionary<string, DateTime> lastSeen = new Dictionary<string, DateTime>();
        Ticket cur;
        DateTime started;

        public Ticket Feed(string line, DateTime now, out bool consumed)
        {
            consumed = false;
            var m = Label.Match(line);
            if (!m.Success) return null;
            string label = m.Groups[1].Value.ToLowerInvariant();
            if (label.StartsWith("chan")) label = "chan";
            if (label.StartsWith("trans")) label = "trans";
            bool total = m.Groups[2].Success && m.Groups[2].Value.Length > 0;
            string key = label + (total ? "-total" : "");

            DateTime last;
            bool repeating = lastSeen.TryGetValue(key, out last) && (now - last).TotalSeconds < 1.2;
            lastSeen[key] = now;
            if (repeating && (label == "gross" || label == "net" || label == "tare") && !total) return null;   // continuous output

            consumed = true;
            if (total) return null;                                   // totals print: shown only
            if (cur == null || (now - started).TotalSeconds > 5) { cur = new Ticket(); started = now; }
            string rest = line.Substring(m.Length);
            var hashless = rest.Replace("#", " ");
            var p = WeightParser.Parse(hashless);
            switch (label)
            {
                case "chan": cur.Chan = hashless.Trim(); break;
                case "trans": cur.Trans = hashless.Trim(); break;
                case "id": break;
                case "gross": if (p != null) cur.Gross = p.W; break;
                case "tare": if (p != null) cur.Tare = p.W; break;
                case "net":
                    if (p != null) cur.Net = p.W;
                    var t = cur; cur = null;
                    if (t.Net.HasValue && (t.Gross.HasValue || t.Tare.HasValue || t.Trans != "")) return t;
                    return null;
            }
            return null;
        }
    }
}
