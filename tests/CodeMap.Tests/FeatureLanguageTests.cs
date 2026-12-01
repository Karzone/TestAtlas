using TestAtlas.Core.Features;
using TestAtlas.Core.Storage;
using Xunit;

namespace TestAtlas.Tests;

/// <summary>
/// Feature files in other languages. Reqnroll and SpecFlow let a project set its feature language once, in
/// <c>reqnroll.json</c> / <c>specflow.json</c> / <c>App.config</c>, instead of a <c># language:</c> header in every
/// file; before, such files failed to parse and their scenarios were missing from the map.
/// </summary>
public sealed class FeatureLanguageTests
{
    private const string German =
        "Funktionalität: Anmeldung\n\n  Szenario: Erfolgreich\n    Angenommen ich bin auf der Anmeldeseite\n    Dann sehe ich mein Konto\n";

    // ---- the parser ---------------------------------------------------------------------------------

    [Theory]
    [InlineData("de-DE")]   // a culture, as reqnroll.json holds it: falls back to the neutral dialect
    [InlineData("de")]      // a Gherkin dialect name
    [InlineData("DE")]      // case does not matter
    public void Configured_language_parses_a_file_without_a_header(string configured)
    {
        var f = GherkinFeatureParser.Parse(German, configured);
        Assert.NotNull(f);
        Assert.Equal("Anmeldung", f.Name);
        var steps = Assert.Single(f.Scenarios).Steps;
        Assert.Equal(new[] { "Angenommen", "Dann" }, steps.Select(s => s.Keyword));
        Assert.Equal("ich bin auf der Anmeldeseite", steps[0].Text);
    }

    [Fact]
    public void Without_configuration_the_language_is_found_from_the_Feature_keyword()
    {
        var de = GherkinFeatureParser.Parse(German);
        Assert.Equal("Anmeldung", de?.Name);

        var ru = GherkinFeatureParser.Parse("Функция: русский язык\n\n  Сценарий: первый\n    Дано шаг\n    И ещё шаг\n");
        Assert.NotNull(ru);
        Assert.Equal(new[] { "Дано", "И" }, ru.Scenarios[0].Steps.Select(s => s.Keyword));
    }

    [Fact]
    public void A_language_header_in_the_file_wins_over_the_configuration()
    {
        var fr = GherkinFeatureParser.Parse("# language: fr\nFonctionnalité: Panier\n  Scénario: vide\n    Soit un panier vide\n", "de-DE");
        Assert.Equal("un panier vide", fr?.Scenarios[0].Steps[0].Text);
        Assert.Equal("Soit", fr?.Scenarios[0].Steps[0].Keyword);
    }

    [Fact]
    public void An_English_file_still_parses_in_a_project_configured_for_another_language()
        => Assert.Equal("Checkout", GherkinFeatureParser.Parse("Feature: Checkout\n  Scenario: s\n    Given a step\n", "de-DE")?.Name);

    [Theory]
    [InlineData("Feature: x\n  Scenario: y\n    Given a\n    \"\"\"\n    never closed\n")] // English opening keyword: no dialect hunt
    [InlineData("Scenario: outside any feature\n  Given a\n")]
    [InlineData("Funktionalität: kaputt\n  Szenario: s\n    Angenommen a\n    \"\"\"\n    nie geschlossen\n")] // broken in its own dialect too
    [InlineData("")]
    public void A_broken_file_is_still_an_error(string content)
    {
        Assert.Null(GherkinFeatureParser.Parse(content));
        Assert.Null(GherkinFeatureParser.Parse(content, "de-DE"));
    }

    [Theory]
    [InlineData("de-DE", "de")]
    [InlineData("de", "de")]
    [InlineData("en-AU", "en-au")]   // Gherkin has the regional dialect itself
    [InlineData("fr-CA", "fr")]
    [InlineData("zh-cn", "zh-CN")]
    [InlineData("xx-YY", null)]      // not a dialect: the caller warns and reads English
    [InlineData("", null)]
    [InlineData(null, null)]
    public void Configured_languages_resolve_to_Gherkin_dialects(string? configured, string? dialect)
        => Assert.Equal(dialect, GherkinFeatureParser.ResolveDialect(configured));

    // ---- the project configuration -----------------------------------------------------------------

    [Fact]
    public void Reads_reqnroll_json_with_comments_and_trailing_commas()
    {
        using var dir = new TempDir();
        File.WriteAllText(dir.File("reqnroll.json"), "{\n  // comment\n  \"Language\": { \"Feature\": \"de-AT\", },\n}");
        Assert.Equal(("de-AT", "reqnroll.json"), FeatureLanguageConfig.Read(dir.Path));
    }

    [Fact]
    public void Reads_specflow_json_and_reqnroll_json_wins()
    {
        using var dir = new TempDir();
        File.WriteAllText(dir.File("specflow.json"), "{ \"language\": { \"feature\": \"nl\" } }");
        Assert.Equal(("nl", "specflow.json"), FeatureLanguageConfig.Read(dir.Path));
        File.WriteAllText(dir.File("reqnroll.json"), "{ \"language\": { \"feature\": \"es\" } }");
        Assert.Equal(("es", "reqnroll.json"), FeatureLanguageConfig.Read(dir.Path));
    }

    [Fact]
    public void Reads_the_legacy_SpecFlow_App_config()
    {
        using var dir = new TempDir();
        File.WriteAllText(dir.File("App.config"),
            "<?xml version=\"1.0\"?><configuration><specFlow><language feature=\"pl-PL\" /></specFlow></configuration>");
        Assert.Equal(("pl-PL", "App.config"), FeatureLanguageConfig.Read(dir.Path));
    }

    [Theory]
    [InlineData("{ \"bindingAssemblies\": [] }")]       // no language section
    [InlineData("{ \"language\": { \"binding\": \"de-DE\" } }")] // the binding culture is not the feature language
    [InlineData("{ \"language\": \"de-DE\" }")]
    [InlineData("not json at all")]
    public void No_or_unreadable_configuration_means_none(string json)
    {
        using var dir = new TempDir();
        File.WriteAllText(dir.File("reqnroll.json"), json);
        Assert.Null(FeatureLanguageConfig.Read(dir.Path));
    }

    // ---- end to end ---------------------------------------------------------------------------------

    [Fact]
    public void A_localized_solution_indexes_fully()
    {
        using var temp = new TempDir();
        var db = temp.File("map.db");
        var (code, _, stderr) = CliRunner.Index(Path.Combine(FixturePaths.FixturesDir(), "LocalizedSolution.sln"), db, "--quiet");
        Assert.True(code == 0, stderr);

        var doc = MapReader.Read(db);
        Assert.Empty(doc.Diagnostics);
        Assert.Equal(new[] { "Anmeldung", "Panier" }, doc.Features.Select(f => f.Name).OrderBy(n => n, StringComparer.Ordinal));
        Assert.Equal(3, doc.Scenarios.Count);
        Assert.Contains(doc.Scenarios, s => s.Name == "Falsches Passwort" && s.Tags == "@negativ");
        Assert.Equal(8, doc.ScenarioSteps.Count);
        Assert.Equal(new[] { "Alors", "Angenommen", "Dann", "Soit", "Wenn" },
            doc.ScenarioSteps.Select(s => s.Keyword).Distinct().OrderBy(k => k, StringComparer.Ordinal));
        Assert.DoesNotContain(doc.Edges, e => e.EdgeKind == "unbound");
        Assert.Equal(8, doc.Edges.Count(e => e.EdgeKind == "binds_to" && e.Confidence == "exact"));
        Assert.Empty(MapContract.Check(db).Findings);
    }

    [Fact]
    public void An_unknown_configured_language_is_a_warning_and_English_still_parses()
    {
        using var temp = new TempDir();
        var project = Path.Combine(temp.Path, "Proj");
        Directory.CreateDirectory(Path.Combine(project, "Features"));
        File.WriteAllText(Path.Combine(project, "Proj.csproj"),
            "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        File.WriteAllText(Path.Combine(project, "Steps.cs"), "namespace P { public class Steps { public void Go() { } } }");
        File.WriteAllText(Path.Combine(project, "reqnroll.json"), "{ \"language\": { \"feature\": \"xx-YY\" } }");
        File.WriteAllText(Path.Combine(project, "Features", "a.feature"), "Feature: English\n  Scenario: s\n    Given a step\n");

        var db = temp.File("map.db");
        CliRunner.Index(Path.Combine(project, "Proj.csproj"), db, "--quiet");
        var doc = MapReader.Read(db);
        Assert.Equal("English", Assert.Single(doc.Features).Name);
        var warning = Assert.Single(doc.Diagnostics, d => d.Code == "feature_language_unknown");
        Assert.Equal("warning", warning.Severity);
        Assert.Contains("xx-YY", warning.Message);
    }
}
