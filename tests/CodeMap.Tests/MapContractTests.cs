using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;
using TestAtlas.Core.Storage;
using Xunit;

namespace TestAtlas.Tests;

/// <summary>
/// The schema contract (docs/schema.md, <see cref="MapContract"/>). Three things are proved here:
/// the C# indexer — the reference implementation — passes it with zero findings on every map it can build
/// in this repo; the contract cannot drift from the writer's DDL or the written schema doc; and every check
/// actually fires, by corrupting a valid map one way at a time and asserting the exact finding code.
/// </summary>
public sealed class MapContractTests : IClassFixture<IndexedFixtureSolution>
{
    private readonly IndexedFixtureSolution _fx;

    public MapContractTests(IndexedFixtureSolution fx) => _fx = fx;

    private static string RepoRoot => Path.GetFullPath(Path.Combine(FixturePaths.FixturesDir(), "..", ".."));

    // ---- the reference indexer passes ----------------------------------------------------------------

    [Fact]
    public void FixtureMap_PassesWithNoFindings()
    {
        var report = MapContract.Check(_fx.DbPath);
        Assert.Equal(MapContract.Version, report.UserVersion);
        Assert.Empty(report.Findings);
    }

    [Theory]
    [InlineData("samples/SampleShop/SampleShop.sln")]
    [InlineData("samples/ReqnrollLoginDemo/LoginAutomation.sln")]
    [InlineData("tests/fixtures/BrokenSolution.sln")] // a half-loaded solution still writes a conforming map
    public void IndexedMaps_PassWithNoFindings(string solution)
    {
        using var temp = new TempDir();
        var db = temp.File("map.db");
        CliRunner.Index(Path.Combine(RepoRoot, solution), db, "--quiet");

        var report = MapContract.Check(db);
        Assert.True(report.Findings.Count == 0, string.Join("\n", report.Findings));
    }

    // ---- no drift: DDL ↔ contract ↔ docs ------------------------------------------------------------

    [Fact]
    public void Contract_MatchesTheWritersDdl()
    {
        using var temp = new TempDir();
        var db = temp.File("empty.db");
        using (var conn = new SqliteConnection($"Data Source={db};Pooling=False"))
        {
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = MapSchema.CreateSql;
            cmd.ExecuteNonQuery();

            var tables = new List<string>();
            cmd.CommandText = "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_%\\_%' ESCAPE '\\' ORDER BY rowid;";
            using (var r = cmd.ExecuteReader()) while (r.Read()) tables.Add(r.GetString(0));
            Assert.Equal(MapContract.Tables.Select(t => t.Name), tables);

            foreach (var table in MapContract.Tables)
            {
                var actual = new List<(string Name, string Type, bool Nullable)>();
                cmd.CommandText = $"PRAGMA table_info({table.Name});";
                using (var r = cmd.ExecuteReader())
                    while (r.Read())
                    {
                        var type = r.GetString(2).ToLowerInvariant();
                        var notNull = r.GetInt64(3) != 0 || r.GetInt64(5) != 0; // NOT NULL or PRIMARY KEY
                        actual.Add((r.GetString(1), table.IsFts ? "text" : type, table.IsFts || !notNull));
                    }
                var expected = table.Columns.Select(c => (c.Name, c.Type, table.IsFts || c.Nullable)).ToList();
                Assert.Equal(expected, actual);
            }
        }
        SqliteConnection.ClearAllPools();
    }

    [Fact]
    public void SchemaDoc_DocumentsEveryTableAndColumn()
    {
        var doc = File.ReadAllText(Path.Combine(RepoRoot, "docs", "schema.md"));
        Assert.Contains($"user_version = {MapContract.Version}", doc);
        foreach (var table in MapContract.Tables)
        {
            Assert.Matches(new Regex($"### `{table.Name}`"), doc);
            var section = doc[doc.IndexOf($"### `{table.Name}`", StringComparison.Ordinal)..];
            var next = section.IndexOf("\n### ", 5, StringComparison.Ordinal);
            if (next > 0) section = section[..next];
            foreach (var col in table.Columns)
                Assert.True(section.Contains($"| `{col.Name}` |"), $"docs/schema.md: table {table.Name} does not document column {col.Name}");
        }
        foreach (var kind in MapContract.EdgeShapes.Keys)
            Assert.Contains($"`{kind}`", doc);
    }

    // ---- every check fires ------------------------------------------------------------------------------

    public static IEnumerable<object[]> Corruptions => new[]
    {
        new object[] { "PRAGMA user_version = 4;", "user_version" },
        new object[] { "DROP TABLE endpoints;", "missing_table" },
        new object[] { "ALTER TABLE classes DROP COLUMN base_type;", "missing_column" },
        new object[] { "DROP TABLE search_steps; CREATE TABLE search_steps(expression, method_name, class_name);", "not_fts5" },
        new object[] { "UPDATE methods SET line_start = 1.5 WHERE id = 1;", "column_type" },
        new object[] { "UPDATE methods SET line_end = 'end' WHERE id = 1;", "column_type" },
        new object[] { "DELETE FROM meta WHERE key = 'input_hash';", "meta_missing" },
        new object[] { "UPDATE meta SET value = '2026-01-01 10:00' WHERE key = 'generated_utc';", "meta_generated_utc" },
        new object[] { "INSERT INTO meta(key, value) VALUES ('step_regex_match', 'sometimes');", "meta_step_regex_match" },
        new object[] { "UPDATE classes SET kind = 'widget' WHERE id = 1;", "vocabulary" },
        new object[] { "UPDATE step_definitions SET expression_kind = 'glob' WHERE id = 1;", "vocabulary" },
        new object[] { "UPDATE edges SET edge_kind = 'calls' WHERE id = 1;", "vocabulary" },
        new object[] { "UPDATE scenario_steps SET has_table = 2 WHERE id = 1;", "flag_value" },
        new object[] { "UPDATE endpoints SET verb = 'get' WHERE id = 1;", "endpoint_verb" },
        new object[] { "INSERT INTO endpoints(id, verb, route) SELECT 99, verb, route FROM endpoints WHERE id = 1;", "endpoint_duplicate" },
        new object[] { "UPDATE methods SET line_end = line_start - 1 WHERE id = 1;", "line_range" },
        new object[] { "UPDATE classes SET file_path = replace(file_path, '/', char(92));", "path_separator" },
        new object[] { "UPDATE methods SET class_id = 9999 WHERE id = 1;", "foreign_key" },
        new object[] { "UPDATE scenarios SET feature_id = 9999 WHERE id = 1;", "foreign_key" },
        new object[]
        {
            // A method whose project_id disagrees with its class's (the fixture has two projects).
            "UPDATE methods SET project_id = (SELECT max(id) FROM projects) WHERE id = " +
            "(SELECT min(m.id) FROM methods m JOIN classes c ON c.id = m.class_id WHERE c.project_id <> (SELECT max(id) FROM projects));",
            "denormalised_mismatch",
        },
        new object[] { "UPDATE scenario_steps SET ordinal = ordinal + 1 WHERE id = (SELECT min(id) FROM scenario_steps);", "step_ordinals" },
        new object[] { "UPDATE edges SET to_kind = 'class' WHERE id = (SELECT min(id) FROM edges WHERE edge_kind = 'binds_to');", "edge_shape" },
        new object[] { "UPDATE edges SET to_id = 99999 WHERE id = (SELECT min(id) FROM edges WHERE edge_kind = 'binds_to');", "edge_dangling" },
        new object[] { "UPDATE edges SET to_id = 1 WHERE edge_kind = 'unbound';", "edge_target" },
        new object[] { "UPDATE edges SET confidence = 'maybe' WHERE edge_kind = 'uses_type';", "edge_confidence" },
        new object[] { "UPDATE edges SET confidence = 'exact' WHERE edge_kind = 'references';", "edge_confidence" },
        new object[]
        {
            "INSERT INTO edges(id, from_kind, from_id, to_kind, to_id, edge_kind, confidence) " +
            "SELECT 9999, from_kind, from_id, to_kind, to_id, edge_kind, confidence FROM edges WHERE edge_kind = 'inherits' LIMIT 1;",
            "edge_duplicate",
        },
        new object[] { "UPDATE edges SET to_id = from_id WHERE edge_kind = 'inherits';", "edge_self" },
        new object[] { "DELETE FROM edges WHERE from_kind = 'scenario_step' AND from_id = (SELECT min(id) FROM scenario_steps);", "step_unresolved" },
        new object[]
        {
            "INSERT INTO edges(id, from_kind, from_id, to_kind, to_id, edge_kind, confidence) " +
            "SELECT 9999, 'scenario_step', from_id, 'step_definition', NULL, 'unbound', '' FROM edges WHERE edge_kind = 'binds_to' AND confidence = 'exact' LIMIT 1;",
            "step_resolution_conflict",
        },
        new object[] { "UPDATE edges SET confidence = 'ambiguous' WHERE id = (SELECT min(id) FROM edges WHERE edge_kind = 'binds_to' AND confidence = 'exact');", "binding_confidence" },
        new object[] { "DELETE FROM search_steps WHERE rowid = 1;", "fts_mirror" },
        new object[] { "UPDATE search_scenarios SET scenario_name = 'renamed' WHERE rowid = 1;", "fts_mirror" },
    };

    [Theory]
    [MemberData(nameof(Corruptions))]
    public void Corruption_IsAnError(string sql, string expectedCode)
    {
        var report = CheckCorrupted(sql);
        Assert.False(report.Passed, $"expected [{expectedCode}] to fail the contract");
        Assert.Contains(report.Findings, f => f.Code == expectedCode && f.Severity == ContractSeverity.Error);
    }

    public static IEnumerable<object[]> Disagreements => new[]
    {
        // The edges still say the step binds, but the expression no longer matches its text: consumers that
        // re-run the matcher (resolve_step) would disagree with the report. FTS kept in sync on purpose.
        new object[]
        {
            "UPDATE step_definitions SET expression = 'a phrase no step says' WHERE id = (SELECT min(to_id) FROM edges WHERE edge_kind = 'binds_to' AND confidence = 'exact'); " +
            "UPDATE search_steps SET expression = 'a phrase no step says' WHERE rowid = (SELECT min(to_id) FROM edges WHERE edge_kind = 'binds_to' AND confidence = 'exact');",
            "binding_disagreement",
        },
        new object[] { "UPDATE step_definitions SET expression = '([unclosed', expression_kind = 'regex' WHERE id = 1; UPDATE search_steps SET expression = '([unclosed' WHERE rowid = 1;", "expression_uncompilable" },
        new object[] { "UPDATE projects SET kind = 'shared_library' WHERE id = 1;", "project_kind" },
        new object[] { "UPDATE methods SET kind = 'other' WHERE kind = 'step_definition';", "step_method_kind" },
        new object[] { "UPDATE classes SET kind = 'helper' WHERE kind = 'step_class';", "step_class_kind" },
        new object[] { "UPDATE classes SET file_path = '/home/someone/' || file_path WHERE id = 1;", "path_absolute" },
        // The fixture's bindings are whole-text; declaring cucumber-js regex semantics changes what the consumers'
        // matcher binds (an unanchored regex now also matches longer step texts), and the contract notices.
        new object[]
        {
            "INSERT INTO meta(key, value) VALUES ('step_regex_match', 'unanchored'); " +
            "UPDATE step_definitions SET expression = 'e', expression_kind = 'regex' WHERE id = (SELECT min(to_id) FROM edges WHERE edge_kind = 'binds_to' AND confidence = 'exact'); " +
            "UPDATE search_steps SET expression = 'e' WHERE rowid = (SELECT min(to_id) FROM edges WHERE edge_kind = 'binds_to' AND confidence = 'exact');",
            "binding_disagreement",
        },
    };

    [Theory]
    [MemberData(nameof(Disagreements))]
    public void Disagreement_IsAWarning(string sql, string expectedCode)
    {
        var report = CheckCorrupted(sql);
        Assert.Contains(report.Findings, f => f.Code == expectedCode && f.Severity == ContractSeverity.Warning);
    }

    [Fact]
    public void NotAMap_IsUnreadable()
    {
        using var temp = new TempDir();
        var path = temp.File("not-a-map.db");
        File.WriteAllText(path, "this is not sqlite");
        var report = MapContract.Check(path);
        Assert.Contains(report.Findings, f => f.Code == "unreadable");
        Assert.False(report.Passed);
    }

    // ---- CLI ------------------------------------------------------------------------------------------

    [Fact]
    public void Cli_ValidateContract_ExitCodes()
    {
        var (ok, okOut, _) = CliRunner.Run("validate", _fx.DbPath, "--contract");
        Assert.Equal(0, ok);
        Assert.Contains("contract passed", okOut);

        using var temp = new TempDir();
        var warn = Corrupt(temp, "warn.db", "UPDATE projects SET kind = 'shared_library' WHERE id = 1;");
        var (w, wOut, _) = CliRunner.Run("validate", warn, "--contract");
        Assert.Equal(1, w);
        Assert.Contains("[project_kind]", wOut);

        var bad = Corrupt(temp, "bad.db", "UPDATE classes SET kind = 'widget' WHERE id = 1;");
        var (e, _, eErr) = CliRunner.Run("validate", bad, "--contract");
        Assert.Equal(2, e);
        Assert.Contains("[vocabulary]", eErr);
        Assert.Contains("contract FAILED", eErr);
    }

    private ContractReport CheckCorrupted(string sql)
    {
        using var temp = new TempDir();
        return MapContract.Check(Corrupt(temp, "corrupt.db", sql));
    }

    private string Corrupt(TempDir temp, string name, string sql)
    {
        var path = temp.File(name);
        File.Copy(_fx.DbPath, path);
        using (var conn = new SqliteConnection($"Data Source={path};Pooling=False"))
        {
            conn.Open();
            using var cmd = conn.CreateCommand();
            // Microsoft.Data.Sqlite enforces REFERENCES by default; other writers (node:sqlite, Python) do not,
            // which is exactly why the contract checks foreign keys itself. Corrupt the way they could.
            cmd.CommandText = "PRAGMA foreign_keys = OFF; " + sql;
            cmd.ExecuteNonQuery();
        }
        SqliteConnection.ClearAllPools();
        return path;
    }
}
