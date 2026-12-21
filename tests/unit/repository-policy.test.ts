import { afterEach, describe, expect, it, vi } from "vitest";

import {
  allowedVisibilityCondition,
  checkRepositoryEligibility,
  getRepositoryPolicy,
  isVisibilityAllowed,
} from "@/server/github-app/repository-policy";

const repo = (visibility: string, archived = false) => ({
  visibility,
  archived,
  removedAt: null,
});

describe("repository policy (decision D1)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("allows private and internal repositories by default", () => {
    vi.stubEnv("PUBLIC_REPOSITORIES_ONLY", "");
    expect(getRepositoryPolicy()).toEqual({ publicRepositoriesOnly: false });
    for (const visibility of ["public", "private", "internal"]) {
      expect(isVisibilityAllowed(visibility)).toBe(true);
      expect(checkRepositoryEligibility(repo(visibility))).toEqual({ eligible: true });
    }
    expect(allowedVisibilityCondition()).toBeUndefined();
  });

  it("goes back to public only when PUBLIC_REPOSITORIES_ONLY is true", () => {
    vi.stubEnv("PUBLIC_REPOSITORIES_ONLY", "true");
    expect(isVisibilityAllowed("public")).toBe(true);
    expect(isVisibilityAllowed("private")).toBe(false);
    expect(isVisibilityAllowed("internal")).toBe(false);
    expect(checkRepositoryEligibility(repo("private"))).toEqual({
      eligible: false,
      reason: "not_public",
    });
    expect(allowedVisibilityCondition()).toBeDefined();
  });

  it("reads an invalid value as public only", () => {
    vi.stubEnv("PUBLIC_REPOSITORIES_ONLY", "yes");
    expect(getRepositoryPolicy()).toEqual({ publicRepositoriesOnly: true });
  });

  it("never allows an unknown visibility", () => {
    expect(isVisibilityAllowed("secret", { publicRepositoriesOnly: false })).toBe(false);
  });

  it("still refuses archived and removed repositories", () => {
    expect(checkRepositoryEligibility(repo("private", true))).toEqual({
      eligible: false,
      reason: "archived",
    });
    expect(
      checkRepositoryEligibility({ ...repo("private"), removedAt: new Date() }),
    ).toEqual({ eligible: false, reason: "removed" });
  });
});
