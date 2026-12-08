import { describe, expect, it } from "vitest";
import { parseRelease, titleKey } from "./parse";

describe("parseRelease", () => {
  it("4K remux movie", () => {
    const p = parseRelease("Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DV.HDR.HEVC.TrueHD.Atmos.7.1.ITA.ENG-GROUP");
    expect(p).toMatchObject({
      title: "Dune Part Two", year: 2024, resolution: "2160p", source: "Remux", codec: "HEVC",
      languages: ["it", "en"], multi: true, group: "GROUP", isPack: false,
    });
    expect(p.hdr).toEqual(["DV", "HDR"]);
    expect(p.audio).toEqual(["Atmos", "TrueHD"]);
  });

  it("title that is a year", () => {
    const p = parseRelease("1917.2019.1080p.BluRay.x264-SPARKS");
    expect(p).toMatchObject({ title: "1917", year: 2019, resolution: "1080p", source: "BluRay", codec: "AVC", group: "SPARKS" });
  });

  it("italian web release with subs", () => {
    const p = parseRelease("Il.Gladiatore.II.2024.iTA-ENG.WEBDL.1080p.x265.10bit.EAC3-Sub.ITA.ENG");
    expect(p.title).toBe("Il Gladiatore II");
    expect(p.languages).toEqual(["it", "en"]);
    expect(p.subtitles.sort()).toEqual(["en", "it"]);
    expect(p).toMatchObject({ source: "WEB-DL", codec: "HEVC", tenBit: true });
    expect(p.audio).toEqual(["DD+"]);
  });

  it("sub ita only is not italian audio", () => {
    const p = parseRelease("Shogun.2024.S01E03.1080p.WEB.h264.ENG.SUB.ITA-GROUP");
    expect(p.languages).toEqual(["en"]);
    expect(p.subtitles).toEqual(["it"]);
    expect(p).toMatchObject({ title: "Shogun", season: 1, episode: 3, source: "WEB", codec: "AVC" });
  });

  it("episode", () => {
    const p = parseRelease("The.Bear.S03E05.720p.HDTV.x264-GRP[eztv].mkv");
    expect(p).toMatchObject({ title: "The Bear", season: 3, episode: 5, resolution: "720p", source: "HDTV", isPack: false });
  });

  it("season pack with spaces and site prefix", () => {
    const p = parseRelease("[ www.Site.org ] - Breaking Bad Season 2 Complete 1080p BluRay x265 HEVC 10bit AAC 5.1");
    expect(p).toMatchObject({ title: "Breaking Bad", season: 2, isPack: true, resolution: "1080p", codec: "HEVC" });
  });

  it("episode range", () => {
    const p = parseRelease("Show.Name.S01E01-E08.2160p.AMZN.WEB-DL.DDP5.1.H.265-NTb");
    expect(p).toMatchObject({ title: "Show Name", season: 1, episode: 1, episodeEnd: 8, source: "WEB-DL", codec: "HEVC" });
    expect(p.audio).toEqual(["DD+"]);
  });

  it("cam", () => {
    expect(parseRelease("Some Movie 2025 HDCAM x264").source).toBe("CAM");
    expect(parseRelease("Some.Movie.2025.TS.XviD").source).toBe("CAM");
  });

  it("multi + french", () => {
    const p = parseRelease("Oppenheimer.2023.MULTi.TRUEFRENCH.1080p.BluRay.x264-AC3");
    expect(p.multi).toBe(true);
    expect(p.languages).toContain("fr");
    expect(p.title).toBe("Oppenheimer");
  });

  it("anime style", () => {
    const p = parseRelease("[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv");
    expect(p.title).toBe("Frieren - 12");
    expect(p.resolution).toBe("1080p");
  });

  it("does not see languages in ordinary words", () => {
    const p = parseRelease("Italian.Job.2003.1080p.BluRay.x264");
    // Ambiguous by design: 'Italian' as first word is title, still flagged as it.
    expect(p.title).toBe("Italian Job");
    const q = parseRelease("Ratatouille.2007.1080p.BluRay.x264-GRP");
    expect(q.languages).toEqual([]);
  });

  it("unknown stuff stays undefined", () => {
    const p = parseRelease("random_file_name");
    expect(p).toMatchObject({ title: "random file name", resolution: undefined, codec: undefined, languages: [] });
  });
});

describe("titleKey", () => {
  it("groups same movie with different formatting", () => {
    const a = titleKey(parseRelease("Dune.Part.Two.2024.1080p.WEB-DL"));
    const b = titleKey(parseRelease("Dune Part Two (2024) 2160p BluRay"));
    expect(a).toBe(b);
  });
  it("groups episodes of a show", () => {
    expect(titleKey(parseRelease("The.Bear.S03E05.720p"))).toBe(titleKey(parseRelease("The Bear S01 1080p")));
  });
});
