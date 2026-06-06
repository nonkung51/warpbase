// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Unit tests for CLI key generation (random secret + HS256 anon/service_role
// JWTs). The cross-package contract — that these verify under the Worker's own
// verifier — is asserted in the server suite (test/unit/cli.test.ts).

import { describe, expect, it } from "vitest";
import { generateApiKeys, generateSecret, localApiKeys, LOCAL_JWT_SECRET } from "../src/keys";

/** Decode a JWT payload (base64url) without verifying the signature. */
function payload(jwt: string): Record<string, unknown> {
  const part = jwt.split(".")[1]!;
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
}

describe("generateSecret", () => {
  it("returns a long base64url secret", () => {
    const s = generateSecret();
    expect(s.length).toBeGreaterThan(40);
    expect(s).not.toMatch(/[+/=]/);
  });

  it("produces distinct secrets each call", () => {
    expect(generateSecret()).not.toBe(generateSecret());
  });
});

describe("generateApiKeys", () => {
  it("mints anon + service_role JWTs with the expected claims", async () => {
    const { anonKey, serviceRoleKey } = await generateApiKeys("a-secret-at-least-32-characters-long!!");
    expect(anonKey.split(".")).toHaveLength(3);
    expect(serviceRoleKey.split(".")).toHaveLength(3);

    const anon = payload(anonKey);
    expect(anon.role).toBe("anon");
    expect(anon.iss).toBe("warpbase");
    expect((anon.exp as number) - (anon.iat as number)).toBeGreaterThan(60 * 60 * 24 * 365);

    expect(payload(serviceRoleKey).role).toBe("service_role");
  });

  it("honors a custom issuer", async () => {
    const { anonKey } = await generateApiKeys("another-secret-at-least-32-chars-long!!", "myproj");
    expect(payload(anonKey).iss).toBe("myproj");
  });
});

describe("localApiKeys", () => {
  it("derives fixed well-known keys from the local secret", async () => {
    const a = await localApiKeys();
    const b = await localApiKeys();
    expect(a.anonKey).toBe(b.anonKey); // deterministic
    expect(payload(a.anonKey).role).toBe("anon");
    expect(LOCAL_JWT_SECRET.length).toBeGreaterThanOrEqual(32);
  });
});
