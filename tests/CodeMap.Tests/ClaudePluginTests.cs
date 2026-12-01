using Xunit;

namespace TestAtlas.Tests;

/// <summary>
/// The Claude Code plugin under <c>claude-plugin/</c> ships its own copy of <c>scripts/check-map-age.py</c>,
/// because a plugin hook may only reference files inside the plugin root. Two copies drift unless
/// something refuses to let them; this does.
/// </summary>
public sealed class ClaudePluginTests
{
    private static string RepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "TestAtlas.sln")))
            dir = dir.Parent;
        return dir?.FullName ?? throw new InvalidOperationException("TestAtlas.sln not found above the test binary");
    }

    [Fact]
    public void The_plugins_copy_of_the_staleness_checker_is_byte_identical_to_the_canonical_one()
    {
        var root = RepoRoot();
        var canonical = File.ReadAllBytes(Path.Combine(root, "scripts", "check-map-age.py"));
        var copy = File.ReadAllBytes(Path.Combine(root, "claude-plugin", "scripts", "check-map-age.py"));
        Assert.True(canonical.AsSpan().SequenceEqual(copy),
            "claude-plugin/scripts/check-map-age.py differs from scripts/check-map-age.py; copy the canonical file over it.");
    }

    [Fact]
    public void The_marketplace_entry_and_the_plugin_manifest_agree_on_the_name()
    {
        // A mismatch makes `claude plugin install testatlas@testatlas` report the plugin as not found.
        var root = RepoRoot();
        using var market = System.Text.Json.JsonDocument.Parse(File.ReadAllText(Path.Combine(root, ".claude-plugin", "marketplace.json")));
        using var manifest = System.Text.Json.JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "claude-plugin", ".claude-plugin", "plugin.json")));
        var entry = market.RootElement.GetProperty("plugins")[0];
        Assert.Equal(manifest.RootElement.GetProperty("name").GetString(), entry.GetProperty("name").GetString());
        Assert.Equal("./claude-plugin", entry.GetProperty("source").GetString());
    }

    [Fact]
    public void The_index_skill_builds_TypeScript_maps_with_paths_and_versions_that_exist()
    {
        // The skill is prose Claude follows, so nothing compiles it: these are the facts in it that can drift.
        var root = RepoRoot();
        var skill = File.ReadAllText(Path.Combine(root, "claude-plugin", "skills", "index", "SKILL.md"));

        Assert.Contains("https://github.com/Karzone/TestAtlas.git", skill);
        Assert.Contains("sparse-checkout set indexers/typescript", skill);
        Assert.True(Directory.Exists(Path.Combine(root, "indexers", "typescript")));

        const string entry = "indexers/typescript/bin/testatlas-ts.js";
        Assert.Contains(entry, skill);
        Assert.True(File.Exists(Path.Combine(root, entry)), $"{entry} is what the skill runs; it must be committed");

        // The Node.js floor the skill states is the one the indexer's package.json enforces.
        using var package = System.Text.Json.JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "indexers", "typescript", "package.json")));
        Assert.Equal("^22.16.0 || >=24.0.0", package.RootElement.GetProperty("engines").GetProperty("node").GetString());
        Assert.Contains("Node.js 22.16 or later in the 22 line, or 24 or later", skill);

        // npm first, under the package's real name and command; the repository clone only as the fallback
        // for when npm has no such package or cannot be reached.
        var name = package.RootElement.GetProperty("name").GetString();
        Assert.True(package.RootElement.GetProperty("bin").TryGetProperty(name!, out _), "the package's command is named after it");
        foreach (var command in new[] { $"npm view {name} version", $"npm install --global {name}", $"npx --yes {name}" })
            Assert.Contains(command, skill);
        Assert.True(skill.IndexOf($"npm install --global {name}", StringComparison.Ordinal) < skill.IndexOf("git clone", StringComparison.Ordinal),
            "the skill offers npm before the repository clone");
    }

    [Fact]
    public void The_skills_and_the_manifest_cover_both_languages()
    {
        var root = RepoRoot();
        foreach (var name in new[] { "index", "report", "testatlas" })
        {
            var text = File.ReadAllText(Path.Combine(root, "claude-plugin", "skills", name, "SKILL.md"));
            var description = text.Split('\n').First(l => l.StartsWith("description:", StringComparison.Ordinal));
            Assert.Contains("TypeScript", description); // the description is what makes a skill trigger
            Assert.Contains(".NET", description);
        }
        Assert.Contains("TypeScript", File.ReadAllText(Path.Combine(root, "claude-plugin", ".claude-plugin", "plugin.json")));
    }

    [Fact]
    public void Every_skill_is_named_after_its_folder_and_offers_the_same_two_installs()
    {
        // A skill whose `name:` differs from its folder is not the slash command the README promises, and a
        // skill that drives the command-line tools must be able to say how to get both of them.
        var skills = Directory.GetDirectories(Path.Combine(RepoRoot(), "claude-plugin", "skills"));
        Assert.Contains(skills, d => Path.GetFileName(d) == "report");
        foreach (var dir in skills)
        {
            var text = File.ReadAllText(Path.Combine(dir, "SKILL.md"));
            Assert.Contains($"name: {Path.GetFileName(dir)}", File.ReadAllLines(Path.Combine(dir, "SKILL.md")));
            Assert.Contains("dotnet tool install --global TestAtlas.Cli", text);
            Assert.Contains("dotnet tool install --global TestAtlas.Mcp", text);
        }
    }
}
