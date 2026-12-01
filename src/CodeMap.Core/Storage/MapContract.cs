using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;
using TestAtlas.Core.Binding;
using TestAtlas.Core.Indexing;
using TestAtlas.Core.Model;

namespace TestAtlas.Core.Storage;

/// <summary>How bad a contract finding is. An error means a consumer can misread or fail on the map.</summary>
public enum ContractSeverity
{
    Warning,
    Error
}

/// <summary>One contract finding: a stable code (for CI and tests), and a message with up to five examples.</summary>
public sealed record ContractFinding(ContractSeverity Severity, string Code, string Message);

/// <summary>The result of checking one map file against the schema contract.</summary>
public sealed record ContractReport(int UserVersion, IReadOnlyList<ContractFinding> Findings)
{
    public int ErrorCount => Findings.Count(f => f.Severity == ContractSeverity.Error);
    public int WarningCount => Findings.Count(f => f.Severity == ContractSeverity.Warning);
    public bool Passed => ErrorCount == 0;
}

/// <summary>A column the contract requires: its SQLite storage class and whether NULL is allowed.</summary>
public sealed record ColumnContract(string Name, string Type, bool Nullable);

/// <summary>A table the contract requires. FTS5 tables are virtual; their columns are untyped text.</summary>
public sealed record TableContract(string Name, IReadOnlyList<ColumnContract> Columns, bool IsFts = false);

/// <summary>
/// The executable form of the public schema contract (spec §9, G5; <c>docs/schema.md</c>). Any indexer, in
/// any language, that writes a map passing <see cref="Check"/> with no errors can be read by every consumer
/// in this repository — <c>stats</c>, <c>report</c>, <c>map</c>, <c>impact</c>, <c>search</c> and the MCP
/// server — unchanged.
///
/// Three layers, each run only when the previous one leaves the map readable:
/// <list type="number">
/// <item><b>Structure</b> — <c>user_version</c>, required tables and columns, storage classes, NULLs, meta keys.</item>
/// <item><b>Integrity</b> — value vocabularies, foreign keys (including the denormalised <c>project_id</c> /
/// <c>class_id</c> copies agreeing with their parents), edge endpoint kinds, binding resolutions, ordinals,
/// line ranges, portable paths, and the FTS tables mirroring their source rows.</item>
/// <item><b>Agreement</b> (warnings) — recomputes what consumers recompute: every scenario step is re-bound
/// with the same <see cref="StepMatcher"/> the MCP <c>resolve_step</c> tool uses, and project kinds are
/// re-summarised. A disagreement means a consumer will answer differently from the map's own edges.</item>
/// </list>
/// Extra tables and extra columns are allowed (forward compatibility); missing or mistyped ones are not.
/// </summary>
public static class MapContract
{
    /// <summary>The schema version this contract describes.</summary>
    public const int Version = MapSchema.Version;

    private static ColumnContract Int(string name, bool nullable = false) => new(name, "integer", nullable);
    private static ColumnContract Text(string name, bool nullable = false) => new(name, "text", nullable);

    /// <summary>Every table and column the contract requires, in <see cref="MapSchema.CreateSql"/> order.</summary>
    public static readonly IReadOnlyList<TableContract> Tables = new[]
    {
        new TableContract("meta", new[] { Text("key"), Text("value", nullable: true) }),
        new TableContract("projects", new[] { Int("id"), Text("name"), Text("path"), Text("target_framework", true), Text("kind") }),
        new TableContract("classes", new[]
        {
            Int("id"), Int("project_id"), Text("name"), Text("namespace"), Text("base_type", true), Text("kind"),
            Text("file_path"), Int("line_start"), Int("line_end"),
        }),
        new TableContract("methods", new[]
        {
            Int("id"), Int("class_id"), Int("project_id"), Text("name"), Text("signature"), Text("visibility"), Text("kind"),
            Text("file_path"), Int("line_start"), Int("line_end"),
        }),
        new TableContract("step_definitions", new[]
        {
            Int("id"), Int("method_id"), Int("class_id"), Int("project_id"), Text("keyword"), Text("expression"),
            Text("expression_kind"), Text("parameters", true), Text("file_path"), Int("line_start"),
        }),
        new TableContract("features", new[]
        {
            Int("id"), Int("project_id"), Text("name"), Text("description", true), Text("tags", true), Text("file_path"),
        }),
        new TableContract("scenarios", new[]
        {
            Int("id"), Int("feature_id"), Int("project_id"), Text("name"), Text("kind"), Text("tags", true),
            Int("example_row_count"), Text("file_path"), Int("line_start"),
        }),
        new TableContract("scenario_steps", new[]
        {
            Int("id"), Int("scenario_id"), Int("project_id"), Text("keyword"), Text("text"), Int("ordinal"),
            Int("has_docstring"), Int("has_table"), Text("file_path"), Int("line_start"),
        }),
        new TableContract("endpoints", new[] { Int("id"), Text("verb"), Text("route"), Text("path", true), Text("target_api", true) }),
        new TableContract("edges", new[]
        {
            Int("id"), Text("from_kind"), Int("from_id"), Text("to_kind"), Int("to_id", true), Text("edge_kind"), Text("confidence", true),
        }),
        new TableContract("diagnostics", new[] { Int("id"), Text("severity"), Text("code"), Text("message"), Text("location", true) }),
        new TableContract("search_steps", new[] { Text("expression"), Text("method_name"), Text("class_name") }, IsFts: true),
        new TableContract("search_scenarios", new[] { Text("feature_name"), Text("scenario_name"), Text("step_text"), Text("tags") }, IsFts: true),
    };

    /// <summary>Meta keys every map carries.</summary>
    public static readonly IReadOnlyList<string> RequiredMetaKeys = new[]
    {
        MapSchema.MetaToolVersion, MapSchema.MetaGeneratedUtc, MapSchema.MetaSolutionPath, MapSchema.MetaInputHash,
    };

    public static readonly IReadOnlySet<string> ProjectKinds =
        new HashSet<string> { Kinds.BddTests, Kinds.UnitTests, Kinds.SharedLibrary, Kinds.Other };

    public static readonly IReadOnlySet<string> ClassKinds = new HashSet<string>
        { Kinds.StepClass, Kinds.PageObject, Kinds.ApiClient, Kinds.TestClass, Kinds.HookClass, Kinds.Helper, Kinds.Other };

    public static readonly IReadOnlySet<string> MethodKinds = new HashSet<string>
    {
        Kinds.StepDefinitionMethod, Kinds.HookMethod, Kinds.TestMethod, Kinds.PageObjectMethod, Kinds.ApiMethod,
        Kinds.HelperMethod, Kinds.Other,
    };

    public static readonly IReadOnlySet<string> StepKeywords = new HashSet<string> { "Given", "When", "Then", "StepDefinition" };

    public static readonly IReadOnlySet<string> ExpressionKindValues =
        new HashSet<string> { ExpressionKinds.Regex, ExpressionKinds.CucumberExpression };

    public static readonly IReadOnlySet<string> ScenarioKinds = new HashSet<string> { "scenario", "scenario_outline" };

    public static readonly IReadOnlySet<string> DiagnosticSeverities = new HashSet<string> { "warning", "error" };

    /// <summary>Per edge kind: the required (from_kind, to_kind), whether to_id is NULL, and the allowed confidences.</summary>
    public static readonly IReadOnlyDictionary<string, (string From, string To, bool NullTarget, string[] Confidences)> EdgeShapes =
        new Dictionary<string, (string, string, bool, string[])>
        {
            [EdgeKinds.BindsTo] = (RefKinds.ScenarioStep, RefKinds.StepDefinition, false, new[] { BindConfidence.Exact, BindConfidence.Ambiguous }),
            [EdgeKinds.Unbound] = (RefKinds.ScenarioStep, RefKinds.StepDefinition, true, new[] { "" }),
            [EdgeKinds.Inherits] = (RefKinds.Class, RefKinds.Class, false, new[] { BindConfidence.Exact, BindConfidence.Ambiguous }),
            [EdgeKinds.UsesType] = (RefKinds.Method, RefKinds.Class, false, new[] { BindConfidence.Exact, BindConfidence.Ambiguous }),
            [EdgeKinds.Holds] = (RefKinds.Class, RefKinds.Class, false, new[] { BindConfidence.Exact }),
            [EdgeKinds.References] = (RefKinds.Project, RefKinds.Project, false, new[] { "" }),
            [EdgeKinds.CallsEndpoint] = (RefKinds.Method, RefKinds.Endpoint, false, new[] { "" }),
        };

    private static readonly Regex UtcStamp = new(@"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$", RegexOptions.CultureInvariant);
    private static readonly Regex Verb = new(@"^[A-Z]+$", RegexOptions.CultureInvariant);
    private const int MaxExamples = 5;

    /// <summary>Check a map file against the contract. Never throws for a bad map; an unreadable file is a finding.</summary>
    public static ContractReport Check(string dbPath)
    {
        var findings = new Findings();
        var userVersion = 0;
        try
        {
            var cs = new SqliteConnectionStringBuilder
            {
                DataSource = Path.GetFullPath(dbPath),
                Mode = SqliteOpenMode.ReadOnly,
                Pooling = false,
            }.ToString();
            using (var conn = new SqliteConnection(cs))
            {
                conn.Open();
                userVersion = Convert.ToInt32(Scalar(conn, "PRAGMA user_version;"));
                if (CheckStructure(conn, userVersion, findings))
                    CheckIntegrity(conn, findings);
            }
            SqliteConnection.ClearAllPools();

            if (findings.ErrorCount == 0)
                CheckAgreement(MapReader.Read(dbPath), findings);
        }
        catch (Exception ex)
        {
            findings.Error("unreadable", $"The file could not be read as a SQLite map: {ex.Message}");
        }

        return new ContractReport(userVersion, findings.ToList());
    }

    // ---- 1. Structure ---------------------------------------------------------------------------------

    private static bool CheckStructure(SqliteConnection conn, int userVersion, Findings f)
    {
        if (userVersion != Version)
            f.Error("user_version", $"PRAGMA user_version is {userVersion}; this contract is version {Version}.");

        var structural = true;
        foreach (var table in Tables)
        {
            var sql = Scalar(conn, "SELECT sql FROM sqlite_master WHERE type='table' AND name=$n;", ("$n", table.Name)) as string;
            if (sql is null)
            {
                f.Error("missing_table", $"Required table '{table.Name}' is missing.");
                structural = false;
                continue;
            }

            if (table.IsFts && !sql.Contains("fts5", StringComparison.OrdinalIgnoreCase))
                f.Error("not_fts5", $"'{table.Name}' must be an FTS5 virtual table; found: {sql}");

            var declared = new Dictionary<string, (string Type, bool NotNull)>(StringComparer.Ordinal);
            foreach (var row in Rows(conn, $"PRAGMA table_info({table.Name});"))
                declared[(string)row[1]!] = (((string?)row[2] ?? "").ToLowerInvariant(), Convert.ToInt64(row[3]) != 0);

            foreach (var col in table.Columns)
            {
                if (!declared.ContainsKey(col.Name))
                {
                    f.Error("missing_column", $"Table '{table.Name}' is missing required column '{col.Name}'.");
                    structural = false;
                }
            }
        }

        if (!structural) return false;

        // Storage classes and NULLs, by value — SQLite accepts any value in any column, so the declared type
        // alone proves nothing. A REAL in an id column or a NULL in a NOT NULL text column breaks typed readers.
        foreach (var table in Tables.Where(t => !t.IsFts))
            foreach (var col in table.Columns)
            {
                var allowed = col.Nullable ? $"'{col.Type}','null'" : $"'{col.Type}'";
                var bad = Rows(conn,
                    $"SELECT rowid, typeof({col.Name}) FROM {table.Name} WHERE typeof({col.Name}) NOT IN ({allowed}) ORDER BY rowid LIMIT {MaxExamples + 1};");
                if (bad.Count > 0)
                    f.Error("column_type",
                        $"{table.Name}.{col.Name} must hold {col.Type}{(col.Nullable ? " or NULL" : "")}; " +
                        $"found {Examples(bad.Select(r => $"rowid {r[0]}: {r[1]}"))}.");
            }

        var meta = Rows(conn, "SELECT key, value FROM meta;")
            .GroupBy(r => (string)r[0]!).ToDictionary(g => g.Key, g => g.First()[1] as string, StringComparer.Ordinal);
        foreach (var key in RequiredMetaKeys)
            if (!meta.TryGetValue(key, out var v) || string.IsNullOrEmpty(v))
                f.Error("meta_missing", $"meta key '{key}' is missing or empty.");
        if (meta.TryGetValue(MapSchema.MetaGeneratedUtc, out var stamp) && stamp is { Length: > 0 } && !UtcStamp.IsMatch(stamp))
            f.Error("meta_generated_utc", $"meta generated_utc must be UTC 'yyyy-MM-ddTHH:mm:ssZ'; found '{stamp}'.");
        if (meta.TryGetValue("step_regex_match", out var match) && match is not ("anchored" or "unanchored"))
            f.Error("meta_step_regex_match", $"meta step_regex_match must be 'anchored' or 'unanchored'; found '{match}'.");

        return f.ErrorCount == 0;
    }

    // ---- 2. Integrity ---------------------------------------------------------------------------------

    private static void CheckIntegrity(SqliteConnection conn, Findings f)
    {
        Vocabulary(conn, f, "projects", "kind", ProjectKinds);
        Vocabulary(conn, f, "classes", "kind", ClassKinds);
        Vocabulary(conn, f, "methods", "kind", MethodKinds);
        Vocabulary(conn, f, "step_definitions", "keyword", StepKeywords);
        Vocabulary(conn, f, "step_definitions", "expression_kind", ExpressionKindValues);
        Vocabulary(conn, f, "scenarios", "kind", ScenarioKinds);
        Vocabulary(conn, f, "diagnostics", "severity", DiagnosticSeverities);
        Vocabulary(conn, f, "edges", "edge_kind", EdgeShapes.Keys.ToHashSet());

        Violations(conn, f, "flag_value", "scenario_steps.has_docstring / has_table must be 0 or 1",
            "SELECT id FROM scenario_steps WHERE has_docstring NOT IN (0,1) OR has_table NOT IN (0,1)");
        Violations(conn, f, "example_rows", "scenarios.example_row_count must be ≥ 0",
            "SELECT id FROM scenarios WHERE example_row_count < 0");
        Violations(conn, f, "empty_expression", "step_definitions.expression must not be empty",
            "SELECT id FROM step_definitions WHERE expression = ''");

        var badVerbs = Rows(conn, "SELECT id, verb FROM endpoints ORDER BY id;")
            .Where(r => !Verb.IsMatch((string)r[1]!)).ToList();
        if (badVerbs.Count > 0)
            f.Error("endpoint_verb", $"endpoints.verb must be an upper-case HTTP verb or ANY; found {Examples(badVerbs.Select(r => $"id {r[0]}: '{r[1]}'"))}.");
        Violations(conn, f, "endpoint_duplicate", "endpoints must be unique on (verb, route)",
            "SELECT min(id) FROM endpoints GROUP BY verb, route HAVING count(*) > 1");
        Violations(conn, f, "empty_route", "endpoints.route must not be empty", "SELECT id FROM endpoints WHERE route = ''");

        // Lines: 1-based, end ≥ start. Line 0 is reserved for the C# indexer's `<parse-error>` placeholder class.
        foreach (var (table, hasEnd) in new[] { ("classes", true), ("methods", true), ("step_definitions", false), ("scenarios", false), ("scenario_steps", false) })
        {
            var placeholder = table == "classes" ? " AND name <> '<parse-error>'" : "";
            Violations(conn, f, "line_range", $"{table} line_start must be ≥ 1{(hasEnd ? " and line_end ≥ line_start" : "")}",
                $"SELECT id FROM {table} WHERE (line_start < 1{placeholder}){(hasEnd ? " OR line_end < line_start" : "")}");
        }

        // Paths are stored relative to the solution / repository root with forward slashes, so a committed map
        // or report carries no machine-specific path and opens the same on every OS.
        foreach (var (table, col) in new[]
                 {
                     ("projects", "path"), ("classes", "file_path"), ("methods", "file_path"), ("step_definitions", "file_path"),
                     ("features", "file_path"), ("scenarios", "file_path"), ("scenario_steps", "file_path"),
                 })
        {
            Violations(conn, f, "path_separator", $"{table}.{col} must use forward slashes",
                $"SELECT id FROM {table} WHERE instr({col}, char(92)) > 0");
            var absolute = Rows(conn, $"SELECT id, {col} FROM {table} ORDER BY id;")
                .Where(r => IsAbsolute((string)r[1]!)).ToList();
            if (absolute.Count > 0)
                f.Warning("path_absolute",
                    $"{table}.{col} should be relative to the solution root; found {Examples(absolute.Select(r => $"id {r[0]}: '{r[1]}'"))}.");
        }

        // Foreign keys, and the denormalised copies agreeing with the parent they were copied from.
        ForeignKey(conn, f, "classes", "project_id", "projects");
        ForeignKey(conn, f, "methods", "class_id", "classes");
        ForeignKey(conn, f, "methods", "project_id", "projects");
        ForeignKey(conn, f, "step_definitions", "method_id", "methods");
        ForeignKey(conn, f, "step_definitions", "class_id", "classes");
        ForeignKey(conn, f, "step_definitions", "project_id", "projects");
        ForeignKey(conn, f, "features", "project_id", "projects");
        ForeignKey(conn, f, "scenarios", "feature_id", "features");
        ForeignKey(conn, f, "scenarios", "project_id", "projects");
        ForeignKey(conn, f, "scenario_steps", "scenario_id", "scenarios");
        ForeignKey(conn, f, "scenario_steps", "project_id", "projects");

        Violations(conn, f, "denormalised_mismatch", "methods.project_id must equal its class's project_id",
            "SELECT m.id FROM methods m JOIN classes c ON c.id = m.class_id WHERE m.project_id <> c.project_id");
        Violations(conn, f, "denormalised_mismatch", "step_definitions.class_id / project_id must equal its method's",
            "SELECT s.id FROM step_definitions s JOIN methods m ON m.id = s.method_id WHERE s.class_id <> m.class_id OR s.project_id <> m.project_id");
        Violations(conn, f, "denormalised_mismatch", "scenarios.project_id must equal its feature's project_id",
            "SELECT s.id FROM scenarios s JOIN features ft ON ft.id = s.feature_id WHERE s.project_id <> ft.project_id");
        Violations(conn, f, "denormalised_mismatch", "scenario_steps.project_id must equal its scenario's project_id",
            "SELECT st.id FROM scenario_steps st JOIN scenarios s ON s.id = st.scenario_id WHERE st.project_id <> s.project_id");

        // Step ordinals are 0..n-1 within each scenario — get_scenario and the report order steps by them.
        var ordinalGaps = Rows(conn,
            "SELECT scenario_id FROM scenario_steps GROUP BY scenario_id " +
            "HAVING min(ordinal) <> 0 OR max(ordinal) <> count(*) - 1 OR count(DISTINCT ordinal) <> count(*) ORDER BY scenario_id;");
        if (ordinalGaps.Count > 0)
            f.Error("step_ordinals", $"scenario_steps.ordinal must run 0..n-1 within a scenario; broken in {Examples(ordinalGaps.Select(r => $"scenario {r[0]}"))}.");

        // Edges: shape per kind, endpoints exist, no exact duplicates.
        var tableOf = new Dictionary<string, string>
        {
            [RefKinds.ScenarioStep] = "scenario_steps", [RefKinds.StepDefinition] = "step_definitions",
            [RefKinds.Class] = "classes", [RefKinds.Method] = "methods",
            [RefKinds.Endpoint] = "endpoints", [RefKinds.Project] = "projects",
        };
        foreach (var (kind, shape) in EdgeShapes)
        {
            Violations(conn, f, "edge_shape", $"'{kind}' edges must run {shape.From} → {shape.To}",
                $"SELECT id FROM edges WHERE edge_kind = '{kind}' AND (from_kind <> '{shape.From}' OR to_kind <> '{shape.To}')");
            Violations(conn, f, "edge_target",
                shape.NullTarget ? $"'{kind}' edges must have a NULL to_id" : $"'{kind}' edges must have a to_id",
                $"SELECT id FROM edges WHERE edge_kind = '{kind}' AND to_id IS {(shape.NullTarget ? "NOT " : "")}NULL");
            // Where an empty confidence is allowed, NULL counts as empty (readers treat them alike).
            var confidences = string.Join(",", shape.Confidences.Select(c => $"'{c}'"));
            var accepted = shape.Confidences.Contains("")
                ? $"(confidence IS NULL OR confidence IN ({confidences}))"
                : $"(confidence IN ({confidences}))";
            Violations(conn, f, "edge_confidence", $"'{kind}' edge confidence must be one of {Describe(shape.Confidences)}",
                $"SELECT id FROM edges WHERE edge_kind = '{kind}' AND NOT {accepted}");

            Violations(conn, f, "edge_dangling", $"'{kind}' edge from_id must exist in {tableOf[shape.From]}",
                $"SELECT e.id FROM edges e LEFT JOIN {tableOf[shape.From]} x ON x.id = e.from_id WHERE e.edge_kind = '{kind}' AND e.from_kind = '{shape.From}' AND x.id IS NULL");
            if (!shape.NullTarget)
                Violations(conn, f, "edge_dangling", $"'{kind}' edge to_id must exist in {tableOf[shape.To]}",
                    $"SELECT e.id FROM edges e LEFT JOIN {tableOf[shape.To]} x ON x.id = e.to_id WHERE e.edge_kind = '{kind}' AND e.to_kind = '{shape.To}' AND x.id IS NULL");
        }
        Violations(conn, f, "edge_duplicate", "edges must not repeat (edge_kind, from, to)",
            "SELECT min(id) FROM edges GROUP BY edge_kind, from_kind, from_id, to_kind, ifnull(to_id, -1) HAVING count(*) > 1");
        Violations(conn, f, "edge_self", "inherits / holds / references edges must not point at their own source",
            "SELECT id FROM edges WHERE edge_kind IN ('inherits','holds','references') AND from_id = to_id");

        // Every scenario step is resolved exactly one way: one `unbound` row, or ≥ 1 `binds_to` rows whose
        // confidence is `exact` for one and `ambiguous` for several. The report's coverage counts rely on it.
        var resolution = Rows(conn,
            "SELECT st.id, " +
            "  (SELECT count(*) FROM edges e WHERE e.edge_kind='binds_to' AND e.from_id=st.id AND e.from_kind='scenario_step'), " +
            "  (SELECT count(*) FROM edges e WHERE e.edge_kind='unbound' AND e.from_id=st.id AND e.from_kind='scenario_step'), " +
            "  (SELECT count(*) FROM edges e WHERE e.edge_kind='binds_to' AND e.from_id=st.id AND e.from_kind='scenario_step' AND e.confidence='exact') " +
            "FROM scenario_steps st ORDER BY st.id;");
        var unresolved = resolution.Where(r => Convert.ToInt64(r[1]) == 0 && Convert.ToInt64(r[2]) == 0).ToList();
        var both = resolution.Where(r => Convert.ToInt64(r[1]) > 0 && Convert.ToInt64(r[2]) > 0 || Convert.ToInt64(r[2]) > 1).ToList();
        var miscounted = resolution.Where(r =>
        {
            long binds = Convert.ToInt64(r[1]), exact = Convert.ToInt64(r[3]);
            return binds > 0 && (binds == 1 ? exact != 1 : exact != 0);
        }).ToList();
        if (unresolved.Count > 0)
            f.Error("step_unresolved", $"{unresolved.Count} scenario step(s) have neither a binds_to nor an unbound edge, e.g. {Examples(unresolved.Select(r => $"step {r[0]}"))}.");
        if (both.Count > 0)
            f.Error("step_resolution_conflict", $"{both.Count} scenario step(s) are both bound and unbound, or unbound twice, e.g. {Examples(both.Select(r => $"step {r[0]}"))}.");
        if (miscounted.Count > 0)
            f.Error("binding_confidence", $"{miscounted.Count} step(s) have binds_to confidence that disagrees with the binding count (1 → exact, >1 → ambiguous), e.g. {Examples(miscounted.Select(r => $"step {r[0]}"))}.");

        // FTS mirrors: one search row per source row, rowid = source id, text copied from the source.
        Violations(conn, f, "fts_mirror", "search_steps must hold one row per step definition (rowid = id, expression copied)",
            "SELECT s.id FROM step_definitions s LEFT JOIN search_steps x ON x.rowid = s.id WHERE x.rowid IS NULL OR x.expression IS NOT s.expression " +
            "UNION SELECT x.rowid FROM search_steps x LEFT JOIN step_definitions s ON s.id = x.rowid WHERE s.id IS NULL");
        Violations(conn, f, "fts_mirror", "search_scenarios must hold one row per scenario (rowid = id, scenario_name copied)",
            "SELECT s.id FROM scenarios s LEFT JOIN search_scenarios x ON x.rowid = s.id WHERE x.rowid IS NULL OR x.scenario_name IS NOT s.name " +
            "UNION SELECT x.rowid FROM search_scenarios x LEFT JOIN scenarios s ON s.id = x.rowid WHERE s.id IS NULL");
    }

    // ---- 3. Agreement (warnings) ----------------------------------------------------------------------

    private static void CheckAgreement(MapDocument doc, Findings f)
    {
        // Re-bind every scenario step with the consumers' matcher (resolve_step, impact via binds_to), under the
        // map's own regex semantics (meta step_regex_match).
        var anchorRegex = StepMatcher.AnchorsRegex(doc.Meta);
        var compiled = doc.StepDefinitions
            .Select(sd => (sd.Id, Compiled: StepMatcher.Compile(new StepBinding(
                BindingKeyword.StepDefinition, sd.Expression,
                sd.ExpressionKind == ExpressionKinds.CucumberExpression ? ExpressionKind.CucumberExpression : ExpressionKind.Regex,
                sd.Id.ToString()), anchorRegex)))
            .ToList();

        var uncompilable = compiled.Where(c => c.Compiled is null).Select(c => c.Id).ToList();
        if (uncompilable.Count > 0)
            f.Warning("expression_uncompilable",
                $"{uncompilable.Count} step definition expression(s) do not compile in the consumers' matcher, so resolve_step never returns them, e.g. {Examples(uncompilable.Select(id => $"step definition {id}"))}.");

        var usable = new StepBindingIndex(compiled.Where(c => c.Compiled is not null).Select(c => c.Compiled!).ToList());
        var mapped = doc.Edges.Where(e => e.EdgeKind == EdgeKinds.BindsTo && e.ToId is not null)
            .GroupBy(e => e.FromId).ToDictionary(g => g.Key, g => g.Select(e => e.ToId!.Value).OrderBy(i => i).ToList());

        var disagreements = new List<string>();
        var disagreeCount = 0;
        foreach (var step in doc.ScenarioSteps)
        {
            var recomputed = usable.Match(new ScenarioStepInput(StepKeyword.Given, step.Text)).Matches
                .Select(m => int.Parse(m.Binding.Reference)).OrderBy(i => i).ToList();
            var inMap = mapped.TryGetValue(step.Id, out var l) ? l : new List<int>();
            if (recomputed.SequenceEqual(inMap)) continue;
            disagreeCount++;
            if (disagreements.Count < MaxExamples)
                disagreements.Add($"step {step.Id} \"{step.Text}\": map [{string.Join(",", inMap)}], matcher [{string.Join(",", recomputed)}]");
        }
        if (disagreeCount > 0)
            f.Warning("binding_disagreement",
                $"{disagreeCount} of {doc.ScenarioSteps.Count} scenario step(s) bind differently under the consumers' StepMatcher than the map's edges say, " +
                $"so resolve_step answers differently from the report: {string.Join("; ", disagreements)}{(disagreeCount > MaxExamples ? "; …" : "")}.");

        // Project kind is a summary of the project's class kinds (spec §5.1). Recompute it.
        var classesByProject = doc.Classes.GroupBy(c => c.ProjectId).ToDictionary(g => g.Key, g => g.ToList());
        var wrongKinds = doc.Projects
            .Select(p => (p, Expected: Classifier.SummariseProject(
                (classesByProject.TryGetValue(p.Id, out var cs) ? cs : new List<ClassRow>())
                .Select(c => new ClassEntity(c.Id, c.ProjectId, c.Name, c.Namespace, c.BaseType, c.Kind, c.FilePath, c.LineStart, c.LineEnd)))))
            .Where(x => x.p.Kind != x.Expected).ToList();
        if (wrongKinds.Count > 0)
            f.Warning("project_kind", $"project kind disagrees with its classes (spec §5.1): {Examples(wrongKinds.Select(x => $"'{x.p.Name}' is {x.p.Kind}, classes say {x.Expected}"))}.");

        // A method with step definitions is a step_definition method in a step_class.
        var stepMethodIds = doc.StepDefinitions.Select(s => s.MethodId).ToHashSet();
        var stepClassIds = doc.StepDefinitions.Select(s => s.ClassId).ToHashSet();
        var wrongMethod = doc.Methods.Where(m => stepMethodIds.Contains(m.Id) != (m.Kind == Kinds.StepDefinitionMethod)).ToList();
        if (wrongMethod.Count > 0)
            f.Warning("step_method_kind", $"a method is kind step_definition exactly when it has step definitions: {Examples(wrongMethod.Select(m => $"method {m.Id} '{m.Name}' ({m.Kind})"))}.");
        var wrongClass = doc.Classes.Where(c => stepClassIds.Contains(c.Id) && c.Kind != Kinds.StepClass).ToList();
        if (wrongClass.Count > 0)
            f.Warning("step_class_kind", $"a class hosting step definitions is a step_class: {Examples(wrongClass.Select(c => $"class {c.Id} '{c.Name}' ({c.Kind})"))}.");
    }

    // ---- helpers --------------------------------------------------------------------------------------

    private static void Vocabulary(SqliteConnection conn, Findings f, string table, string column, IReadOnlySet<string> allowed)
    {
        var bad = Rows(conn, $"SELECT DISTINCT {column} FROM {table} ORDER BY {column};")
            .Select(r => r[0] as string).Where(v => v is null || !allowed.Contains(v)).ToList();
        if (bad.Count > 0)
            f.Error("vocabulary", $"{table}.{column} must be one of {Describe(allowed)}; found {Examples(bad.Select(v => $"'{v}'"))}.");
    }

    private static void ForeignKey(SqliteConnection conn, Findings f, string table, string column, string parent)
        => Violations(conn, f, "foreign_key", $"{table}.{column} must reference an existing {parent}.id",
            $"SELECT t.id FROM {table} t LEFT JOIN {parent} p ON p.id = t.{column} WHERE p.id IS NULL");

    /// <summary>Run a query returning offending ids; any row is an error with up to five examples.</summary>
    private static void Violations(SqliteConnection conn, Findings f, string code, string rule, string sql)
    {
        var count = Convert.ToInt64(Scalar(conn, $"SELECT count(*) FROM ({sql});"));
        if (count == 0) return;
        var ids = Rows(conn, $"SELECT * FROM ({sql}) LIMIT {MaxExamples + 1};").Select(r => $"id {r[0]}");
        f.Error(code, $"{rule}: {count} row(s) break it, e.g. {Examples(ids)}.");
    }

    private static string Describe(IEnumerable<string> values)
        => string.Join(", ", values.OrderBy(v => v, StringComparer.Ordinal).Select(v => v.Length == 0 ? "'' (empty)" : $"'{v}'"));

    private static string Examples(IEnumerable<string> items)
    {
        var list = items.Take(MaxExamples + 1).ToList();
        return string.Join(", ", list.Take(MaxExamples)) + (list.Count > MaxExamples ? ", …" : "");
    }

    private static bool IsAbsolute(string path)
        => path.StartsWith('/') || path.StartsWith('\\') || (path.Length > 1 && path[1] == ':');

    private static object? Scalar(SqliteConnection conn, string sql, params (string Name, object Value)[] args)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        foreach (var (name, value) in args) cmd.Parameters.AddWithValue(name, value);
        var v = cmd.ExecuteScalar();
        return v is DBNull ? null : v;
    }

    private static List<object?[]> Rows(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        using var r = cmd.ExecuteReader();
        var rows = new List<object?[]>();
        while (r.Read())
        {
            var row = new object?[r.FieldCount];
            for (var i = 0; i < r.FieldCount; i++) row[i] = r.IsDBNull(i) ? null : r.GetValue(i);
            rows.Add(row);
        }
        return rows;
    }

    private sealed class Findings : List<ContractFinding>
    {
        public int ErrorCount => this.Count(x => x.Severity == ContractSeverity.Error);
        public void Error(string code, string message) => Add(new ContractFinding(ContractSeverity.Error, code, message));
        public void Warning(string code, string message) => Add(new ContractFinding(ContractSeverity.Warning, code, message));
    }
}
