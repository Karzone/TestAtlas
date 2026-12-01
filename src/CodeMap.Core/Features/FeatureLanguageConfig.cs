using System.Text.Json;
using System.Xml.Linq;

namespace TestAtlas.Core.Features;

/// <summary>
/// The feature-file language a project configures for its runner, so files without a <c># language:</c> header
/// parse in the right Gherkin dialect. Read, in order, the way the runners read them:
/// <list type="bullet">
/// <item><c>reqnroll.json</c> — <c>{ "language": { "feature": "de-DE" } }</c> (Reqnroll);</item>
/// <item><c>specflow.json</c> — the same shape (SpecFlow 3+);</item>
/// <item><c>App.config</c> — <c>&lt;specFlow&gt;&lt;language feature="de-DE" /&gt;&lt;/specFlow&gt;</c> (SpecFlow 2).</item>
/// </list>
/// Comments and trailing commas in the JSON are tolerated, as the runners tolerate them. A missing,
/// unreadable or silent file is not an error: the answer is null and features parse as English.
/// </summary>
public static class FeatureLanguageConfig
{
    private static readonly JsonDocumentOptions Lenient = new()
    {
        CommentHandling = JsonCommentHandling.Skip,
        AllowTrailingCommas = true,
    };

    /// <summary>The configured feature language for the project in <paramref name="projectDir"/>, and the file that set it.</summary>
    public static (string Language, string Source)? Read(string projectDir)
    {
        foreach (var name in new[] { "reqnroll.json", "specflow.json" })
            if (FromJson(Path.Combine(projectDir, name)) is { } language)
                return (language, name);

        return FromAppConfig(Path.Combine(projectDir, "App.config")) is { } legacy ? (legacy, "App.config") : null;
    }

    private static string? FromJson(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            using var doc = JsonDocument.Parse(File.ReadAllText(path), Lenient);
            return doc.RootElement.ValueKind == JsonValueKind.Object
                   && TryGetProperty(doc.RootElement, "language", out var language)
                   && language.ValueKind == JsonValueKind.Object
                   && TryGetProperty(language, "feature", out var feature)
                   && feature.ValueKind == JsonValueKind.String
                   && feature.GetString() is { Length: > 0 } value
                ? value.Trim()
                : null;
        }
        catch
        {
            return null;
        }
    }

    private static string? FromAppConfig(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            var root = XDocument.Load(path).Root;
            var attribute = root?.Element("specFlow")?.Element("language")?.Attribute("feature")?.Value;
            return string.IsNullOrWhiteSpace(attribute) ? null : attribute.Trim();
        }
        catch
        {
            return null;
        }
    }

    /// <summary>Property lookup ignoring case: the runners' own JSON binding is case-insensitive.</summary>
    private static bool TryGetProperty(JsonElement element, string name, out JsonElement value)
    {
        foreach (var property in element.EnumerateObject())
            if (string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase))
            {
                value = property.Value;
                return true;
            }
        value = default;
        return false;
    }
}
