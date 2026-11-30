using System.Text;
using System.Text.RegularExpressions;

namespace TestAtlas.Core.Binding;

/// <summary>A <see cref="StepBinding"/> with its expression precompiled to an anchored regex.</summary>
public sealed record CompiledBinding(StepBinding Binding, Regex Pattern);

/// <summary>The keyword a scenario step is spoken with, after And/But have been resolved.</summary>
public enum StepKeyword
{
    Given,
    When,
    Then
}

/// <summary>
/// The keyword a binding attribute declares — retained as metadata (it is the attribute the author
/// wrote). It does NOT scope matching: Reqnroll/SpecFlow ignore the keyword when resolving a step to
/// a definition, so the matcher does too. <see cref="StepDefinition"/> is the explicit
/// keyword-neutral attribute; in practice all four match a step of any keyword.
/// </summary>
public enum BindingKeyword
{
    Given,
    When,
    Then,
    StepDefinition
}

/// <summary>How a binding's expression text should be interpreted.</summary>
public enum ExpressionKind
{
    Regex,
    CucumberExpression
}

/// <summary>The confidence of a step→binding resolution (spec §5.2, <c>binds_to</c>).</summary>
public enum MatchConfidence
{
    /// <summary>No binding matched. Recorded as an <c>unbound</c> diagnostic row.</summary>
    Unbound,

    /// <summary>Exactly one binding matched.</summary>
    Exact,

    /// <summary>More than one binding matched — all are recorded.</summary>
    Ambiguous
}

/// <summary>
/// One binding attribute on a step-definition method. A method decorated with both
/// <c>[Given]</c> and <c>[When]</c> yields two <see cref="StepBinding"/> values — the caller
/// expands per-attribute; the matcher treats each independently (spec §5.1).
/// </summary>
/// <param name="Keyword">The attribute keyword (Given/When/Then/StepDefinition).</param>
/// <param name="Expression">The raw expression text as written in source.</param>
/// <param name="Kind">Whether <paramref name="Expression"/> is a regex or a cucumber expression.</param>
/// <param name="Reference">
/// Opaque caller-supplied label (e.g. "Class.Method#0") echoed back on a match so the caller can
/// tie the result to a StepDefinition entity. The matcher never interprets it.
/// </param>
public sealed record StepBinding(
    BindingKeyword Keyword,
    string Expression,
    ExpressionKind Kind,
    string Reference = "");

/// <summary>The scenario step being resolved (spec §5.1, ScenarioStep).</summary>
/// <param name="Keyword">Effective keyword — And/But already resolved (see <see cref="StepKeywords.Resolve"/>).</param>
/// <param name="Text">The step text (without the leading keyword).</param>
public sealed record ScenarioStepInput(StepKeyword Keyword, string Text);

/// <summary>A single binding that matched a step, with the parameter values captured from the text.</summary>
public sealed record BindingMatch(StepBinding Binding, IReadOnlyList<string> Parameters);

/// <summary>The outcome of matching one step against a set of candidate bindings.</summary>
public sealed record MatchResult(MatchConfidence Confidence, IReadOnlyList<BindingMatch> Matches)
{
    public static readonly MatchResult Unbound =
        new(MatchConfidence.Unbound, Array.Empty<BindingMatch>());
}

/// <summary>Helpers for turning raw Gherkin keywords into an effective <see cref="StepKeyword"/>.</summary>
public static class StepKeywords
{
    /// <summary>
    /// Resolve a raw step keyword to its effective binding keyword. Given/When/Then map directly;
    /// And/But/* inherit the previous primary keyword (Gherkin semantics). A leading And/But with
    /// no previous primary defaults to Given.
    /// </summary>
    public static StepKeyword Resolve(string rawKeyword, StepKeyword? previousPrimary)
    {
        var k = (rawKeyword ?? string.Empty).Trim().TrimEnd(':').ToLowerInvariant();
        return k switch
        {
            "given" => StepKeyword.Given,
            "when" => StepKeyword.When,
            "then" => StepKeyword.Then,
            // And / But / * and anything unrecognised inherit the running primary keyword.
            _ => previousPrimary ?? StepKeyword.Given
        };
    }
}

/// <summary>
/// The pure step-binding matcher (spec §5.2 <c>binds_to</c>). No Roslyn, no SQLite, no IO — input
/// is a step plus candidate bindings; output is the matches with a confidence. This is the heart
/// of "does the mapping work", so it is deliberately dependency-free and exhaustively tested. It
/// is NOT wired into the indexing pipeline in slice 1 — slice 2 does that; here it only has to
/// exist and be correct.
/// </summary>
public static class StepMatcher
{
    /// <summary>
    /// Match one scenario step against a set of candidate bindings. Returns every binding whose
    /// keyword is compatible and whose expression matches the whole step text; the confidence is
    /// Unbound (0 matches), Exact (1) or Ambiguous (&gt;1).
    /// </summary>
    public static MatchResult Match(ScenarioStepInput step, IEnumerable<StepBinding> bindings)
    {
        if (bindings is null) throw new ArgumentNullException(nameof(bindings));
        // Compile on the fly (dropping ones that fail to compile), then match. For hot paths that
        // reuse the same binding set across many steps, precompile once with Compile and use the
        // compiled overload instead.
        var compiled = bindings.Select(Compile).Where(c => c is not null).Select(c => c!).ToList();
        return Match(step, compiled);
    }

    /// <summary>Precompile a binding to its anchored regex once, for reuse across many steps.</summary>
    public static CompiledBinding? Compile(StepBinding binding) => Compile(binding, anchorRegex: true);

    /// <summary>
    /// Precompile a binding. <paramref name="anchorRegex"/> says how a <em>regex</em> expression matches: anchored
    /// to the whole step text (Reqnroll / SpecFlow, the default) or found anywhere in it (cucumber-js and
    /// playwright-bdd, where <c>/cart/</c> matches "the cart is empty"). A map records which in its
    /// <c>step_regex_match</c> meta key — see <see cref="AnchorsRegex"/>. Cucumber expressions are always whole-text.
    /// </summary>
    public static CompiledBinding? Compile(StepBinding binding, bool anchorRegex)
    {
        if (binding is null) return null;
        var regex = TryBuildRegex(binding, anchorRegex);
        return regex is null ? null : new CompiledBinding(binding, regex);
    }

    /// <summary>The map's regex semantics: <c>meta.step_regex_match</c> = <c>unanchored</c> turns anchoring off.</summary>
    public static bool AnchorsRegex(IReadOnlyDictionary<string, string> meta)
        => !(meta.TryGetValue("step_regex_match", out var v) && string.Equals(v, "unanchored", StringComparison.Ordinal));

    /// <summary>Match a step against precompiled bindings (the scalable path).</summary>
    public static MatchResult Match(ScenarioStepInput step, IReadOnlyList<CompiledBinding> compiled)
    {
        if (step is null) throw new ArgumentNullException(nameof(step));
        if (compiled is null) throw new ArgumentNullException(nameof(compiled));

        var text = step.Text ?? string.Empty;
        var matches = new List<BindingMatch>();

        foreach (var cb in compiled)
        {
            // Keyword-AGNOSTIC on purpose. Reqnroll/SpecFlow (following Cucumber) do NOT consider the
            // Given/When/Then keyword when resolving a step to a definition — a [When]-attributed
            // method binds a Given/Then/And step of the same text ("Keywords are not taken into
            // account when looking for a step definition", Reqnroll docs). Filtering on keyword here
            // made ~86% of real And-steps falsely "unbound". See specs/codemap-indexer.md §5.2.
            if (TryMatch(cb, text) is { } match)
                matches.Add(match);
        }

        return Result(matches);
    }

    internal static BindingMatch? TryMatch(CompiledBinding cb, string text)
    {
        var m = cb.Pattern.Match(text);
        if (!m.Success)
            return null;

        var parameters = new List<string>(Math.Max(0, m.Groups.Count - 1));
        for (var g = 1; g < m.Groups.Count; g++)
        {
            if (m.Groups[g].Success)
                parameters.Add(m.Groups[g].Value);
        }

        return new BindingMatch(cb.Binding, parameters);
    }

    internal static MatchResult Result(List<BindingMatch> matches)
    {
        var confidence = matches.Count switch
        {
            0 => MatchConfidence.Unbound,
            1 => MatchConfidence.Exact,
            _ => MatchConfidence.Ambiguous
        };

        return new MatchResult(confidence, matches);
    }

    private static Regex? TryBuildRegex(StepBinding binding, bool anchorRegex)
    {
        try
        {
            var pattern = binding.Kind == ExpressionKind.CucumberExpression
                ? CucumberExpression.ToRegex(binding.Expression)
                : anchorRegex ? AnchorRegex(binding.Expression ?? string.Empty) : binding.Expression ?? string.Empty;

            // Culture-invariant so matching is deterministic across machines/locales.
            return new Regex(pattern, RegexOptions.CultureInvariant);
        }
        catch (ArgumentException)
        {
            // Invalid regex/expression → treat as non-matching, never throw (spec G2 spirit).
            return null;
        }
    }

    /// <summary>
    /// A step-definition regex must match the whole step text (Reqnroll/SpecFlow anchor implicitly).
    /// Add <c>^</c>/<c>$</c> only when the author has not already anchored, so existing anchors and
    /// alternation like <c>^a$|^b$</c> are preserved.
    /// </summary>
    internal static string AnchorRegex(string pattern)
    {
        var p = pattern;
        if (!p.StartsWith("^", StringComparison.Ordinal)) p = "^" + p;
        if (!p.EndsWith("$", StringComparison.Ordinal)) p += "$";
        return p;
    }
}

/// <summary>
/// Converts the supported subset of Cucumber Expressions to an anchored .NET regex. Supported:
/// typed parameters (<c>{int} {float} {word} {string} {}</c> and any <c>{custom}</c>), optional
/// text (<c>(s)</c> → optional), alternation on whitespace-delimited words (<c>a/b</c>), and
/// backslash escaping of <c>{ } ( ) / \</c>. Unsupported constructs degrade to literal text rather
/// than throwing.
/// </summary>
internal static class CucumberExpression
{
    public static string ToRegex(string expression)
    {
        var expr = expression ?? string.Empty;
        var sb = new StringBuilder();
        sb.Append('^');

        // Split into whitespace-delimited segments; a single space in the expression is a literal
        // space in the output. Alternation (a/b) binds within one segment (Cucumber semantics).
        var segments = expr.Split(' ');
        for (var i = 0; i < segments.Length; i++)
        {
            if (i > 0) sb.Append(' '); // literal space between segments
            sb.Append(ConvertSegment(segments[i]));
        }

        sb.Append('$');
        return sb.ToString();
    }

    private static string ConvertSegment(string segment)
    {
        // Alternation splits a segment on unescaped '/'. One alternative → no wrapper.
        var alternatives = SplitUnescaped(segment, '/');
        if (alternatives.Count == 1)
            return ConvertAlternative(alternatives[0]);

        var parts = alternatives.Select(ConvertAlternative);
        return "(?:" + string.Join("|", parts) + ")";
    }

    private static string ConvertAlternative(string text)
    {
        var sb = new StringBuilder();
        var i = 0;
        while (i < text.Length)
        {
            var c = text[i];
            switch (c)
            {
                case '\\':
                    // Escaped literal: emit the next char escaped for regex.
                    if (i + 1 < text.Length)
                    {
                        sb.Append(Regex.Escape(text[i + 1].ToString()));
                        i += 2;
                    }
                    else
                    {
                        sb.Append("\\\\");
                        i++;
                    }
                    break;

                case '{':
                    {
                        var close = text.IndexOf('}', i + 1);
                        if (close < 0) { sb.Append("\\{"); i++; break; }
                        var name = text.Substring(i + 1, close - i - 1);
                        sb.Append(ParameterPattern(name));
                        i = close + 1;
                        break;
                    }

                case '(':
                    {
                        var close = text.IndexOf(')', i + 1);
                        if (close < 0) { sb.Append("\\("); i++; break; }
                        var inner = text.Substring(i + 1, close - i - 1);
                        // Optional text: convert inner literally, wrap as optional non-capturing group.
                        sb.Append("(?:").Append(ConvertAlternative(inner)).Append(")?");
                        i = close + 1;
                        break;
                    }

                default:
                    sb.Append(Regex.Escape(c.ToString()));
                    i++;
                    break;
            }
        }

        return sb.ToString();
    }

    private static string ParameterPattern(string name) => name switch
    {
        "int" => "(-?\\d+)",
        "float" or "double" or "bigdecimal" => "(-?\\d*\\.?\\d+)",
        "word" => "([^\\s]+)",
        // As official Cucumber Expressions (JS and .NET): a backslash escapes the quote inside the string.
        "string" => "(\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*')",
        // Anonymous {} and any custom/unknown type: capture a non-empty run (non-greedy so
        // trailing literals in the same expression still bind).
        _ => "(.+?)"
    };

    /// <summary>Split on an unescaped delimiter, keeping escapes intact within the parts.</summary>
    private static List<string> SplitUnescaped(string s, char delimiter)
    {
        var parts = new List<string>();
        var current = new StringBuilder();
        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            if (c == '\\' && i + 1 < s.Length)
            {
                current.Append(c).Append(s[i + 1]);
                i++;
                continue;
            }

            if (c == delimiter)
            {
                parts.Add(current.ToString());
                current.Clear();
            }
            else
            {
                current.Append(c);
            }
        }

        parts.Add(current.ToString());
        return parts;
    }
}

/// <summary>
/// A set of compiled bindings indexed for matching many steps — the same answers as
/// <see cref="StepMatcher.Match(ScenarioStepInput, IReadOnlyList{CompiledBinding})"/>, without trying every regex
/// on every step.
///
/// Binding a whole suite is steps × definitions regex runs: on a reference-scale solution (60k steps, 4k step
/// definitions) that was 77% of index time. From each compiled pattern this reads two literals every match must
/// contain — its anchored literal <b>prefix</b> (<c>^the user </c>) and its <b>longest required literal</b>
/// (<c> logs in</c>) — and tries a regex only on steps that start with the one and contain the other. Both are
/// necessary conditions, so the result is identical by construction; a pattern whose literals cannot be read
/// safely (top-level alternation, inline options such as <c>(?i)</c>) gets none and is always tried. Matches come
/// back in the original binding order.
/// </summary>
public sealed class StepBindingIndex
{
    private readonly IReadOnlyList<CompiledBinding> _bindings;
    private readonly string?[] _required;                       // longest required literal per binding, or null
    private readonly Dictionary<string, List<int>> _byPrefix;   // anchored literal prefix → binding indices
    private readonly int[] _prefixLengths;                      // the distinct prefix lengths, for lookup
    private readonly List<int> _unprefixed;                     // bindings with no usable prefix

    public StepBindingIndex(IReadOnlyList<CompiledBinding> compiled)
    {
        _bindings = compiled ?? throw new ArgumentNullException(nameof(compiled));
        _required = new string?[compiled.Count];
        _byPrefix = new Dictionary<string, List<int>>(StringComparer.Ordinal);
        _unprefixed = new List<int>();

        for (var i = 0; i < compiled.Count; i++)
        {
            var (prefix, longest) = RegexLiterals.Analyze(compiled[i].Pattern.ToString(), compiled[i].Pattern.Options);
            _required[i] = longest;
            if (prefix.Length == 0)
                _unprefixed.Add(i);
            else if (_byPrefix.TryGetValue(prefix, out var list))
                list.Add(i);
            else
                _byPrefix[prefix] = new List<int> { i };
        }

        _prefixLengths = _byPrefix.Keys.Select(k => k.Length).Distinct().OrderBy(n => n).ToArray();
    }

    public MatchResult Match(ScenarioStepInput step)
    {
        if (step is null) throw new ArgumentNullException(nameof(step));
        var text = step.Text ?? string.Empty;

        var candidates = new List<int>(_unprefixed);
        foreach (var length in _prefixLengths)
        {
            if (length > text.Length) break;
            if (_byPrefix.TryGetValue(text.Substring(0, length), out var list))
                candidates.AddRange(list);
        }
        candidates.Sort(); // the original binding order, as the unindexed matcher returns it

        var matches = new List<BindingMatch>();
        foreach (var i in candidates)
        {
            if (_required[i] is { } literal && !text.Contains(literal, StringComparison.Ordinal))
                continue;
            if (StepMatcher.TryMatch(_bindings[i], text) is { } match)
                matches.Add(match);
        }

        return StepMatcher.Result(matches);
    }
}

/// <summary>
/// Reads the literal text a .NET regex requires of every match, conservatively: when in doubt it reports less.
/// </summary>
internal static class RegexLiterals
{
    /// <summary>
    /// <c>Prefix</c>: the literal run right after a leading <c>^</c> (empty if none). <c>Longest</c>: the longest
    /// literal run outside every group, class and quantifier (null if none). Both are empty / null for a pattern
    /// with a top-level <c>|</c> (its branches need not share literals) or any inline construct other than
    /// <c>(?:</c> — <c>(?i)</c> changes case-sensitivity, lookarounds change what "contains" means.
    /// </summary>
    public static (string Prefix, string? Longest) Analyze(string pattern, RegexOptions options)
    {
        const RegexOptions safe = RegexOptions.CultureInvariant | RegexOptions.Compiled;
        if ((options & ~safe) != 0) return (string.Empty, null);

        // Any "(?" other than "(?:" — inline options, lookarounds, named groups — and we read nothing. (An escaped
        // "\\(?" also lands here: a needless bail, never a wrong literal.)
        for (var j = pattern.IndexOf("(?", StringComparison.Ordinal); j >= 0; j = pattern.IndexOf("(?", j + 1, StringComparison.Ordinal))
            if (j + 2 >= pattern.Length || pattern[j + 2] != ':')
                return (string.Empty, null);

        var runs = new List<string>();
        var current = new System.Text.StringBuilder();
        var prefix = string.Empty;
        var i = 0;
        var depth = 0;
        var collectingPrefix = pattern.StartsWith('^');
        if (collectingPrefix) i = 1;
        var lastAtomLiteral = false;

        void EndRun()
        {
            if (collectingPrefix) { prefix = current.ToString(); collectingPrefix = false; }
            if (current.Length > 0) runs.Add(current.ToString());
            current.Clear();
            lastAtomLiteral = false;
        }

        while (i < pattern.Length)
        {
            var c = pattern[i];

            if (depth > 0)
            {
                if (c == '\\') { i += 2; continue; }
                if (c == '[') { i = SkipClass(pattern, i); if (i < 0) return (string.Empty, null); continue; }
                if (c == '(') depth++;
                else if (c == ')') depth--;
                i++;
                continue;
            }

            switch (c)
            {
                case '\\':
                    if (i + 1 >= pattern.Length) return (string.Empty, null);
                    var next = pattern[i + 1];
                    if (char.IsLetterOrDigit(next) || next == '_' || next > 127)
                    {
                        // Escapes with arguments (\x41 \u0041 \cA \p{L} \k<1> \1): their argument is not literal text.
                        if (char.IsDigit(next) || "xucpPk".IndexOf(next) >= 0) return (string.Empty, null);
                        EndRun();                                                             // \d \w \s \b \t … : not a literal
                    }
                    else { current.Append(next); lastAtomLiteral = true; }                    // \. \( \\ \  : the character itself
                    i += 2;
                    break;
                case '(':
                    EndRun(); depth++; i++;
                    break;
                case ')':
                    return (string.Empty, null); // unbalanced at top level: give up
                case '[':
                    EndRun(); i = SkipClass(pattern, i); if (i < 0) return (string.Empty, null);
                    break;
                case '|':
                    return (string.Empty, null);
                case '.': case '^': case '$':
                    EndRun(); i++;
                    break;
                case '{' when QuantifierLength(pattern, i) == 0:
                    // .NET reads a '{' that does not open {n}, {n,} or {n,m} as a literal brace — and keeps scanning,
                    // so a '|' after it (abc{foo|bar}) is still seen as the top-level alternation it is.
                    current.Append(c); lastAtomLiteral = true; i++;
                    break;
                case '?': case '*': case '+': case '{':
                    // A quantifier makes the atom before it optional or repeatable: that atom leaves the run.
                    if (lastAtomLiteral && current.Length > 0) current.Length--;
                    var wasPrefix = collectingPrefix;
                    EndRun();
                    if (wasPrefix) collectingPrefix = false;
                    i += c == '{' ? QuantifierLength(pattern, i) : 1;
                    if (i < pattern.Length && (pattern[i] == '?' || pattern[i] == '+')) i++; // lazy / possessive suffix
                    break;
                default:
                    current.Append(c); lastAtomLiteral = true; i++;
                    break;
            }
        }
        if (depth != 0) return (string.Empty, null);
        EndRun();

        var longest = runs.Where(r => r.Length > 0).OrderByDescending(r => r.Length).FirstOrDefault();
        return (prefix, longest);
    }

    private static readonly Regex Quantifier = new(@"\G\{\d+(?:,\d*)?\}", RegexOptions.CultureInvariant);

    /// <summary>Length of the {n} / {n,} / {n,m} quantifier at <paramref name="start"/>; 0 when the '{' is a literal.</summary>
    private static int QuantifierLength(string pattern, int start)
    {
        var m = Quantifier.Match(pattern, start);
        return m.Success ? m.Length : 0;
    }

    /// <summary>Index just past the character class starting at <paramref name="start"/>, or -1 if it never closes.</summary>
    private static int SkipClass(string pattern, int start)
    {
        var i = start + 1;
        if (i < pattern.Length && pattern[i] == '^') i++;
        if (i < pattern.Length && pattern[i] == ']') i++; // a leading ] is literal
        while (i < pattern.Length)
        {
            if (pattern[i] == '\\') { i += 2; continue; }
            if (pattern[i] == ']') return i + 1;
            i++;
        }
        return -1;
    }
}
