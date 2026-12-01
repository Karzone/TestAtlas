using System.Diagnostics;
using Microsoft.Data.Sqlite;
using Xunit;
using Xunit.Abstractions;

namespace TestAtlas.Tests;

/// <summary>
/// The staleness checker (<c>scripts/check-map-age.py</c>) and the Claude plugin's SessionStart hook
/// (<c>claude-plugin/scripts/map-check.sh</c>), run as the real processes against small projects whose file
/// times are set around the map's <c>generated_utc</c>. Covers both map languages: a .NET map (the C# indexer)
/// and a TypeScript map (<c>meta.language = typescript</c>, written by testatlas-ts), whose
/// <c>solution_path</c> is the repository root rather than a .sln file.
///
/// Needs <c>python3</c> (the checker) and <c>sh</c> (the hook). Where either is missing the tests say so and
/// pass, except under CI (<c>CI=true</c>), where they fail.
/// </summary>
public sealed class MapFreshnessTests : IDisposable
{
    private static readonly DateTime Generated = new(2026, 11, 1, 12, 0, 0, DateTimeKind.Utc);
    private static readonly DateTime Before = Generated.AddHours(-1);
    private static readonly DateTime After = Generated.AddHours(1);

    private readonly TempDir _temp = new();
    private readonly ITestOutputHelper _out;

    public MapFreshnessTests(ITestOutputHelper output) => _out = output;

    public void Dispose() => _temp.Dispose();

    private static string RepoRoot => Path.GetFullPath(Path.Combine(FixturePaths.FixturesDir(), "..", ".."));
    private static string Checker => Path.Combine(RepoRoot, "scripts", "check-map-age.py");
    private static string Hook => Path.Combine(RepoRoot, "claude-plugin", "scripts", "map-check.sh");

    // ---- the checker ------------------------------------------------------------------------------

    [Fact]
    public void TypeScriptMap_IsFresh_WhenNothingChanged()
    {
        if (!Available("python3")) return;
        var repo = TypeScriptRepo();
        var (code, output) = Run("python3", new[] { Checker, Path.Combine(repo, "codemap.db") });
        Assert.Equal(0, code);
        Assert.Contains("FRESH", output);
        Assert.Contains("Repository: " + repo, output);
    }

    [Theory]
    [InlineData("packages/pages/src/CartPage.ts")]
    [InlineData("packages/e2e/steps/cart.steps.js")]
    [InlineData("packages/e2e/steps/hooks.mjs")]
    [InlineData("packages/ui/src/Header.tsx")]
    [InlineData("packages/e2e/features/cart.feature")]
    [InlineData("packages/e2e/package.json")]
    public void TypeScriptMap_IsStale_WhenAuthoredSourceChanged(string changed)
    {
        if (!Available("python3")) return;
        var repo = TypeScriptRepo();
        Touch(repo, changed, After);
        var (code, output) = Run("python3", new[] { Checker, Path.Combine(repo, "codemap.db") });
        Assert.Equal(1, code);
        Assert.Contains("STALE - 1 source file(s)", output);
        Assert.Contains(changed, output.Replace('\\', '/'));
        Assert.Contains("Re-run:  testatlas-ts index", output); // the indexer that built this map, not the .NET one
    }

    [Fact]
    public void TypeScriptMap_IgnoresWhatTheIndexerIgnores()
    {
        if (!Available("python3")) return;
        var repo = TypeScriptRepo();
        foreach (var ignored in new[]
                 {
                     "node_modules/dep/index.js",              // dependencies
                     "packages/e2e/node_modules/x/steps.ts",
                     ".features-gen/cart.feature.spec.js",      // playwright-bdd's generated specs (a dot-directory)
                     ".git/hooks/post-merge.js",
                     "packages/pages/dist/CartPage.js",          // build and report output
                     "packages/e2e/playwright-report/trace.js",
                     "packages/pages/src/types.d.ts",            // declarations
                     "packages/pages/vendor/lib.min.js",
                     "README.md",                                // not source the map reads
                     "packages/e2e/tsconfig.json",
                 })
            Touch(repo, ignored, After);

        var (code, output) = Run("python3", new[] { Checker, Path.Combine(repo, "codemap.db") });
        Assert.True(code == 0, output);
        Assert.Contains("FRESH", output);
    }

    [Fact]
    public void DotNetMap_IsUnchanged_StaleOnSourceAndBlindToGeneratedCode()
    {
        if (!Available("python3")) return;
        var sln = DotNetSolution();
        var db = Path.Combine(sln, "codemap.db");

        Touch(sln, "App.Tests/Features/Login.feature.cs", After); // Reqnroll codebehind: regenerated on build
        Touch(sln, "App.Tests/obj/Debug/App.AssemblyInfo.cs", After);
        var fresh = Run("python3", new[] { Checker, db });
        Assert.True(fresh.Code == 0, fresh.Output);
        Assert.Contains("Solution  : ", fresh.Output);

        Touch(sln, "App.Tests/Steps/LoginSteps.cs", After);
        var stale = Run("python3", new[] { Checker, db });
        Assert.Equal(1, stale.Code);
        Assert.Contains("Re-run:  testatlas index", stale.Output);
        Assert.DoesNotContain("testatlas-ts", stale.Output);
    }

    [Fact]
    public void NoMap_ExitsTwo()
    {
        if (!Available("python3")) return;
        var (code, _) = Run("python3", new[] { Checker, Path.Combine(_temp.Path, "missing.db") });
        Assert.Equal(2, code);
    }

    // ---- the plugin's SessionStart hook ------------------------------------------------------------

    [Fact]
    public void Hook_SaysNothing_InAProjectWithNoSolutionAndNoMap()
    {
        if (!Available("sh") || !Available("python3")) return;
        var plain = Path.Combine(_temp.Path, "plain-js");
        Directory.CreateDirectory(plain);
        File.WriteAllText(Path.Combine(plain, "package.json"), "{\"name\":\"not-a-testatlas-project\"}");
        var (code, output) = RunHook(plain, withTools: true);
        Assert.Equal(0, code);
        Assert.Equal(string.Empty, output.Trim());
    }

    [Fact]
    public void Hook_ReportsAFreshTypeScriptMap()
    {
        if (!Available("sh") || !Available("python3")) return;
        var (code, output) = RunHook(TypeScriptRepo(), withTools: true);
        Assert.Equal(0, code);
        Assert.StartsWith("TestAtlas map is fresh", output.Trim());
    }

    [Fact]
    public void Hook_TellsHowToRebuildAStaleTypeScriptMap()
    {
        if (!Available("sh") || !Available("python3")) return;
        var repo = TypeScriptRepo();
        Touch(repo, "packages/pages/src/CartPage.ts", After);
        var (code, output) = RunHook(repo, withTools: true);
        Assert.Equal(0, code); // a stale map must never look like a broken hook
        Assert.Contains("STALE", output);
        Assert.Contains("testatlas-ts index", output);
        Assert.Contains("CartPage.ts", output);
        Assert.DoesNotContain("/testatlas:index", output); // that skill drives the .NET indexer
    }

    [Fact]
    public void Hook_StillAsksForAMap_InADotNetProject()
    {
        if (!Available("sh") || !Available("python3")) return;
        var sln = DotNetSolution();
        File.Delete(Path.Combine(sln, "codemap.db"));
        var (code, output) = RunHook(sln, withTools: true);
        Assert.Equal(0, code);
        Assert.Contains("has no map", output);
        Assert.Contains("/testatlas:index", output);
    }

    [Fact]
    public void Hook_NamesMissingTools_InATypeScriptProjectWithAMap()
    {
        // The map is served by testatlas-mcp, a .NET tool, whichever indexer built it.
        if (!Available("sh")) return;
        var (code, output) = RunHook(TypeScriptRepo(), withTools: false);
        Assert.Equal(0, code);
        Assert.Contains("dotnet tool install --global TestAtlas.Mcp", output);
    }

    // ---- fixtures ----------------------------------------------------------------------------------

    /// <summary>A small TypeScript workspace with a map whose solution_path is its root, all files older than the map.</summary>
    private string TypeScriptRepo()
    {
        var repo = Path.Combine(_temp.Path, "ts-repo");
        foreach (var file in new[]
                 {
                     "package.json", "packages/pages/package.json", "packages/pages/src/CartPage.ts", "packages/ui/src/Header.tsx",
                     "packages/e2e/package.json", "packages/e2e/steps/cart.steps.js", "packages/e2e/steps/hooks.mjs",
                     "packages/e2e/features/cart.feature",
                 })
            Touch(repo, file, Before);
        WriteMap(Path.Combine(repo, "codemap.db"), repo, "typescript");
        return repo;
    }

    /// <summary>A small .NET solution with a map, all files older than the map.</summary>
    private string DotNetSolution()
    {
        var dir = Path.Combine(_temp.Path, "dotnet");
        foreach (var file in new[] { "App.sln", "App.Tests/App.Tests.csproj", "App.Tests/Steps/LoginSteps.cs", "App.Tests/Features/Login.feature" })
            Touch(dir, file, Before);
        WriteMap(Path.Combine(dir, "codemap.db"), Path.Combine(dir, "App.sln"), language: null);
        return dir;
    }

    private static void WriteMap(string db, string solutionPath, string? language)
    {
        using (var conn = new SqliteConnection($"Data Source={db};Pooling=False"))
        {
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);" +
                              "INSERT INTO meta VALUES ('generated_utc', $g), ('solution_path', $s);" +
                              (language is null ? "" : "INSERT INTO meta VALUES ('language', $l);");
            cmd.Parameters.AddWithValue("$g", Generated.ToString("yyyy-MM-ddTHH:mm:ssZ"));
            cmd.Parameters.AddWithValue("$s", solutionPath);
            if (language is not null) cmd.Parameters.AddWithValue("$l", language);
            cmd.ExecuteNonQuery();
        }
        SqliteConnection.ClearAllPools();
        File.SetLastWriteTimeUtc(db, Generated);
    }

    private static void Touch(string root, string relative, DateTime when)
    {
        var path = Path.Combine(root, relative);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        if (!File.Exists(path)) File.WriteAllText(path, "// " + relative + "\n");
        File.SetLastWriteTimeUtc(path, when);
    }

    // ---- processes ---------------------------------------------------------------------------------

    private (int Code, string Output) RunHook(string projectDir, bool withTools)
    {
        // Stand-ins for the two .NET global tools, so the hook gets past its install check; or a PATH holding
        // only python3, so it does not.
        var bin = Path.Combine(_temp.Path, withTools ? "bin-with-tools" : "bin-without-tools");
        Directory.CreateDirectory(bin);
        var path = bin;
        if (withTools)
        {
            foreach (var tool in new[] { "testatlas", "testatlas-mcp" })
            {
                var stub = Path.Combine(bin, tool);
                File.WriteAllText(stub, "#!/bin/sh\nexit 0\n");
                File.SetUnixFileMode(stub, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            }
            path = bin + Path.PathSeparator + Environment.GetEnvironmentVariable("PATH");
        }

        return Run("sh", new[] { Hook }, new Dictionary<string, string>
        {
            ["CLAUDE_PROJECT_DIR"] = projectDir,
            ["CLAUDE_PLUGIN_ROOT"] = Path.Combine(RepoRoot, "claude-plugin"),
            ["PATH"] = path,
        });
    }

    private (int Code, string Output) Run(string program, string[] args, IDictionary<string, string>? env = null)
    {
        var psi = new ProcessStartInfo(ResolveOnPath(program) ?? program)
        {
            RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false,
        };
        foreach (var a in args) psi.ArgumentList.Add(a);
        if (env is not null) foreach (var (k, v) in env) psi.Environment[k] = v;
        using var p = Process.Start(psi)!;
        var stdout = p.StandardOutput.ReadToEnd();
        var stderr = p.StandardError.ReadToEnd();
        p.WaitForExit();
        _out.WriteLine($"$ {program} {string.Join(' ', args)}  -> exit {p.ExitCode}\n{stdout}{stderr}");
        return (p.ExitCode, stdout);
    }

    private bool Available(string program)
    {
        if (!OperatingSystem.IsWindows() && ResolveOnPath(program) is not null) return true;
        if (Environment.GetEnvironmentVariable("CI") == "true")
            Assert.Fail($"{program} is required for the freshness tests under CI but was not found.");
        _out.WriteLine($"SKIPPED: {program} not available.");
        return false;
    }

    private static string? ResolveOnPath(string program)
        => (Environment.GetEnvironmentVariable("PATH") ?? string.Empty)
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(d => Path.Combine(d, program))
            .FirstOrDefault(File.Exists);
}
