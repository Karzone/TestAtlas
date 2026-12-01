using GherkinAst = Gherkin.Ast;

namespace TestAtlas.Core.Features;

/// <summary>A parsed feature, decoupled from the Gherkin package AST (spec §5.1).</summary>
public sealed record ParsedFeature(
    string Name,
    string Description,
    IReadOnlyList<string> Tags,
    IReadOnlyList<ParsedScenario> Scenarios);

/// <summary>A parsed scenario or scenario outline.</summary>
public sealed record ParsedScenario(
    string Name,
    string Kind,                 // "scenario" | "scenario_outline"
    IReadOnlyList<string> OwnTags,
    int ExampleRowCount,
    int Line,
    IReadOnlyList<ParsedStep> Steps);

/// <summary>An ordered step within a scenario.</summary>
public sealed record ParsedStep(
    string Keyword,              // Given | When | Then | And | But | * (trimmed)
    string Text,
    bool HasDocString,
    bool HasDataTable,
    int Line);

/// <summary>
/// Wraps the official Cucumber Gherkin parser. Any parse failure yields <c>null</c> (spec G4: the
/// Gherkin layer is optional and never breaks indexing) — the caller records a diagnostic.
///
/// <b>Language.</b> A feature file's dialect comes, as in Reqnroll and SpecFlow, from its own
/// <c># language:</c> header first, then from the project's configured feature language
/// (<c>reqnroll.json</c> → <c>language.feature</c>, read by <see cref="FeatureLanguageConfig"/>), then English.
/// When none of those parses, the file is tried in each dialect whose Feature keyword it opens with, for a
/// language configured somewhere this indexer does not read. That last step is skipped when the opening
/// keyword is an English one: a dialect that shares it (<c>en-Scouse</c> also has <c>Feature</c>) would only
/// turn a broken English file's errors into description text.
/// </summary>
public static class GherkinFeatureParser
{
    /// <param name="content">The .feature file's text.</param>
    /// <param name="configuredLanguage">The project's feature language as configured — a culture such as
    /// <c>de-DE</c> or a Gherkin dialect such as <c>de</c>; null when none is configured.</param>
    public static ParsedFeature? Parse(string content, string? configuredLanguage = null)
    {
        content ??= string.Empty;
        var tried = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var language in new[] { ResolveDialect(configuredLanguage), "en" })
            if (language is not null && tried.Add(language) && ParseWith(content, language) is { } parsed)
                return parsed;

        var keyword = OpeningKeyword(content);
        if (keyword is null || Dialects.Value.TryGetValue("en", out var english) && english.Contains(keyword))
            return null;
        foreach (var (language, featureKeywords) in Dialects.Value)
            if (!tried.Contains(language) && featureKeywords.Contains(keyword) && ParseWith(content, language) is { } parsed)
                return parsed;
        return null;
    }

    /// <summary>
    /// The Gherkin dialect for a configured language: the name itself when Gherkin has it (<c>de</c>,
    /// <c>en-au</c>, <c>zh-CN</c>; case-insensitive), else its language part (<c>de-DE</c> → <c>de</c>), as
    /// Reqnroll falls back to the neutral culture. Null when neither exists.
    /// </summary>
    public static string? ResolveDialect(string? language)
    {
        if (string.IsNullOrWhiteSpace(language)) return null;
        var name = language.Trim();
        var dialects = Dialects.Value;
        var exact = dialects.Keys.FirstOrDefault(k => string.Equals(k, name, StringComparison.OrdinalIgnoreCase));
        if (exact is not null) return exact;
        var dash = name.IndexOf('-');
        if (dash <= 0) return null;
        var neutral = name[..dash];
        return dialects.Keys.FirstOrDefault(k => string.Equals(k, neutral, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>Every Gherkin dialect → its Feature keywords, from the parser package's own language table.</summary>
    private static readonly Lazy<IReadOnlyDictionary<string, string[]>> Dialects = new(() =>
    {
        var map = new Dictionary<string, string[]>(StringComparer.Ordinal);
        try
        {
            using var stream = typeof(global::Gherkin.Parser).Assembly.GetManifestResourceStream("Gherkin.gherkin-languages.json");
            if (stream is null) return map;
            using var doc = System.Text.Json.JsonDocument.Parse(stream);
            foreach (var dialect in doc.RootElement.EnumerateObject())
                if (dialect.Value.TryGetProperty("feature", out var feature))
                    map[dialect.Name] = feature.EnumerateArray().Select(k => k.GetString() ?? string.Empty).ToArray();
        }
        catch
        {
            // No table: configured languages still resolve to nothing and English still parses.
        }
        return map;
    });

    private static readonly System.Text.RegularExpressions.Regex OpeningLine =
        new(@"^\s*([^#@\s][^:\n]*):", System.Text.RegularExpressions.RegexOptions.Multiline | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    private static string? OpeningKeyword(string content)
        => OpeningLine.Match(content) is { Success: true } m ? m.Groups[1].Value.Trim() : null;

    private static ParsedFeature? ParseWith(string content, string language)
    {
        try
        {
            var doc = new global::Gherkin.Parser().Parse(
                new global::Gherkin.TokenScanner(new StringReader(content)), new global::Gherkin.TokenMatcher(language));
            var feature = doc.Feature;
            if (feature is null) return null;

            var scenarios = new List<ParsedScenario>();
            CollectScenarios(feature.Children, scenarios);

            return new ParsedFeature(
                feature.Name ?? string.Empty,
                feature.Description ?? string.Empty,
                feature.Tags.Select(t => t.Name).ToList(),
                scenarios);
        }
        catch
        {
            return null;
        }
    }

    private static void CollectScenarios(IEnumerable<GherkinAst.IHasLocation> children, List<ParsedScenario> into)
    {
        foreach (var child in children)
        {
            switch (child)
            {
                case GherkinAst.Scenario sc:
                    into.Add(ToScenario(sc));
                    break;
                case GherkinAst.Rule rule:
                    CollectScenarios(rule.Children, into); // scenarios may be nested under a Rule
                    break;
                // Background steps are shared setup, not a scenario — skipped for now.
            }
        }
    }

    private static ParsedScenario ToScenario(GherkinAst.Scenario sc)
    {
        var examples = sc.Examples?.ToList() ?? new List<GherkinAst.Examples>();
        var isOutline = examples.Count > 0;
        var exampleRows = examples.Sum(e => e.TableBody?.Count() ?? 0);

        var steps = sc.Steps.Select(st => new ParsedStep(
            Keyword: (st.Keyword ?? string.Empty).Trim(),
            Text: st.Text ?? string.Empty,
            HasDocString: st.Argument is GherkinAst.DocString,
            HasDataTable: st.Argument is GherkinAst.DataTable,
            Line: st.Location.Line)).ToList();

        return new ParsedScenario(
            Name: sc.Name ?? string.Empty,
            Kind: isOutline ? "scenario_outline" : "scenario",
            OwnTags: sc.Tags.Select(t => t.Name).ToList(),
            ExampleRowCount: exampleRows,
            Line: sc.Location.Line,
            Steps: steps);
    }
}
