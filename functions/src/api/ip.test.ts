import { describe, expect, test } from "bun:test";
import { clientIp, normalizeIp, TRUSTED_HOPS } from "./ip";

// V5 (LLD 5 section 7.2, resolution of conflict 3): the client IP is the last `X-Forwarded-For` entry (minus the
// configured trusted hops), normalized before it is hashed. Gen2 appends the address it observed, so the leftmost
// entry is client-supplied and must never win. This proves the pure parsing only; the front end's behaviour is the
// staging forged-header probe (section 10.5, #42).

describe("V5 normalizeIp", () => {
  test("V5 a bare IPv4 address is kept, leading zeros canonicalized", () => {
    expect(normalizeIp("203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeIp(" 203.000.113.007 ")).toBe("203.0.113.7");
  });

  test("V5 an IPv4 address with a port loses the port", () => {
    expect(normalizeIp("203.0.113.7:4242")).toBe("203.0.113.7");
  });

  test("V5 a bracketed IPv6 address loses its brackets and port and is lowercased", () => {
    expect(normalizeIp("[2001:DB8:1:2:AAAA:BBBB:CCCC:DDDD]:443")).toBe("2001:db8:1:2::");
    expect(normalizeIp("[2001:db8::1]")).toBe("2001:db8:0:0::");
  });

  test("V5 an IPv4-mapped IPv6 address becomes its IPv4 form", () => {
    expect(normalizeIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeIp("[::FFFF:203.0.113.7]")).toBe("203.0.113.7");
  });

  test("V5 every IPv4-mapped and IPv4-compatible spelling maps to the same dotted quad before the /64 reduction", () => {
    // ::ffff:cb00:7107 is ::ffff:203.0.113.7: a proxy that writes hex must not collapse every IPv4 client into one /64.
    expect(normalizeIp("::ffff:cb00:7107")).toBe("203.0.113.7");
    expect(normalizeIp("::FFFF:CB00:7107")).toBe("203.0.113.7");
    expect(normalizeIp("0:0:0:0:0:ffff:cb00:7107")).toBe("203.0.113.7");
    expect(normalizeIp("0:0:0:0:0:ffff:203.0.113.7")).toBe("203.0.113.7");
    // IPv4-compatible (deprecated but emitted by some stacks): ::a.b.c.d, dotted only, so ::1 stays IPv6.
    expect(normalizeIp("::203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeIp("0:0:0:0:0:0:203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeIp("::1")).toBe("0:0:0:0::");
  });

  test("V5 IPv6 is reduced to its /64, so two hosts in one subscriber prefix share a key", () => {
    const a = normalizeIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    const b = normalizeIp("2001:db8:1:2:1:2:3:4");
    const c = normalizeIp("2001:db8:1:3:1:2:3:4");
    expect(a).toBe("2001:db8:1:2::");
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(normalizeIp("::1")).toBe("0:0:0:0::");
    expect(normalizeIp("2001:db8::")).toBe("2001:db8:0:0::");
  });

  test("V5 anything that is not an IP address is null", () => {
    for (const bad of ["", "   ", "not-an-ip", "203.0.113.999", "2001:db8::1::2", "[2001:db8::1", ":::", "1.2.3"]) {
      expect(normalizeIp(bad)).toBeNull();
    }
  });
});

describe("V5 clientIp", () => {
  test("V5 no X-Forwarded-For entry is unresolved (null), never the gen2 socket address", () => {
    // Gen2's socket address is the front end, so a fallback would give every caller one hash and a mass lockout.
    expect(clientIp({}, 0)).toBeNull();
    expect(clientIp({ "x-forwarded-for": "" }, 0)).toBeNull();
    expect(clientIp({ "x-forwarded-for": " , " }, 0)).toBeNull();
  });

  test("V5 with zero hops the last header entry wins, so a spoofed leftmost entry is ignored", () => {
    expect(clientIp({ "x-forwarded-for": "203.0.113.7" }, 0)).toBe("203.0.113.7");
    expect(clientIp({ "x-forwarded-for": "198.51.100.9, 203.0.113.7" }, 0)).toBe("203.0.113.7");
    // The classic spoof: the client sends a leftmost address it chose.
    expect(clientIp({ "x-forwarded-for": "1.1.1.1, 203.0.113.7" }, 0)).not.toBe("1.1.1.1");
  });

  test("V5 TRUSTED_HOPS walks back from the last entry; more hops than entries is unresolved", () => {
    const headers = { "x-forwarded-for": "1.1.1.1, 198.51.100.9, 203.0.113.7" };
    expect(clientIp(headers, 1)).toBe("198.51.100.9");
    expect(clientIp(headers, 2)).toBe("1.1.1.1");
    // A misconfigured TRUSTED_HOPS is unresolved, not the front end's address.
    expect(clientIp(headers, 3)).toBeNull();
  });

  test("V5 the header's values are normalized: port, brackets, case and the IPv6 /64 all apply", () => {
    expect(clientIp({ "x-forwarded-for": "203.0.113.7:5555" }, 0)).toBe("203.0.113.7");
    expect(clientIp({ "x-forwarded-for": "[2001:DB8:1:2::9]:443" }, 0)).toBe("2001:db8:1:2::");
  });

  test("V5 an array header (as some proxies send) is read the same way", () => {
    expect(clientIp({ "x-forwarded-for": ["1.1.1.1", "203.0.113.7"] }, 0)).toBe("203.0.113.7");
  });

  test("V5 an unparseable last entry is null rather than the raw string", () => {
    expect(clientIp({ "x-forwarded-for": "garbage" }, 0)).toBeNull();
  });

  test("V5 TRUSTED_HOPS is a param whose default is 0", () => {
    expect(TRUSTED_HOPS.name).toBe("TRUSTED_HOPS");
    expect(TRUSTED_HOPS.value()).toBe(0);
  });
});
