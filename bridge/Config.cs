using System.Text.Json;
using System.Text.Json.Serialization;

namespace FillingBridge
{
    /// <summary>Everything saved in filling.json next to FillingBridge.exe.</summary>
    public class BridgeConfig
    {
        public int HttpPort { get; set; } = 8093;

        /// <summary>Name shown at the top of the screen.</summary>
        public string Name { get; set; } = "Filling Station";

        /// <summary>tcp | serial | demo</summary>
        public string Type { get; set; } = "tcp";
        public string Host { get; set; } = "";
        public int Port { get; set; } = 10001;

        public string ComPort { get; set; } = "COM1";
        public int Baud { get; set; } = 9600;
        public string Parity { get; set; } = "None";
        public int DataBits { get; set; } = 8;
        public int StopBits { get; set; } = 1;

        /// <summary>auto = listen, and ask with the SMA weight request when nothing comes; listen = only listen; ask = always ask.</summary>
        public string ReadMode { get; set; } = "auto";
        /// <summary>How often to ask for the weight in ask mode (ms).</summary>
        public int AskMs { get; set; } = 300;

        public Detect Detect { get; set; } = new Detect();
        public Containers Containers { get; set; } = new Containers();

        /// <summary>Oil density in kg per litre, used to show litres next to kg. 0 = don't show litres.</summary>
        public double Density { get; set; } = 0.88;

        static readonly JsonSerializerOptions Opts = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
            WriteIndented = true,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            ReadCommentHandling = JsonCommentHandling.Skip,
            AllowTrailingCommas = true,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };

        static readonly JsonSerializerOptions Line = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
            WriteIndented = false,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };

        public static BridgeConfig Load(string path)
        {
            var cfg = JsonSerializer.Deserialize<BridgeConfig>(File.ReadAllText(path), Opts) ?? new BridgeConfig();
            cfg.Fix();
            return cfg;
        }

        public void Fix()
        {
            if (Detect == null) Detect = new Detect();
            Detect.Clamp();
            if (Containers == null) Containers = new Containers();
            Containers.Clamp();
            if (string.IsNullOrWhiteSpace(Name)) Name = "Filling Station";
            if (Name.Length > 24) Name = Name.Substring(0, 24);
            var m = (ReadMode ?? "").ToLowerInvariant();
            ReadMode = m == "listen" || m == "ask" ? m : "auto";
            if (AskMs < 100) AskMs = 100;
            if (AskMs > 5000) AskMs = 5000;
            if (Density < 0 || Density > 3) Density = 0.88;
        }

        public void Save(string path) { File.WriteAllText(path, JsonSerializer.Serialize(this, Opts)); }

        public static string ToJson(object o) { return JsonSerializer.Serialize(o, Opts); }
        public static string ToLine(object o) { return JsonSerializer.Serialize(o, Line); }
        public static T FromJson<T>(string s) { return JsonSerializer.Deserialize<T>(s, Line); }
    }

    /// <summary>How a fill is recognised from the weight. Weights in the indicator's unit (kg).</summary>
    public class Detect
    {
        /// <summary>Below this the scale counts as empty.</summary>
        public double ZeroBand { get; set; } = 0.2;
        /// <summary>The weight must stay within this band to count as steady.</summary>
        public double SteadyBand { get; set; } = 0.1;
        /// <summary>Seconds the weight must stay inside the band.</summary>
        public double SteadySeconds { get; set; } = 1.5;
        /// <summary>A rise of at least this % of the selected container's fill weight is a fill (smaller rises are a container being put down).</summary>
        public double MinFillPct { get; set; } = 60;
        /// <summary>weight = recognise fills from the weight; print = use the PRINT ticket the indicator sends.</summary>
        public string Source { get; set; } = "weight";

        public void Clamp()
        {
            if (ZeroBand < 0.01 || ZeroBand > 50) ZeroBand = 0.2;
            if (SteadyBand < 0.005 || SteadyBand > 20) SteadyBand = 0.1;
            if (SteadySeconds < 0.5 || SteadySeconds > 30) SteadySeconds = 1.5;
            if (MinFillPct < 10 || MinFillPct > 95) MinFillPct = 60;
            Source = string.Equals(Source, "print", StringComparison.OrdinalIgnoreCase) ? "print" : "weight";
        }
    }

    /// <summary>Fill weights (net, as set on the indicator) and how far off still counts as OK.</summary>
    public class Containers
    {
        public double Target20 { get; set; } = 17.6;
        public double Tol20 { get; set; } = 0.2;
        public double Target210 { get; set; } = 184.8;
        public double Tol210 { get; set; } = 1.0;

        public void Clamp()
        {
            if (Target20 <= 0 || Target20 > 200) Target20 = 17.6;
            if (Target210 <= 0 || Target210 > 2000) Target210 = 184.8;
            if (Tol20 < 0 || Tol20 > Target20) Tol20 = 0.2;
            if (Tol210 < 0 || Tol210 > Target210) Tol210 = 1.0;
        }

        public double Target(string c) { return c == "210" ? Target210 : Target20; }
        public double Tol(string c) { return c == "210" ? Tol210 : Tol20; }
    }

    /// <summary>What is being filled now (chosen on the screen).</summary>
    public class Job
    {
        public string Container { get; set; } = "20";
        public string Product { get; set; } = "";
        public string Batch { get; set; } = "";
    }
}
