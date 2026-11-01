using System.Diagnostics;
using System.Drawing.Drawing2D;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Text.Json;

static class Program {
  [STAThread] static void Main(string[] args) {
    using var mx = new Mutex(true, "WidgetHubTray.Single", out bool first);
    if (!first && !args.Contains("--screenshot")) return;
    ApplicationConfiguration.Initialize();
    Application.Run(new TrayCtx(args));
  }
}

class TrayCtx : ApplicationContext {
  const string Base = "http://127.0.0.1:8766";
  static readonly string Root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, @"..\..\.."));
  static readonly string StartupLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "WidgetHub.lnk");
  static readonly string DisabledLnk = StartupLnk + ".disabled";
  readonly NotifyIcon ni; readonly ContextMenuStrip menu; readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(20) };
  readonly HotkeyWindow hk; readonly Font bold;

  public TrayCtx(string[] args) {
    string tok = "";
    try { tok = JsonDocument.Parse(File.ReadAllText(Path.Combine(Root, "secrets", "hub-tokens.json"))).RootElement.GetProperty("tray").GetString(); } catch { }
    http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tok);
    menu = new ContextMenuStrip { Renderer = new DarkRenderer(), ShowImageMargin = true, Font = new Font("Segoe UI", 9.5f) };
    bold = new Font(menu.Font, FontStyle.Bold);
    menu.Opening += (s, e) => { e.Cancel = false; Build(); };
    ni = new NotifyIcon { Icon = MakeIcon(), Text = "WidgetHub", ContextMenuStrip = menu, Visible = true };
    ni.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) Post("/api/widgets/all/toggle"); };
    hk = new HotkeyWindow(() => Post("/api/widgets/all/toggle"));
    int i = Array.IndexOf(args, "--screenshot");
    if (i >= 0 && i + 1 < args.Length) Screenshot(args[i + 1]);
  }

  JsonElement? Get(string p) { try { return JsonDocument.Parse(http.GetStringAsync(Base + p).Result).RootElement; } catch { return null; } }
  void Post(string p) { Task.Run(() => { try { http.PostAsync(Base + p, null).Wait(); } catch { } }); }

  void Build() {
    menu.Items.Clear();
    var title = new ToolStripMenuItem("WidgetHub") { Enabled = false, Font = bold, Image = MakeIcon().ToBitmap() };
    menu.Items.Add(title); menu.Items.Add(new ToolStripSeparator());
    var w = Get("/api/widgets");
    if (w == null) menu.Items.Add(new ToolStripMenuItem("Hub not reachable") { Enabled = false });
    else foreach (var x in w.Value.EnumerateArray()) {
      string key = x.GetProperty("key").GetString(), name = x.GetProperty("name").GetString();
      bool run = x.GetProperty("running").GetBoolean();
      bool ipc = x.TryGetProperty("ipc", out var ip) && ip.ValueKind == JsonValueKind.True;
      bool vis = x.TryGetProperty("visible", out var v) && v.ValueKind == JsonValueKind.True;
      var it = new ToolStripMenuItem(name) { Image = Dot(run ? Color.FromArgb(80, 200, 120) : Color.FromArgb(220, 80, 80)) };
      if (ipc) {
        var sh = new ToolStripMenuItem("Visible") { Checked = vis, Enabled = run };
        sh.Click += (s, e) => Post($"/api/widgets/{key}/{(vis ? "hide" : "show")}");
        it.DropDownItems.Add(sh);
        var rl = new ToolStripMenuItem("Reload data") { Enabled = run }; rl.Click += (s, e) => Post($"/api/widgets/{key}/reload"); it.DropDownItems.Add(rl);
      }
      var rs = new ToolStripMenuItem(run ? "Restart" : "Start"); rs.Click += (s, e) => Post($"/api/widgets/{key}/{(run ? "restart" : "start")}"); it.DropDownItems.Add(rs);
      if (run) { var st = new ToolStripMenuItem("Stop"); st.Click += (s, e) => Post($"/api/widgets/{key}/stop"); it.DropDownItems.Add(st); }
      menu.Items.Add(it);
    }
    menu.Items.Add(new ToolStripSeparator());
    Add("Show all", () => Post("/api/widgets/all/show"));
    Add("Hide all", () => Post("/api/widgets/all/hide"));
    { var tg = new ToolStripMenuItem("Toggle all") { ShortcutKeyDisplayString = "Win+Shift+W" }; tg.Click += (s, e) => Post("/api/widgets/all/toggle"); menu.Items.Add(tg); }
    menu.Items.Add(new ToolStripSeparator());
    var u = Get("/ai/usage");
    if (u != null) {
      double t = u.Value.GetProperty("today").GetDouble(), cap = u.Value.GetProperty("caps").GetProperty("daily_usd").GetDouble(), mo = u.Value.GetProperty("month").GetDouble();
      menu.Items.Add(new ToolStripMenuItem($"AI today: ${t:0.000} / ${cap:0.00}   month ${mo:0.00}") { Enabled = false });
      menu.Items.Add(new ToolStripSeparator());
    }
    var sl = new ToolStripMenuItem("Start at login") { Checked = File.Exists(StartupLnk) };
    sl.Click += (s, e) => { try { if (File.Exists(StartupLnk)) File.Move(StartupLnk, DisabledLnk, true); else if (File.Exists(DisabledLnk)) File.Move(DisabledLnk, StartupLnk, true); } catch { } };
    menu.Items.Add(sl);
    Add("Open control panel", () => Process.Start(new ProcessStartInfo(Base + "/") { UseShellExecute = true }));
    Add("Open repo folder", () => Process.Start(new ProcessStartInfo("explorer.exe", Root) { UseShellExecute = true }));
    menu.Items.Add(new ToolStripSeparator());
    Add("Exit tray", () => { ni.Visible = false; Application.Exit(); });
  }
  void Add(string t, Action a) { var i = new ToolStripMenuItem(t); i.Click += (s, e) => a(); menu.Items.Add(i); }

  void Screenshot(string path) {
    var t = new System.Windows.Forms.Timer { Interval = 800 };
    t.Tick += (s, e) => {
      t.Stop(); Build();
      var wa = Screen.PrimaryScreen.WorkingArea;
      menu.Show(new Point(wa.Right - 20, wa.Bottom - 20), ToolStripDropDownDirection.AboveLeft);
      var t2 = new System.Windows.Forms.Timer { Interval = 700 };
      t2.Tick += (s2, e2) => {
        t2.Stop(); var b = menu.Bounds;
        using var bmp = new Bitmap(b.Width, b.Height);
        using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(b.Location, Point.Empty, b.Size);
        bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
        menu.Close(); ni.Visible = false; Application.Exit();
      };
      t2.Start();
    };
    t.Start();
  }

  static Bitmap Dot(Color c) { var b = new Bitmap(16, 16); using var g = Graphics.FromImage(b); g.SmoothingMode = SmoothingMode.AntiAlias; using var br = new SolidBrush(c); g.FillEllipse(br, 4, 4, 8, 8); return b; }
  static Icon MakeIcon() {
    var b = new Bitmap(32, 32); using (var g = Graphics.FromImage(b)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      using var lg = new LinearGradientBrush(new Rectangle(0, 0, 32, 32), Color.FromArgb(90, 120, 255), Color.FromArgb(170, 80, 240), 45f);
      using var path = new GraphicsPath(); path.AddArc(1, 1, 12, 12, 180, 90); path.AddArc(19, 1, 12, 12, 270, 90); path.AddArc(19, 19, 12, 12, 0, 90); path.AddArc(1, 19, 12, 12, 90, 90); path.CloseFigure();
      g.FillPath(lg, path);
      using var wb = new SolidBrush(Color.FromArgb(240, 255, 255, 255));
      g.FillRectangle(wb, 7, 7, 8, 8); g.FillRectangle(wb, 17, 7, 8, 8); g.FillRectangle(wb, 7, 17, 8, 8);
      using var wb2 = new SolidBrush(Color.FromArgb(150, 255, 255, 255)); g.FillRectangle(wb2, 17, 17, 8, 8);
    }
    return Icon.FromHandle(b.GetHicon());
  }
}

class HotkeyWindow : NativeWindow {
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mod, uint vk);
  readonly Action act;
  public HotkeyWindow(Action a) { act = a; CreateHandle(new CreateParams()); RegisterHotKey(Handle, 1, 0x8 | 0x4 | 0x4000, (uint)Keys.W); }
  protected override void WndProc(ref Message m) { if (m.Msg == 0x0312) act(); base.WndProc(ref m); }
}

class DarkRenderer : ToolStripProfessionalRenderer {
  public DarkRenderer() : base(new DarkColors()) { RoundedEdges = false; }
  protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) { e.TextColor = e.Item.Enabled ? Color.FromArgb(235, 235, 240) : Color.FromArgb(150, 150, 165); base.OnRenderItemText(e); }
  protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e) { e.ArrowColor = Color.FromArgb(200, 200, 210); base.OnRenderArrow(e); }
  protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e) {
    var r = e.ImageRectangle; e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
    using var p = new Pen(Color.FromArgb(120, 160, 255), 2f); e.Graphics.DrawLines(p, new[] { new Point(r.Left + 3, r.Top + r.Height / 2), new Point(r.Left + r.Width / 2 - 1, r.Bottom - 4), new Point(r.Right - 3, r.Top + 3) });
  }
}
class DarkColors : ProfessionalColorTable {
  static readonly Color Bg = Color.FromArgb(32, 33, 40), Hi = Color.FromArgb(55, 60, 85), Sep = Color.FromArgb(60, 62, 72);
  public override Color ToolStripDropDownBackground => Bg;
  public override Color ImageMarginGradientBegin => Bg; public override Color ImageMarginGradientMiddle => Bg; public override Color ImageMarginGradientEnd => Bg;
  public override Color MenuItemSelected => Hi; public override Color MenuItemBorder => Hi; public override Color MenuBorder => Sep;
  public override Color MenuItemSelectedGradientBegin => Hi; public override Color MenuItemSelectedGradientEnd => Hi;
  public override Color SeparatorDark => Sep; public override Color SeparatorLight => Bg;
  public override Color CheckBackground => Bg; public override Color CheckSelectedBackground => Hi; public override Color CheckPressedBackground => Hi;
}
