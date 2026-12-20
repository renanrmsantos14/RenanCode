import { describe, expect, it } from "@effect/vitest";

import { magicPacket, wakeTargetOf } from "./WakeOnLan.ts";

describe("WakeOnLan", () => {
  it("lists LAN cards with their broadcasts and skips loopback, virtual and IPv6 entries", () => {
    const entry = (address: string, netmask: string, mac: string, family = "IPv4") => ({
      address,
      netmask,
      mac,
      family,
      internal: address === "127.0.0.1",
      cidr: null,
    });
    const target = wakeTargetOf(
      {
        lo: [entry("127.0.0.1", "255.0.0.0", "00:00:00:00:00:00")],
        enp3s0: [
          entry("192.168.15.20", "255.255.255.0", "AA:BB:CC:DD:EE:FF"),
          entry("fe80::1", "ffff:ffff:ffff:ffff::", "AA:BB:CC:DD:EE:FF", "IPv6"),
        ],
        docker0: [entry("172.17.0.1", "255.255.0.0", "02:42:00:00:00:01")],
        tailscale0: [entry("100.84.175.118", "255.255.255.255", "00:00:00:00:00:00")],
      } as never,
      "linux",
    );
    expect(target).toEqual({ macs: ["aa:bb:cc:dd:ee:ff"], broadcasts: ["192.168.15.255"] });
    expect(
      wakeTargetOf(
        { lo: [entry("127.0.0.1", "255.0.0.0", "00:00:00:00:00:00")] } as never,
        "linux",
      ),
    ).toBe(undefined);
  });

  it("builds a 102-byte magic packet: six 0xff then the MAC sixteen times", () => {
    const packet = magicPacket("aa:bb:cc:dd:ee:ff");
    expect(packet.length).toBe(102);
    expect(packet.subarray(0, 6).toString("hex")).toBe("ffffffffffff");
    expect(packet.subarray(96).toString("hex")).toBe("aabbccddeeff");
  });
});
