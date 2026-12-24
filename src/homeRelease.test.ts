import { describe, expect, it } from "vitest";
import { homeRelease, ReleaseInfo } from "./homeRelease";

const TODAY = "2026-12-24";
const of = (r: Partial<ReleaseInfo>, mediaType: "movie" | "tv" = "movie") =>
  homeRelease({ mediaType, releases: { first: null, cinema: null, digital: null, physical: null, ...r } }, TODAY);

describe("homeRelease", () => {
  it("says nothing once it is out on digital or disc", () => {
    expect(of({ cinema: "2026-10-01", digital: "2026-12-24" })).toBeNull();
    expect(of({ cinema: "2026-10-01", digital: "2027-02-01", physical: "2026-12-01" })).toBeNull();
  });
  it("gives the date when one is scheduled", () => {
    expect(of({ cinema: "2026-10-01", digital: "2027-01-12" })).toMatchObject({ status: "dated", digital: "2027-01-12" });
  });
  it("only guesses for recent movies without a date", () => {
    expect(of({ cinema: "2026-11-20" })?.status).toBe("undated");
    expect(of({ first: "2026-11-20" })?.status).toBe("undated");
    expect(of({ cinema: "1994-05-01" })).toBeNull();
    expect(of({})).toBeNull();
  });
  it("knows movies that haven't opened yet", () => {
    expect(of({ cinema: "2027-03-05" })).toMatchObject({ status: "unreleased", cinema: "2027-03-05" });
  });
  it("ignores TV shows", () => {
    expect(of({ cinema: "2027-03-05" }, "tv")).toBeNull();
  });
});
