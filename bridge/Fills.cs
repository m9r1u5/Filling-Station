using System.Globalization;

namespace FillingBridge
{
    /// <summary>One filled container.</summary>
    public class Fill
    {
        public long Id { get; set; }
        public string Start { get; set; }        // yyyy-MM-ddTHH:mm:ss (local)
        public string End { get; set; }
        public string Container { get; set; }    // "20" or "210"
        public string Product { get; set; }
        public string Batch { get; set; }
        public double Before { get; set; }       // steady weight before filling (empty container, or 0 after tare)
        public double After { get; set; }        // steady weight when full
        public double Net { get; set; }          // what went in
        public double Target { get; set; }
        public double Tol { get; set; }
        public string Status { get; set; }       // ok | under | over
        public double Seconds { get; set; }      // filling time
        public string Source { get; set; }       // weight | print
        public double? Gross { get; set; }
        public double? Tare { get; set; }
        public string Flag { get; set; }
        public string Note { get; set; }
        public bool Voided { get; set; }
        public string Unit { get; set; }
    }

    public class ContSum
    {
        public int Count { get; set; }
        public double Net { get; set; }
        public int Under { get; set; }
        public int Over { get; set; }
        public double Avg { get; set; }
    }

    /// <summary>
    /// Recognises fills from the weight and keeps the records in the data folder (one file per month, one fill per line).
    ///
    /// The weight is watched for steady readings:
    ///   * a steady rise smaller than the fill limit (60 % of the selected container's fill weight) = a container put on, or the indicator tared → new starting point;
    ///   * a steady rise of at least the fill limit = a FILL (net = full − starting point);
    ///   * a further steady rise without the container coming off = topped up, the same fill is updated;
    ///   * a big drop = container taken off (or tared) → ready for the next one.
    /// It works the same whether the indicator shows gross or net.
    /// </summary>
    public class FillTracker
    {
        public readonly string DataDir;
        readonly object k = new object();
        static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        Detect det;
        Containers cons;
        Job job;
        readonly Dictionary<string, List<Fill>> months = new Dictionary<string, List<Fill>>();
        long lastId;

        // live detection
        readonly List<KeyValuePair<DateTime, double>> win = new List<KeyValuePair<DateTime, double>>();
        double? baseW;
        string phase = "idle";          // idle | full
        DateTime? riseStart;
        Fill current;
        DateTime lastSample = DateTime.MinValue;
        double lastW;
        bool stable;
        string unit = "kg";

        public FillTracker(string dataDir, BridgeConfig cfg)
        {
            DataDir = dataDir;
            Directory.CreateDirectory(DataDir);
            det = cfg.Detect; cons = cfg.Containers;
            job = LoadJob();
        }

        public void SetConfig(BridgeConfig cfg) { lock (k) { det = cfg.Detect; cons = cfg.Containers; } }

        static string Iso(DateTime t) { return t.ToString("yyyy-MM-ddTHH:mm:ss", Inv); }
        static double R(double v) { return Math.Round(v, 3); }

        // ---------------- job (what is being filled) ----------------
        string JobPath => Path.Combine(DataDir, "job.json");
        Job LoadJob()
        {
            try { if (File.Exists(JobPath)) { var j = BridgeConfig.FromJson<Job>(File.ReadAllText(JobPath)); if (j != null) { Norm(j); return j; } } }
            catch { }
            return new Job();
        }
        static void Norm(Job j)
        {
            j.Container = j.Container == "210" ? "210" : "20";
            j.Product = (j.Product ?? "").Trim(); if (j.Product.Length > 40) j.Product = j.Product.Substring(0, 40);
            j.Batch = (j.Batch ?? "").Trim(); if (j.Batch.Length > 40) j.Batch = j.Batch.Substring(0, 40);
        }
        public Job GetJob() { lock (k) return new Job { Container = job.Container, Product = job.Product, Batch = job.Batch }; }
        public void SetJob(Job j)
        {
            Norm(j);
            lock (k)
            {
                job = j;
                try { File.WriteAllText(JobPath, BridgeConfig.ToLine(j)); } catch { }
            }
        }

        // ---------------- detection ----------------
        /// <summary>A rise of at least this % of the selected container's fill weight is a fill (an empty drum is ~9 kg, so less than 60 % of a pail).</summary>
        double MinFill() { return Math.Max(det.SteadyBand * 5, cons.Target(job.Container) * det.MinFillPct / 100.0); }

        /// <summary>No readings (cable out, indicator error): forget the steady window, keep the starting point.</summary>
        public void Gap() { lock (k) { win.Clear(); stable = false; } }

        public void Sample(DateTime now, double w, bool? motion, string u)
        {
            lock (k)
            {
                if ((now - lastSample).TotalSeconds > 10) win.Clear();
                lastSample = now; lastW = w; unit = u ?? "kg";
                win.Add(new KeyValuePair<DateTime, double>(now, w));
                while (win.Count > 0 && (now - win[0].Key).TotalSeconds > det.SteadySeconds) win.RemoveAt(0);
                double lo = double.MaxValue, hi = double.MinValue;
                foreach (var p in win) { lo = Math.Min(lo, p.Value); hi = Math.Max(hi, p.Value); }
                double span = (now - win[0].Key).TotalSeconds;
                stable = motion != true && span >= det.SteadySeconds * 0.75 && hi - lo <= det.SteadyBand;

                if (!stable)
                {
                    if (phase == "idle" && baseW.HasValue && riseStart == null && w > baseW.Value + Math.Max(det.SteadyBand * 3, 0.3))
                        riseStart = win[0].Key;
                    return;
                }

                double s = R((lo + hi) / 2);
                if (!baseW.HasValue) { baseW = s; return; }
                double minFill = MinFill();

                if (phase == "idle")
                {
                    double step = s - baseW.Value;
                    if (step >= minFill)
                    {
                        current = NewFill(now, baseW.Value, s);
                        phase = "full";
                        if (det.Source == "weight") Add(current);
                    }
                    else if (Math.Abs(step) > det.SteadyBand) baseW = s;   // container put on / taken off / tared
                    riseStart = null;
                }
                else
                {
                    double gain = s - current.After;
                    if (s < current.After - minFill * 0.5)
                    {
                        // taken off (or tared): ready for the next container
                        phase = "idle"; baseW = s; current = null; riseStart = null;
                    }
                    else if (gain > det.SteadyBand * 2)
                    {
                        // topped up: same container
                        current.After = s;
                        current.Net = R(s - current.Before);
                        current.End = Iso(now);
                        current.Seconds = Math.Round(Math.Max(current.Seconds, (now - Parse(current.Start)).TotalSeconds - det.SteadySeconds), 1);
                        Classify(current);
                        if (det.Source == "weight") Update(current);
                    }
                }
            }
        }

        static DateTime Parse(string iso)
        {
            DateTime d;
            return DateTime.TryParseExact(iso, "yyyy-MM-ddTHH:mm:ss", Inv, DateTimeStyles.None, out d) ? d : DateTime.Now;
        }

        Fill NewFill(DateTime now, double before, double after)
        {
            var start = riseStart ?? now.AddSeconds(-det.SteadySeconds);
            var f = new Fill
            {
                Id = NextId(now), Start = Iso(start), End = Iso(now), Container = job.Container, Product = job.Product, Batch = job.Batch,
                Before = R(before), After = R(after), Net = R(after - before), Source = "weight", Unit = unit,
                Seconds = Math.Round(Math.Max(0, (now - start).TotalSeconds - det.SteadySeconds), 1)
            };
            Classify(f);
            return f;
        }

        /// <summary>Which container (the one chosen, unless the weight clearly fits the other) and OK / under / over.</summary>
        void Classify(Fill f)
        {
            string chosen = job.Container == "210" ? "210" : "20";
            string other = chosen == "210" ? "20" : "210";
            f.Container = chosen; f.Flag = null;
            double tc = cons.Target(chosen), to = cons.Target(other);
            if (Math.Abs(f.Net - to) < Math.Abs(f.Net - tc) && Math.Abs(f.Net - tc) > tc * 0.4)
            {
                f.Container = other;
                f.Flag = (other == "210" ? "210 L drum" : "20 L pail") + " by weight (" + (chosen == "210" ? "210 L drum" : "20 L pail") + " was selected)";
            }
            f.Target = R(cons.Target(f.Container)); f.Tol = R(cons.Tol(f.Container));
            f.Status = f.Net < f.Target - f.Tol ? "under" : f.Net > f.Target + f.Tol ? "over" : "ok";
        }

        /// <summary>A PRINT ticket from the indicator (when fills come from PRINT).</summary>
        public void AddTicket(Ticket t, DateTime now)
        {
            lock (k)
            {
                if (det.Source != "print" || !t.Net.HasValue) return;
                double net = t.Net.Value;
                double tare = t.Tare ?? 0;
                var start = current != null ? Parse(current.Start) : now;
                var f = new Fill
                {
                    Id = NextId(now), Start = Iso(start), End = Iso(now), Container = job.Container, Product = job.Product, Batch = job.Batch,
                    Before = R(tare), After = R(t.Gross ?? tare + net), Net = R(net), Gross = t.Gross, Tare = t.Tare, Source = "print", Unit = unit,
                    Seconds = current != null ? current.Seconds : 0,
                    Note = t.Trans != "" ? "Indicator trans " + t.Trans : null
                };
                Classify(f);
                Add(f);
            }
        }

        public object Status()
        {
            lock (k)
            {
                bool fresh = (DateTime.Now - lastSample).TotalSeconds < 4;
                string st;
                double sofar = 0;
                if (!fresh) st = "nodata";
                else if (phase == "full") { st = "full"; sofar = current.Net; }
                else if (baseW.HasValue && riseStart != null && !stable && lastW - baseW.Value > 0.3) { st = "filling"; sofar = lastW - baseW.Value; }
                else if (Math.Abs(lastW) <= det.ZeroBand) st = "empty";
                else st = "ready";
                double? flow = null;
                if (st == "filling" && win.Count > 3)
                {
                    double dt = (win[win.Count - 1].Key - win[0].Key).TotalSeconds;
                    if (dt > 0.5) flow = Math.Round((win[win.Count - 1].Value - win[0].Value) / dt * 60, 1);
                }
                return new
                {
                    state = st,
                    sofar = R(sofar),
                    baseWeight = baseW.HasValue ? R(baseW.Value) : (double?)null,
                    steady = stable,
                    since = riseStart.HasValue ? Iso(riseStart.Value) : null,
                    flowPerMin = flow,
                    last = current
                };
            }
        }

        // ---------------- storage ----------------
        long NextId(DateTime now)
        {
            long id = new DateTimeOffset(now).ToUnixTimeMilliseconds();
            if (id <= lastId) id = lastId + 1;
            lastId = id;
            return id;
        }

        string MonthFile(string ym) { return Path.Combine(DataDir, "fills-" + ym + ".jsonl"); }
        static string Ym(string iso) { return iso.Substring(0, 7); }

        List<Fill> Month(string ym)
        {
            List<Fill> list;
            if (months.TryGetValue(ym, out list)) return list;
            list = new List<Fill>();
            var p = MonthFile(ym);
            if (File.Exists(p))
            {
                var byId = new Dictionary<long, Fill>();
                foreach (var line in File.ReadAllLines(p))
                {
                    if (line.Trim() == "") continue;
                    try { var f = BridgeConfig.FromJson<Fill>(line); if (f != null) byId[f.Id] = f; } catch { }   // later lines replace earlier ones
                }
                list = byId.Values.OrderBy(f => f.Id).ToList();
                if (list.Count > 0) lastId = Math.Max(lastId, list[list.Count - 1].Id);
            }
            months[ym] = list;
            return list;
        }

        void Add(Fill f)
        {
            var ym = Ym(f.End);
            Month(ym).Add(f);
            try { File.AppendAllText(MonthFile(ym), BridgeConfig.ToLine(f) + "\n"); } catch { }
            Program.Log((f.Container == "210" ? "210 L drum " : "20 L pail ") + f.Net.ToString("0.00", Inv) + " " + f.Unit + " " + f.Status.ToUpperInvariant() + (f.Product != "" ? "  " + f.Product : ""));
        }

        /// <summary>Changes are appended; the newest line for an id wins when the file is read.</summary>
        void Update(Fill f)
        {
            try { File.AppendAllText(MonthFile(Ym(f.End)), BridgeConfig.ToLine(f) + "\n"); } catch { }
        }

        public void Flush() { }

        Fill Find(long id)
        {
            var d = DateTimeOffset.FromUnixTimeMilliseconds(id).LocalDateTime;
            foreach (var ym in new[] { d.ToString("yyyy-MM", Inv), d.AddMonths(1).ToString("yyyy-MM", Inv), d.AddMonths(-1).ToString("yyyy-MM", Inv) })
            {
                var f = Month(ym).FirstOrDefault(x => x.Id == id);
                if (f != null) return f;
            }
            return null;
        }

        public bool SetNote(long id, string note)
        {
            lock (k)
            {
                var f = Find(id); if (f == null) return false;
                note = (note ?? "").Trim(); if (note.Length > 120) note = note.Substring(0, 120);
                f.Note = note == "" ? null : note;
                Update(f); return true;
            }
        }

        public bool SetVoid(long id, bool v)
        {
            lock (k)
            {
                var f = Find(id); if (f == null) return false;
                f.Voided = v; Update(f); return true;
            }
        }

        /// <summary>Fills that ended between the two dates (inclusive), newest first.</summary>
        public List<Fill> Fills(DateTime from, DateTime to)
        {
            lock (k)
            {
                var res = new List<Fill>();
                var m = new DateTime(from.Year, from.Month, 1);
                string a = from.ToString("yyyy-MM-dd", Inv), b = to.ToString("yyyy-MM-dd", Inv);
                for (; m <= to; m = m.AddMonths(1))
                    foreach (var f in Month(m.ToString("yyyy-MM", Inv)))
                    {
                        var d = f.End.Substring(0, 10);
                        if (string.CompareOrdinal(d, a) >= 0 && string.CompareOrdinal(d, b) <= 0) res.Add(f);
                    }
                res.Sort((x, y) => y.Id.CompareTo(x.Id));
                return res;
            }
        }

        public Dictionary<string, ContSum> Summary(DateTime from, DateTime to)
        {
            var list = Fills(from, to).Where(f => !f.Voided).ToList();
            var d = new Dictionary<string, ContSum>();
            foreach (var c in new[] { "20", "210" })
            {
                var l = list.Where(f => f.Container == c).ToList();
                d[c] = new ContSum
                {
                    Count = l.Count, Net = R(l.Sum(f => f.Net)), Under = l.Count(f => f.Status == "under"), Over = l.Count(f => f.Status == "over"),
                    Avg = l.Count > 0 ? R(l.Average(f => f.Net)) : 0
                };
            }
            return d;
        }

        // ---------------- demo history ----------------
        public static void SeedDemo(string dir, BridgeConfig cfg)
        {
            try
            {
                Directory.CreateDirectory(dir);
                if (Directory.GetFiles(dir, "fills-*.jsonl").Length > 0) return;
                var rnd = new Random(510);
                var products = new[] { "15W40", "SAE 30", "Hydraulic 68", "Hydraulic 46", "ATF", "Gear oil 90" };
                var byMonth = new Dictionary<string, List<string>>();
                long id = 0;
                for (int back = 45; back >= 1; back--)
                {
                    var day = DateTime.Now.Date.AddDays(-back);
                    if (day.DayOfWeek == DayOfWeek.Sunday || (day.DayOfWeek == DayOfWeek.Saturday && rnd.NextDouble() < 0.7)) continue;
                    var t = day.AddHours(7).AddMinutes(rnd.Next(40));
                    int runs = 2 + rnd.Next(3);
                    for (int r = 0; r < runs; r++)
                    {
                        bool drum = rnd.NextDouble() < 0.35;
                        string c = drum ? "210" : "20";
                        string prod = products[rnd.Next(products.Length)];
                        string batch = "B" + day.ToString("MMdd", Inv) + "-" + (r + 1);
                        int n = drum ? 4 + rnd.Next(14) : 15 + rnd.Next(60);
                        double target = cfg.Containers.Target(c), tol = cfg.Containers.Tol(c);
                        for (int i = 0; i < n; i++)
                        {
                            double secs = drum ? 70 + rnd.NextDouble() * 25 : 15 + rnd.NextDouble() * 6;
                            double x = rnd.NextDouble();
                            double net = target + (x < 0.04 ? -tol * (1.2 + rnd.NextDouble()) : x < 0.08 ? tol * (1.2 + rnd.NextDouble()) : (rnd.NextDouble() - 0.5) * tol * 1.4);
                            double tare = drum ? 9 + rnd.NextDouble() * 0.6 : 0.9 + rnd.NextDouble() * 0.15;
                            var start = t; t = t.AddSeconds(secs);
                            var f = new Fill
                            {
                                Id = Math.Max(++id, new DateTimeOffset(t).ToUnixTimeMilliseconds()), Start = Iso(start), End = Iso(t), Container = c, Product = prod, Batch = batch,
                                Before = R(tare), After = R(tare + net), Net = R(net), Target = target, Tol = tol, Source = "weight", Unit = "kg",
                                Seconds = Math.Round(secs, 1)
                            };
                            id = f.Id;
                            f.Status = f.Net < target - tol ? "under" : f.Net > target + tol ? "over" : "ok";
                            if (f.Status != "ok" && rnd.NextDouble() < 0.5) f.Note = f.Status == "under" ? "Topped up by hand" : "Decanted back";
                            var ym = Ym(f.End);
                            if (!byMonth.ContainsKey(ym)) byMonth[ym] = new List<string>();
                            byMonth[ym].Add(BridgeConfig.ToLine(f));
                            t = t.AddSeconds(drum ? 25 + rnd.Next(30) : 6 + rnd.Next(10));
                        }
                        t = t.AddMinutes(20 + rnd.Next(70));
                    }
                }
                foreach (var kv in byMonth) File.WriteAllText(Path.Combine(dir, "fills-" + kv.Key + ".jsonl"), string.Join("\n", kv.Value) + "\n");
            }
            catch { }
        }
    }
}
