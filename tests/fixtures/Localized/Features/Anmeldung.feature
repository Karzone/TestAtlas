Funktionalität: Anmeldung
  Kunden melden sich mit E-Mail und Passwort an.

  Szenario: Erfolgreiche Anmeldung
    Angenommen ich bin auf der Anmeldeseite
    Wenn ich mich als "alice" anmelde
    Dann sehe ich mein Konto

  @negativ
  Szenario: Falsches Passwort
    Angenommen ich bin auf der Anmeldeseite
    Wenn ich mich als "alice" mit falschem Passwort anmelde
    Dann sehe ich den Fehler "Ungültige Anmeldedaten"
