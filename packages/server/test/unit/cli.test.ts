// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Cross-package contract: the CLI's generated anon/service_role keys must verify
// under the Worker's own JWT verifier (same HS256 secret). The CLI's other pure
// logic (output parsing, config templating) is unit-tested in the cli package.

import { describe, expect, it } from "vitest";
import { generateApiKeys, generateSecret } from "../../../cli/src/keys";
import { verifyJWT } from "../../src/shared/jwt";

describe("cli/keys — generation verifies under the Worker's verifier", () => {
  it("generates a non-trivial random secret", () => {
    const a = generateSecret();
    expect(a.length).toBeGreaterThan(40);
    expect(a).not.toMatch(/[+/=]/); // base64url
  });

  it("mints anon + service_role keys that verify with the Worker's verifier", async () => {
    const secret = "unit-test-secret-at-least-32-characters-long!";
    const { anonKey, serviceRoleKey } = await generateApiKeys(secret);

    const anon = await verifyJWT(anonKey, secret);
    expect(anon.role).toBe("anon");
    expect(anon.iss).toBe("warpbase");
    expect(anon.exp! - anon.iat!).toBeGreaterThan(60 * 60 * 24 * 365);

    const svc = await verifyJWT(serviceRoleKey, secret);
    expect(svc.role).toBe("service_role");

    // A key signed with the right secret must NOT verify under a different one.
    await expect(verifyJWT(anonKey, "the-wrong-secret-the-wrong-secret!!")).rejects.toThrow();
  });
});
