/** Match the IP and optional port forms accepted by Rust's PrinterAddress.
 * No DNS requests or network probes during validation. */
export function validAddress(value: string): boolean {
  value = value.trim();
  let host = value;
  let port: string | undefined;
  let scoped = false;
  if (value.startsWith("[")) {
    const match = /^\[([^\]]+)\]:(\d+)$/.exec(value);
    if (!match) return false;
    [, host, port] = match;
    scoped = true;
  } else if ((value.match(/:/g) ?? []).length === 1) {
    const parts = value.split(":");
    [host, port] = parts;
  }
  if (port !== undefined && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) return false;
  if (host.includes(":")) {
    if (host.includes("%")) {
      if (!scoped || !/%\d+$/.test(host)) return false;
      host = host.slice(0, host.indexOf("%"));
    }
    try {
      const normalized = new URL(`http://[${host}]/`).hostname.slice(1, -1);
      return normalized !== "::" && !normalized.startsWith("ff");
    } catch { return false; }
  }
  if (scoped) return false;
  const octets = host.split(".");
  if (octets.length !== 4 || octets.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) return false;
  const first = Number(octets[0]);
  return host !== "0.0.0.0" && host !== "255.255.255.255" && !(first >= 224 && first <= 239);
}
