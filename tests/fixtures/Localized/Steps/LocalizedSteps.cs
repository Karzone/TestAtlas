using Reqnroll;

namespace Fixture.Localized.Steps
{
    [Binding]
    public class AnmeldungSteps
    {
        [Given("ich bin auf der Anmeldeseite")]
        public void AufDerAnmeldeseite() { }

        [When("ich mich als {string} anmelde")]
        public void Anmelden(string benutzer) { }

        [When("ich mich als {string} mit falschem Passwort anmelde")]
        public void FalschesPasswort(string benutzer) { }

        [Then("sehe ich mein Konto")]
        public void Konto() { }

        [Then("sehe ich den Fehler {string}")]
        public void Fehler(string meldung) { }
    }

    [Binding]
    public class PanierSteps
    {
        [Given("un panier vide")]
        public void PanierVide() { }

        [Then("le total est de {int} euros")]
        public void Total(int euros) { }
    }
}
