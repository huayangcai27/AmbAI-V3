using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

class LocalReply {
    public string output { get; set; }
    public int delay { get; set; }
    public string error { get; set; }
}
class FakeCodex {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 24 * 1024 * 1024 };
    static readonly Encoding Utf8 = new UTF8Encoding(false);
    static void Emit(object data) {
        Console.WriteLine(Json.Serialize(data));
        Console.Out.Flush();
    }
    static int Main(string[] args) {
        Console.InputEncoding = Utf8;
        Console.OutputEncoding = Utf8;
        if (args.Length < 1 || args[0] != "exec") return 2;
        string home = AppDomain.CurrentDomain.BaseDirectory;
        if (!new DirectoryInfo(home).Name.StartsWith("fake-codex-")) return 3;
        int n = 1;
        string claim;
        while (true) {
            claim = Path.Combine(home, n + ".claim");
            try {
                using (File.Open(claim, FileMode.CreateNew, FileAccess.Write, FileShare.ReadWrite)) { }
                break;
            } catch (IOException) {
                if (!File.Exists(claim)) throw;
                n++;
            }
        }
        string request = Path.Combine(home, n + ".request.json");
        string reply = Path.Combine(home, n + ".reply.json");
        int schemaIndex = Array.IndexOf(args, "--output-schema");
        var record = new {
            input = Console.In.ReadToEnd(), args, cwd = Directory.GetCurrentDirectory(),
            inheritedThread = Environment.GetEnvironmentVariable("CODEX_THREAD_ID") != null,
            schema = schemaIndex >= 0 ? File.ReadAllText(args[schemaIndex + 1], Utf8) : null
        };
        File.WriteAllText(request + ".tmp", Json.Serialize(record), Utf8);
        File.Move(request + ".tmp", request);
        Emit(new { type = "thread.started", thread_id = "test-thread-" + n });
        Emit(new { type = "turn.started" });
        for (int i = 0; i < 200 && !File.Exists(reply); i++) Thread.Sleep(25);
        if (!File.Exists(reply)) return 4;
        var answer = Json.Deserialize<LocalReply>(File.ReadAllText(reply, Utf8));
        if (answer.delay > 0) Thread.Sleep(answer.delay);
        if (!String.IsNullOrEmpty(answer.error)) {
            Console.Error.WriteLine(answer.error);
            Emit(new { type = "turn.failed", error = new { message = answer.error } });
            return 1;
        }
        Emit(new { type = "item.completed", item = new { type = "agent_message", text = answer.output } });
        Emit(new { type = "turn.completed", usage = new { input_tokens = 10, output_tokens = 3 } });
        return 0;
    }
}
