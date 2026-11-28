import { describe, expect, it } from "vitest";
import { validAddress } from "./address";

describe("printer address validation", () => {
  it("accepts short/long IPv4, IPv6, and explicit ports without probing", () => {
    for (const address of ["192.168.1.1", "192.168.1.123", " 192.168.1.50 ", "127.0.0.1:9200", "::1", "2001:db8::1", "[::1]:9100", "[fe80::1%12]:9100"]) {
      expect(validAddress(address), address).toBe(true);
    }
  });
  it("rejects partial, malformed, unspecified, multicast and out-of-range addresses", () => {
    for (const address of ["", "192.168.1.", "192.168.1.256", "192.168.01.2", "0.0.0.0", "224.0.0.1", "255.255.255.255", "printer.local", "https://192.168.1.1", "192.168.1.1:0", "192.168.1.1:65536", "192.168.1.1:", "::", "ff02::1", "fe80::1%en0", "[::1]", "[fe80::1%en0]:9100"]) {
      expect(validAddress(address), address).toBe(false);
    }
  });
});
