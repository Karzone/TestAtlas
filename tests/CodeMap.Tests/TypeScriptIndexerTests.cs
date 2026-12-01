using System.Diagnostics;
using System.Text.Json;
using TestAtlas.Core.Analysis;
using TestAtlas.Core.Reporting;
using TestAtlas.Core.Storage;
using TestAtlas.Mcp;
using Xunit;
using Xunit.Abstractions;

namespace TestAtlas.Tests;

/// <summary>
/// Indexes samples/TsShop once with the TypeScript indexer (indexers/typescript), for the cross-language tests.
/// Needs Node 22.16+ or 24+ and the indexer's dependencies (`npm ci` in indexers/typescript). Where either is missing
/// the tests pass vacuously and say so — unless TESTATLAS_REQUIRE_TS_INDEXER=1, which CI sets, makes them fail.
/// </summary>
public sealed class TypeScriptIndexedSample : IDisposable
{
    private readonly TempDir _temp = new();

    public string? DbPath { get; }
    public string? SkipReason { get; }

    private static string RepoRoot => Path.GetFullPath(Path.Combine(FixturePaths.FixturesDir(), "..", ".."));

    public TypeScriptIndexedSample()
    {
        var indexer = Path.Combine(RepoRoot, "indexers", "typescript");
        if (!Directory.Exists(Path.Combine(indexer, "node_modules")))
        {
            SkipReason = $"indexers/typescript has no node_modules — run `npm ci` in {indexer}.";
            return;
        }

        var db = _temp.File("tsshop.db");
        try
        {
            var psi = new ProcessStartInfo("node") { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
            foreach (var a in new[] { Path.Combine(indexer, "bin", "testatlas-ts.js"), "index", Path.Combine(RepoRoot, "samples", "TsShop"), "--output", db, "--quiet" })
                psi.ArgumentList.Add(a);
            using var p = Process.Start(psi)!;
            var err = p.StandardError.ReadToEnd();
            p.StandardOutput.ReadToEnd();
            p.WaitForExit();
            if (p.ExitCode != 0) throw new InvalidOperationException($"testatlas-ts exited {p.ExitCode}: {err}");
        }
        catch (System.ComponentModel.Win32Exception)
        {
            SkipReason = "node is not on PATH.";
            return;
        }
        DbPath = db;
    }

    public void Dispose() => _temp.Dispose();
}

/// <summary>
/// The second-language proof: a map written by the TypeScript indexer passes the schema contract with zero
/// findings and every .NET consumer — impact, report, project map, MCP — answers from it correctly, unchanged.
/// </summary>
public sealed class TypeScriptIndexerTests : IClassFixture<TypeScriptIndexedSample>
{
    private readonly TypeScriptIndexedSample _ts;
    private readonly ITestOutputHelper _out;

    public TypeScriptIndexerTests(TypeScriptIndexedSample ts, ITestOutputHelper output)
    {
        _ts = ts;
        _out = output;
    }

    /// <summary>The map path, or null when the indexer cannot run here (and that is allowed).</summary>
    private string? Map()
    {
        if (_ts.DbPath is not null) return _ts.DbPath;
        if (Environment.GetEnvironmentVariable("TESTATLAS_REQUIRE_TS_INDEXER") == "1")
            Assert.Fail($"TypeScript indexer required but unavailable: {_ts.SkipReason}");
        _out.WriteLine($"SKIPPED (set TESTATLAS_REQUIRE_TS_INDEXER=1 to require): {_ts.SkipReason}");
        return null;
    }

    [Fact]
    public void Contract_PassesWithNoFindings()
    {
        if (Map() is not { } db) return;
        var report = MapContract.Check(db);
        Assert.True(report.Findings.Count == 0, string.Join("\n", report.Findings));
    }

    [Fact]
    public void Impact_TracesPageObjectsThroughWorldAndFixtures()
    {
        if (Map() is not { } db) return;
        var doc = MapReader.Read(db);

        // CartPage is reached from cucumber-js steps through the World (`this.cart`) and from playwright-bdd steps
        // through the `cartPage` fixture — both frameworks, one answer.
        var cart = ImpactAnalyzer.Analyze(doc, new ImpactQuery(ImpactTargetKind.Class, "CartPage"));
        Assert.True(cart.Found);
        Assert.Equal(
            new[] { "Adding items", "Cart total for two items", "Checkout an order", "Open a product", "Open the cart from the header" },
            cart.Scenarios.Select(s => s.Scenario).OrderBy(s => s, StringComparer.Ordinal));
        Assert.Equal(2, cart.FeatureCount);

        var header = ImpactAnalyzer.Analyze(doc, new ImpactQuery(ImpactTargetKind.Class, "HeaderComponent"));
        Assert.Equal("Open the cart from the header", Assert.Single(header.Scenarios).Scenario);

        var orders = ImpactAnalyzer.Analyze(doc, new ImpactQuery(ImpactTargetKind.Endpoint, "/api/orders/{id}"));
        var checkout = Assert.Single(orders.Scenarios);
        Assert.Equal("Checkout an order", checkout.Scenario);
        Assert.Contains("an order is created", checkout.Via);
    }

    [Fact]
    public void ReportAndProjectMap_Render()
    {
        if (Map() is not { } db) return;
        var doc = MapReader.Read(db);

        var report = HtmlReportBuilder.Build(doc);
        Assert.Contains("testatlas-ts", report);
        Assert.Contains("Checkout an order", report);
        Assert.Contains("/api/catalog/products/{sku}", report);

        var map = ProjectMapBuilder.Build(doc);
        foreach (var p in new[] { "@ts-shop/pages", "@ts-shop/api-clients", "@ts-shop/e2e-cucumber", "@ts-shop/e2e-bdd", "@ts-shop/api-tests" })
            Assert.Contains(p, map);
    }

    [Fact]
    public void Mcp_AnswersFromTheTypeScriptMap()
    {
        if (Map() is not { } db) return;
        var server = new McpServer(db);

        var resolved = Call(server, "resolve_step", new { text = "my cart has 5 items" });
        Assert.Equal("exact", resolved.GetProperty("status").GetString());
        var match = resolved.GetProperty("matches")[0];
        Assert.Equal("my cart has {int} item(s)", match.GetProperty("expression").GetString());
        Assert.Equal("5", match.GetProperty("capturedArguments")[0].GetString());
        Assert.Equal("packages/e2e-cucumber/features/steps/cart.steps.ts:10", match.GetProperty("location").GetString());

        var ambiguous = Call(server, "resolve_step", new { text = "the cart total is 20" });
        Assert.Equal("ambiguous", ambiguous.GetProperty("status").GetString());

        var none = Call(server, "resolve_step", new { text = "I empty the cart" });
        Assert.Equal("none", none.GetProperty("status").GetString());
        Assert.Contains(none.GetProperty("suggestions").EnumerateArray(), s => s.GetProperty("expression").GetString() == "my cart is empty");

        var deps = Call(server, "project_dependencies", new { project = "e2e-cucumber" });
        var dependsOn = deps.GetProperty("projects")[0].GetProperty("dependsOn").EnumerateArray()
            .Select(d => d.GetProperty("project").GetString()).ToList();
        Assert.Equal(new[] { "@ts-shop/api-clients", "@ts-shop/pages" }, dependsOn.OrderBy(x => x, StringComparer.Ordinal));

        var tags = Call(server, "list_tags", new { });
        Assert.Equal(3, tags.GetProperty("total").GetInt32());

        var scenarios = Call(server, "search_scenarios", new { query = "cart" });
        Assert.Equal(5, scenarios.GetProperty("count").GetInt32());
    }

    private static JsonElement Call(McpServer server, string tool, object args)
    {
        var request = JsonSerializer.Serialize(new { jsonrpc = "2.0", id = 1, method = "tools/call", @params = new { name = tool, arguments = args } });
        using var response = JsonDocument.Parse(server.HandleLine(request)!);
        var result = response.RootElement.GetProperty("result");
        Assert.False(result.GetProperty("isError").GetBoolean());
        using var payload = JsonDocument.Parse(result.GetProperty("content")[0].GetProperty("text").GetString()!);
        return payload.RootElement.Clone();
    }
}
