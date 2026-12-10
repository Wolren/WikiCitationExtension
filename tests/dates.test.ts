import { describe, it, expect } from "vitest";
import { normalizeDate } from "../src/lib/dates";

describe("normalizeDate", () => {
  it("normalizes ISO date (YYYY-MM-DD)", () => {
    expect(normalizeDate("2024-03-15")).toBe("15 March 2024");
  });

  it("normalizes ISO month (YYYY-MM)", () => {
    expect(normalizeDate("2024-03")).toBe("March 2024");
  });

  it("normalizes Month DD, YYYY", () => {
    expect(normalizeDate("March 15, 2024")).toBe("15 March 2024");
  });

  it("normalizes DD Month YYYY (already close)", () => {
    expect(normalizeDate("15 March 2024")).toBe("15 March 2024");
  });

  it("normalizes DD month YYYY with lowercase month", () => {
    expect(normalizeDate("15 march 2024")).toBe("15 March 2024");
  });

  it("normalizes Month YYYY", () => {
    expect(normalizeDate("March 2024")).toBe("March 2024");
  });

  it("keeps bare year", () => {
    expect(normalizeDate("2024")).toBe("2024");
  });

  it("keeps already normalized date", () => {
    expect(normalizeDate("15 February 2024")).toBe("15 February 2024");
  });

  it("normalizes month abbreviations", () => {
    expect(normalizeDate("2024-01-05")).toBe("5 January 2024");
    expect(normalizeDate("2024-12-25")).toBe("25 December 2024");
  });

  it("returns original string for unrecognized formats", () => {
    expect(normalizeDate("some random string")).toBe("some random string");
  });

  it("normalizes Sept abbreviation", () => {
    expect(normalizeDate("Sept 2023")).toBe("September 2023");
    expect(normalizeDate("Sept. 2023")).toBe("September 2023");
    expect(normalizeDate("15 Sept. 2023")).toBe("15 September 2023");
  });

  it("rejects impossible calendar dates (no phantom normalization)", () => {
    expect(normalizeDate("2024-02-31")).toBe("2024-02-31");
    expect(normalizeDate("2024-13-01")).toBe("2024-13-01");
    expect(normalizeDate("2024-00-10")).toBe("2024-00-10");
    expect(normalizeDate("31 February 2024")).toBe("31 February 2024");
    expect(normalizeDate("February 31, 2024")).toBe("February 31, 2024");
  });

  it("accepts valid leap-year dates", () => {
    expect(normalizeDate("2024-02-29")).toBe("29 February 2024");
    // 2023 is not a leap year — must stay untouched
    expect(normalizeDate("2023-02-29")).toBe("2023-02-29");
  });
});
