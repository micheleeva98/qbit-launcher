import { describe, expect, it } from "vitest";
import { setUiLang } from "./i18n";
import { translateError } from "./errors";

describe("translateError", () => {
  it("translates backend messages and keeps their details", () => {
    setUiLang("it");
    expect(translateError("Can't reach qBittorrent at http://localhost:8080/. Is it running with the Web UI enabled?")).toBe(
      "Impossibile raggiungere qBittorrent su http://localhost:8080/. È aperto con la Web UI attiva?",
    );
    expect(translateError("Wrong username or password")).toBe("Nome utente o password errati");
    expect(translateError("No it subtitles found on OpenSubtitles for this movie")).toBe("Nessun sottotitolo it trovato su OpenSubtitles per questo film");
    setUiLang("en");
  });
  it("leaves unknown messages alone", () => {
    expect(translateError("something else")).toBe("something else");
  });
});
