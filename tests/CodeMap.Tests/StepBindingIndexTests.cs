using System.Text;
using System.Text.RegularExpressions;
using TestAtlas.Core.Binding;
using Xunit;

namespace TestAtlas.Tests;

/// <summary>
/// <see cref="StepBindingIndex"/> must answer exactly as <see cref="StepMatcher.Match(ScenarioStepInput, IReadOnlyList{CompiledBinding})"/>
/// does — same bindings, same order, same captured arguments — or the map changes. Proved two ways: the literal
/// reader on hand-picked patterns (including every construct it must refuse), and a seeded differential test over
/// many thousands of random pattern / step pairs built from the constructs that could fool it.
/// </summary>
public sealed class StepBindingIndexTests
{
    [Theory]
    [InlineData("^the user (\\d+) logs in now$", "the user ", " logs in now")]
    [InlineData("^I have \\d+ cukes in my belly$", "I have ", " cukes in my belly")]
    [InlineData("^abc?d$", "ab", "ab")]                       // c is optional: it leaves the prefix
    [InlineData("^item\\(s\\)$", "item(s)", "item(s)")]       // escaped parentheses are literal
    [InlineData("^a\\.b \\#c$", "a.b #c", "a.b #c")]
    [InlineData("^x(?:yz)?w$", "x", "x")]                    // a group never contributes
    [InlineData("^go [a-z]+ now$", "go ", " now")]
    [InlineData("^ab{2}c$", "a", "a")]                        // b{2}: the quantified atom leaves the run
    [InlineData("^a{b}c$", "a{b}c", "a{b}c")]                 // not a quantifier: literal braces
    [InlineData("^ab{2,}c$", "a", "a")]
    [InlineData("^ab+?c$", "a", "a")]                         // lazy quantifier
    [InlineData("pay (\\d+) euros", "", " euros")]            // unanchored: no prefix, still a required literal
    [InlineData("^\\s*hello$", "", "hello")]
    [InlineData("^(?:a|b) c$", "", " c")]                     // alternation inside a group is fine
    public void Literals_are_read(string pattern, string prefix, string longest)
    {
        var (p, l) = RegexLiterals.Analyze(pattern, RegexOptions.CultureInvariant);
        Assert.Equal(prefix, p);
        Assert.Equal(longest, l);
    }

    [Theory]
    [InlineData("^a$|^b$")]                 // top-level alternation: branches share nothing
    [InlineData("^(?i)hello$")]             // inline options change case-sensitivity
    [InlineData("^(?=x)xy$")]               // lookaround
    [InlineData("^(?<n>a)b$")]              // named group
    [InlineData("^a\\x41b$")]               // escape with an argument
    [InlineData("^a\\u0041b$")]
    [InlineData("^(a)\\1b$")]               // back-reference
    [InlineData("^(a)\\k<1>b$")]
    [InlineData("^\\p{L}abc$")]
    [InlineData("^a(b$")]                   // unbalanced
    [InlineData("^a[bc$")]
    [InlineData("abcdefghij{foo|bar}")]     // a literal '{' does not hide the top-level '|' (found in playwright-bdd)
    public void Unreadable_patterns_yield_nothing(string pattern)
    {
        var (p, l) = RegexLiterals.Analyze(pattern, RegexOptions.CultureInvariant);
        Assert.Equal(string.Empty, p);
        Assert.Null(l);
    }

    [Fact]
    public void Case_insensitive_options_yield_nothing()
        => Assert.Equal((string.Empty, (string?)null), RegexLiterals.Analyze("^abc$", RegexOptions.IgnoreCase));

    // ---- differential: index == naive ----------------------------------------------------------------------

    private static readonly string[] Words = { "the", "user", "cart", "item", "logs", "in", "a", "ab", "is", "empty", "x" };

    private static readonly string[] RegexTokens =
    {
        "the", "user", "cart", "item", " ", " ", " ", "s", "a", "ab", "\\d+", "(\\d+)", "(\\w+)", "\\s*", ".*", "(.+?)",
        "s?", "(?:s)?", "(a|b)", "[ab]", "[^x]", "\\.", "\\(", "\\)", "{2}", "+", "+?", "?", "\\b", "x{1,2}", "(?:the|a)",
        "\"([^\"]*)\"", "#", "-", "\\-", "(?i)", "|", "$", "^", "\\x61", "(a)\\1",
        "{", "}", "{a|b}", "{ab}", "{1,}", "a{", "{x|", // literal braces vs quantifiers — a literal '{' once hid a '|'
    };

    private static readonly string[] CukeTokens =
    {
        "the", "user", "cart", "item", " ", " ", "{int}", "{string}", "{word}", "{}", "{float}", "item(s)", "a/b", "\\(", "\\{", "#",
    };

    private static readonly string[] TextTokens =
    {
        "the", "user", "cart", "item", "items", "logs", "in", "a", "b", "ab", "abb", "s", "x", "xx", " ", " ", " ", "1", "42",
        "-3", "4.5", ".", "(", ")", "\"q\"", "'w'", "#", "-", "THE", "Cart", "{", "}", "a}", "{a", "b}",
    };

    [Fact]
    public void Index_answers_exactly_as_the_naive_matcher()
    {
        var random = new Random(20261130);
        var compared = 0;
        var withLiterals = 0;

        for (var set = 0; set < 300; set++)
        {
            var anchor = set % 3 != 0; // a third of the sets use cucumber-js (unanchored) regex semantics
            var bindings = new List<CompiledBinding>();
            for (var b = 0; b < 25; b++)
            {
                var cuke = random.Next(4) == 0;
                var expr = Compose(random, cuke ? CukeTokens : RegexTokens, random.Next(1, 7));
                var compiled = StepMatcher.Compile(
                    new StepBinding(BindingKeyword.Given, expr, cuke ? ExpressionKind.CucumberExpression : ExpressionKind.Regex, $"{set}:{b}"),
                    anchor);
                if (compiled is null) continue;
                bindings.Add(compiled);
                if (RegexLiterals.Analyze(compiled.Pattern.ToString(), compiled.Pattern.Options).Longest is not null) withLiterals++;
            }

            var index = new StepBindingIndex(bindings);
            for (var t = 0; t < 70; t++)
            {
                // Half the texts are drawn near a binding's own expression so that matches actually happen.
                var text = t % 2 == 0 && bindings.Count > 0
                    ? Mutate(random, bindings[random.Next(bindings.Count)].Binding.Expression)
                    : Compose(random, TextTokens, random.Next(1, 9));
                var step = new ScenarioStepInput(StepKeyword.Given, text);
                var naive = StepMatcher.Match(step, bindings);
                var fast = index.Match(step);
                Assert.True(Same(naive, fast),
                    $"step \"{text}\": naive [{Describe(naive)}] vs index [{Describe(fast)}] over {string.Join(" ‖ ", bindings.Select(x => x.Pattern))}");
                compared++;
            }
        }

        Assert.True(compared >= 20000, $"compared {compared}");
        Assert.True(withLiterals > 1000, $"the literal filter must actually be exercised; patterns with literals: {withLiterals}");
    }

    [Fact]
    public void Index_matches_in_binding_order_with_captures()
    {
        var bindings = new[]
        {
            StepMatcher.Compile(new StepBinding(BindingKeyword.Given, "^the cart has (\\d+) items?$", ExpressionKind.Regex, "1"))!,
            StepMatcher.Compile(new StepBinding(BindingKeyword.Given, "the cart has {int} item(s)", ExpressionKind.CucumberExpression, "2"))!,
            StepMatcher.Compile(new StepBinding(BindingKeyword.Given, "^the user logs in$", ExpressionKind.Regex, "3"))!,
        };
        var r = new StepBindingIndex(bindings).Match(new ScenarioStepInput(StepKeyword.Given, "the cart has 3 items"));
        Assert.Equal(MatchConfidence.Ambiguous, r.Confidence);
        Assert.Equal(new[] { "1", "2" }, r.Matches.Select(m => m.Binding.Reference));
        Assert.All(r.Matches, m => Assert.Equal(new[] { "3" }, m.Parameters));
    }

    // Unbounded repetition. Two of them in one random pattern can backtrack exponentially on a non-matching text,
    // which only measures the regex engine; one per pattern keeps every construct in play and the test fast.
    private static readonly HashSet<string> Unbounded = new() { "\\d+", "(\\d+)", "(\\w+)", "\\s*", ".*", "(.+?)", "+", "+?", "{1,}", "{}", "{string}", "{word}" };

    private static string Compose(Random r, string[] tokens, int count)
    {
        var sb = new StringBuilder();
        var unbounded = false;
        for (var i = 0; i < count; i++)
        {
            var token = tokens[r.Next(tokens.Length)];
            while (unbounded && Unbounded.Contains(token)) token = tokens[r.Next(tokens.Length)];
            unbounded |= Unbounded.Contains(token);
            sb.Append(token);
        }
        return sb.ToString();
    }

    /// <summary>Text derived from an expression: placeholders and metacharacters replaced by plausible values.</summary>
    private static string Mutate(Random r, string expression)
    {
        var s = expression
            .Replace("{int}", r.Next(2) == 0 ? "42" : "-3").Replace("{float}", "4.5").Replace("{word}", "cart")
            .Replace("{string}", "\"q\"").Replace("{}", "anything").Replace("\\d+", "7").Replace("(\\d+)", "12")
            .Replace("(\\w+)", "word").Replace("\\s*", r.Next(2) == 0 ? "" : " ").Replace("\\.", ".").Replace("\\(", "(")
            .Replace("\\)", ")").Replace("\\-", "-").Replace("(?i)", "").Replace("^", "").Replace("$", "").Replace("\\b", "");
        if (r.Next(3) == 0) s = Words[r.Next(Words.Length)] + " " + s;
        if (r.Next(3) == 0) s += " " + Words[r.Next(Words.Length)];
        return s;
    }

    private static bool Same(MatchResult a, MatchResult b)
        => a.Confidence == b.Confidence
           && a.Matches.Count == b.Matches.Count
           && a.Matches.Zip(b.Matches).All(p => p.First.Binding.Reference == p.Second.Binding.Reference
                                                && p.First.Parameters.SequenceEqual(p.Second.Parameters));

    private static string Describe(MatchResult r) => string.Join(",", r.Matches.Select(m => m.Binding.Reference));
}
