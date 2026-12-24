import { describe, expect, it } from "vitest";
import { SearchResult } from "./api";
import { DEFAULT_ADVANCED, episodeQueries, matchesMovie, normTitle, Prefs, rankEpisodeReleases, rankReleases, setBlocked } from "./rank";
import { parseRelease } from "./parse";

const dune = { title: "Dune - Parte due", originalTitle: "Dune: Part Two", altTitles: ["Dune: Parte Due", "Dune 2"], year: 2024, runtime: 167 };
const prefs: Prefs = { audioLanguage: "any", subtitleLanguage: "none", resolution: "1080p", sizeMode: "balanced", maxSizeGb: 0, ...DEFAULT_ADVANCED };

const r = (fileName: string, gb: number, seeds: number): SearchResult => ({
  fileName,
  fileSize: Math.round(gb * 1e9),
  nbSeeders: seeds,
  nbLeechers: 0,
  fileUrl: `magnet:${fileName}`,
  descrLink: "",
  siteUrl: "",
  engineName: "mock",
});

const RESULTS = [
  r("Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DV.HDR.HEVC.TrueHD.Atmos.7.1.ITA.ENG-GRP", 78, 120),
  r("Dune.Parte.Due.2024.iTA-ENG.WEBDL.1080p.x264-CYB", 5.2, 340),
  r("Dune Part Two 2024 1080p WEB-DL x265 10bit DDP5.1 ENG Sub ITA", 2.9, 800),
  r("Dune.Part.Two.2024.720p.WEBRip.x264.AAC-YTS", 1.4, 1500),
  r("Dune.Part.Two.2024.HDCAM.x264", 1.1, 3000),
  r("Dune.1984.1080p.BluRay.x264.ITA.ENG-GRP", 9.1, 60),
  r("Dune.Prophecy.S01E03.1080p.WEB.h264.ENG", 2.1, 210),
  r("Dune.Part.Two.2024.1080p.BluRay.x264-DEAD", 12, 0),
];

describe("title matching", () => {
  it("normalises", () => {
    expect(normTitle("Dune: Part Two")).toBe("dune part two");
    expect(normTitle("Rocky II")).toBe("rocky 2");
    expect(normTitle("Amélie")).toBe("amelie");
  });
  it("matches localized, original and alternative titles, rejects others", () => {
    expect(matchesMovie(parseRelease("Dune.Parte.Due.2024.1080p"), dune)).toBe(true);
    expect(matchesMovie(parseRelease("Dune.2.2024.1080p"), dune)).toBe(true);
    expect(matchesMovie(parseRelease("Dune.1984.1080p"), dune)).toBe(false);
    expect(matchesMovie(parseRelease("Dune.Part.Two.2023.1080p"), dune)).toBe(true); // ±1 year
    expect(matchesMovie(parseRelease("Dune.Prophecy.S01E01.1080p"), dune)).toBe(false);
  });
});

describe("rankReleases", () => {
  it("drops CAM, dead, other titles and TV; caps resolution", () => {
    const out = rankReleases(RESULTS, dune, prefs);
    const names = out.ranked.map((x) => x.fileName);
    expect(names).not.toContain(RESULTS[4].fileName); // CAM
    expect(names).not.toContain(RESULTS[7].fileName); // 0 seeds
    expect(names).not.toContain(RESULTS[0].fileName); // 2160p above 1080p pref
    expect(out.ranked.every((x) => x.p.resolution !== "2160p")).toBe(true);
    expect(out.otherCount).toBe(4);
  });

  it("balanced 1080p picks a well-seeded 1080p", () => {
    const best = rankReleases(RESULTS, dune, prefs).ranked[0];
    expect(best.p.resolution).toBe("1080p");
    expect(best.fileName).toBe(RESULTS[2].fileName); // 800 seeds, HEVC, sensible size
  });

  it("Italian audio is a hard requirement", () => {
    const out = rankReleases(RESULTS, dune, { ...prefs, audioLanguage: "it" });
    expect(out.ranked.length).toBe(1);
    expect(out.ranked[0].fileName).toBe(RESULTS[1].fileName);
    expect(out.ranked[0].reasons[0]).toBe("Italian audio");
  });

  it("English audio accepts untagged scene releases, rejects ITA-only", () => {
    const itaOnly = r("Dune.Part.Two.2024.1080p.WEBDL.ITA.AC3", 3, 100);
    const names = rankReleases([...RESULTS, itaOnly], dune, { ...prefs, audioLanguage: "en", resolution: "any" }).ranked.map((x) => x.fileName);
    expect(names).toContain(RESULTS[3].fileName); // untagged YTS
    expect(names).toContain(RESULTS[2].fileName); // ENG tagged
    expect(names).not.toContain(itaOnly.fileName);
  });

  it("best quality with 'any' resolution prefers the remux", () => {
    const best = rankReleases(RESULTS, dune, { ...prefs, resolution: "any", sizeMode: "best", dynamicRange: "any" }).ranked[0];
    expect(best.p.source).toBe("Remux");
  });

  it("prefer SDR ranks HDR down without excluding it", () => {
    const hdrOnly = [RESULTS[0]];
    expect(rankReleases(hdrOnly, dune, { ...prefs, resolution: "any" }).ranked.length).toBe(1);
    const best = rankReleases(RESULTS, dune, { ...prefs, resolution: "any", sizeMode: "best" }).ranked[0];
    expect(best.p.hdr.length).toBe(0);
  });

  it("small prefers the smallest decent file", () => {
    const best = rankReleases(RESULTS, dune, { ...prefs, resolution: "any", sizeMode: "small" }).ranked[0];
    expect(best.fileSize).toBeLessThan(3e9);
  });

  it("subtitle preference boosts releases that list them", () => {
    const out = rankReleases(RESULTS, dune, { ...prefs, subtitleLanguage: "it" });
    expect(out.ranked[0].fileName).toBe(RESULTS[2].fileName);
    expect(out.ranked[0].reasons).toContain("Italian subtitles");
  });

  it("reports which preference blocks everything", () => {
    const out = rankReleases(RESULTS, dune, { ...prefs, audioLanguage: "de" });
    expect(out.ranked).toEqual([]);
    expect(out.blockers[0]).toEqual({ pref: "audioLanguage", wouldMatch: 3 });
    const out2 = rankReleases(RESULTS, dune, { ...prefs, maxSizeGb: 1 });
    expect(out2.blockers.map((b) => b.pref)).toContain("maxSizeGb");
  });

  it("estimates bitrate from runtime", () => {
    const x = rankReleases(RESULTS, dune, prefs).ranked.find((y) => y.fileName === RESULTS[1].fileName)!;
    expect(x.mbps).toBeCloseTo((5.2e9 * 8) / (167 * 60) / 1e6, 2);
  });
});

describe("advanced filters", () => {
  const mk = (fileName: string, nbSeeders = 50) => ({ fileName, fileSize: 6e9, nbSeeders, nbLeechers: 1, fileUrl: fileName, descrLink: "", siteUrl: "", engineName: "x" });
  const R = [
    mk("Dune.Part.Two.2024.1080p.BluRay.x264.DTS-HD.MA.7.1-A"),
    mk("Dune.Part.Two.2024.1080p.WEB-DL.DDP5.1.Atmos.HDR10.x265.10bit-B"),
    mk("Dune.Part.Two.2024.1080p.WEB-DL.DV.H.265-C"),
    mk("Dune.Part.Two.2024.1080p.WEBRip.AAC.2.0.x264-D", 3),
  ];
  const run = (over: Partial<Prefs>) => rankReleases(R as never, { title: "Dune: Part Two", originalTitle: "Dune: Part Two", altTitles: [], year: 2024, runtime: 166 }, { ...prefs, ...over });
  const groups = (over: Partial<Prefs>) => run(over).ranked.map((r) => r.fileName.slice(-1)).sort().join("");

  it("filters by HDR, codec, source, audio, bit depth, seeds", () => {
    expect(groups({ dynamicRange: "sdr" })).toBe("AD");
    expect(groups({ dynamicRange: "hdr" })).toBe("B");
    expect(groups({ dynamicRange: "dv" })).toBe("C");
    expect(groups({ codec: "HEVC" })).toBe("BC");
    expect(groups({ source: "bluray" })).toBe("A");
    expect(groups({ source: "webdl" })).toBe("BC");
    expect(groups({ audioFormat: "surround" })).toBe("AB");
    expect(groups({ audioFormat: "lossless" })).toBe("A");
    expect(groups({ audioFormat: "atmos" })).toBe("B");
    expect(groups({ bitDepth: "10" })).toBe("B");
    expect(groups({ minSeeds: 10 })).toBe("ABC");
  });

  it("suggests dropping the advanced filter that blocks everything", () => {
    const out = run({ codec: "AV1" });
    expect(out.ranked).toHaveLength(0);
    expect(out.blockers[0]).toEqual({ pref: "codec", wouldMatch: 4 });
  });

  it("ranks Dolby-Vision-only releases down unless asked for", () => {
    const order = run({}).ranked.map((r) => r.fileName.slice(-1));
    expect(order.indexOf("C")).toBeGreaterThan(order.indexOf("B"));
    expect(run({}).ranked.find((r) => r.fileName.endsWith("C"))!.reasons.join()).toMatch(/Dolby Vision only/);
  });
});

describe("TV episode ranking", () => {
  const mk = (fileName: string, fileSize = 1.5e9, nbSeeders = 40) => ({ fileName, fileSize, nbSeeders, nbLeechers: 1, fileUrl: fileName, descrLink: "", siteUrl: "", engineName: "x" });
  const show = { title: "The Bear", originalTitle: "The Bear", altTitles: [], year: 2022, runtime: 30 };
  const R = [
    mk("The.Bear.S03E05.1080p.WEB.h264-ETHEL"),
    mk("The.Bear.S03E06.1080p.WEB.h264-ETHEL"),
    mk("The Bear S03 1080p WEB-DL x265 [10 episodes]", 12e9, 80),
    mk("The.Bear.S02E05.1080p.WEB.h264-ETHEL"),
    mk("The.Bear.S03E01-E10.1080p.WEB.h264-GRP", 15e9),
    mk("Bear.Grylls.S03E05.1080p.WEB"),
  ];
  it("finds the episode, ranges containing it and season packs", () => {
    const out = rankEpisodeReleases(R as never, show, 3, 5, prefs, 10);
    expect(out.singles.map((r) => r.fileName).sort()).toEqual(["The.Bear.S03E01-E10.1080p.WEB.h264-GRP", "The.Bear.S03E05.1080p.WEB.h264-ETHEL"]);
    expect(out.packs.map((r) => r.fileName)).toEqual(["The Bear S03 1080p WEB-DL x265 [10 episodes]"]);
  });
  it("ranks singles, ranges and packs together on the per-episode size", () => {
    const out = rankEpisodeReleases(R as never, show, 3, 5, prefs, 10);
    expect(out.best).toHaveLength(3);
    const pack = out.best.find((r) => r.fileName.includes("[10 episodes]"))!;
    expect(pack.pack).toBe(true);
    expect(out.best.find((r) => r.fileName.includes("E01-E10"))!.pack).toBe(true);
    expect(out.best.find((r) => r.fileName.includes("S03E05"))!.pack).toBe(false);
    // 80 seeds and 1.2 GB per episode beat 40 seeds at 1.5 GB in Fastest mode
    expect(rankEpisodeReleases(R as never, show, 3, 5, { ...prefs, sizeMode: "fastest" }, 10).best[0].fileName).toBe(pack.fileName);
  });
  it("whole season: packs only", () => {
    const out = rankEpisodeReleases(R as never, show, 3, null, prefs, 10);
    expect(out.singles).toHaveLength(0);
    expect(out.packs).toHaveLength(1);
  });
  it("queries", () => {
    expect(episodeQueries(show, 3, 5)).toEqual(["The Bear S03E05", "The Bear S03"]);
  });
});

describe("fastest mode", () => {
  it("prefers many seeders and a smaller file", () => {
    const mk = (fileName: string, fileSize: number, nbSeeders: number) => ({ fileName, fileSize, nbSeeders, nbLeechers: 1, fileUrl: fileName, descrLink: "", siteUrl: "", engineName: "x" });
    const R = [
      mk("Dune.Part.Two.2024.1080p.BluRay.x264-BIG", 14e9, 40),
      mk("Dune.Part.Two.2024.1080p.WEB-DL.x265-FAST", 2.5e9, 900),
      mk("Dune.Part.Two.2024.1080p.WEB-DL.x264-MID", 6e9, 100),
    ];
    const movie = { title: "Dune: Part Two", originalTitle: "Dune: Part Two", altTitles: [], year: 2024, runtime: 166 };
    expect(rankReleases(R as never, movie, { ...prefs, sizeMode: "fastest" }).ranked[0].fileName).toMatch(/FAST$/);
  });
});

describe("blocklist", () => {
  it("never picks a blocked release, whatever its spelling", () => {
    const before = rankReleases(RESULTS, dune, prefs).ranked[0].fileName;
    setBlocked([before.replace(/\./g, " ").toUpperCase()]);
    try {
      const out = rankReleases(RESULTS, dune, prefs);
      expect(out.ranked.some((x) => x.fileName === before)).toBe(false);
      expect(out.ranked[0]).toBeDefined();
    } finally {
      setBlocked([]);
    }
    expect(rankReleases(RESULTS, dune, prefs).ranked[0].fileName).toBe(before);
  });
});

describe("release priority", () => {
  const mk = (fileName: string, gb: number, nbSeeders: number) => ({ fileName, fileSize: gb * 1e9, nbSeeders, nbLeechers: 1, fileUrl: fileName, descrLink: "", siteUrl: "", engineName: "x" });
  const movie = { title: "Dune: Part Two", originalTitle: "Dune: Part Two", altTitles: [], year: 2024, runtime: 166 };
  // the biggest file has far more seeds: the priority must still decide
  const R = [
    mk("Dune.Part.Two.2024.1080p.BluRay.x264-BIG", 14, 2500),
    mk("Dune.Part.Two.2024.1080p.WEB-DL.x264-MID", 6, 300),
    mk("Dune.Part.Two.2024.1080p.WEB-DL.x264-SMALL", 2.2, 60),
  ];
  it("smallest picks the smallest well-seeded file", () => {
    expect(rankReleases(R as never, movie, { ...prefs, sizeMode: "small" }).ranked[0].fileName).toMatch(/SMALL$/);
  });
  it("best quality picks the biggest bitrate", () => {
    const flipped = [mk("Dune.Part.Two.2024.1080p.BluRay.x264-BIG", 14, 60), mk("Dune.Part.Two.2024.1080p.WEB-DL.x264-SMALL", 2.2, 2500)];
    expect(rankReleases(flipped as never, movie, { ...prefs, sizeMode: "best" }).ranked[0].fileName).toMatch(/BIG$/);
  });
  it("still avoids nearly dead releases", () => {
    const dead = [mk("Dune.Part.Two.2024.1080p.WEB-DL.x264-TINY", 1.5, 1), ...R];
    expect(rankReleases(dead as never, movie, { ...prefs, sizeMode: "small" }).ranked[0].fileName).not.toMatch(/TINY$/);
  });
});

describe("titles that look like something else", () => {
  const m = (title: string, year: number, runtime = 120) => ({ title, originalTitle: title, altTitles: [], year, runtime });
  const any: Prefs = { ...prefs, resolution: "any" as Prefs["resolution"] };
  it.each([
    ["Blade Runner 2049", 2017, "Blade.Runner.2049.2017.1080p.BluRay.x264-GRP"],
    ["Wonder Woman 1984", 2020, "Wonder.Woman.1984.2020.1080p.WEB-DL.x264-GRP"],
    ["The Italian Job", 2003, "The.Italian.Job.2003.1080p.BluRay.x264-GRP"],
    ["Madame Web", 2024, "Madame.Web.2024.1080p.WEB-DL.x264-GRP"],
    ["A Complete Unknown", 2024, "A.Complete.Unknown.2024.1080p.WEB-DL.x264-GRP"],
    ["Cam", 2018, "Cam.2018.1080p.WEB-DL.x264-GRP"],
  ])("%s", (title, year, name) => {
    expect(rankReleases([r(name, 6, 100)], m(title, year), any).ranked.map((x) => x.fileName)).toEqual([name]);
  });
  it("still tells the 1982 and 2017 Blade Runner apart", () => {
    expect(rankReleases([r("Blade.Runner.1982.1080p.BluRay.x264-GRP", 6, 100)], m("Blade Runner 2049", 2017), any).ranked).toEqual([]);
  });
});
