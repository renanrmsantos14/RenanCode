import * as NodeDgram from "node:dgram";
import type * as NodeOS from "node:os";

import type { WakeOnLanTarget } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";

import { isVirtualInterface } from "../environment/virtualInterfaces.ts";

type NetworkInterfacesMap = ReturnType<typeof NodeOS.networkInterfaces>;

const NO_MAC = "00:00:00:00:00:00";
const WAKE_PORTS = [9, 7] as const;

const ipv4ToInt = (address: string) =>
  address.split(".").reduce((value, part) => (value << 8) + Number(part), 0) >>> 0;
const intToIpv4 = (value: number) =>
  [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join(".");

/** This machine's LAN cards and the broadcast address of each one's IPv4 network. */
export const wakeTargetOf = (
  interfaces: NetworkInterfacesMap,
  platform: NodeJS.Platform,
): WakeOnLanTarget | undefined => {
  const macs = new Set<string>();
  const broadcasts = new Set<string>();
  for (const [name, entries] of Object.entries(interfaces)) {
    // Container and VM bridges never carry a wake packet to this machine; VPN tunnels have no MAC.
    if (isVirtualInterface(name, platform)) continue;
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4" || entry.mac === NO_MAC) continue;
      macs.add(entry.mac.toLowerCase());
      const address = ipv4ToInt(entry.address);
      const mask = ipv4ToInt(entry.netmask);
      broadcasts.add(intToIpv4((address & mask) | (~mask >>> 0)));
    }
  }
  return macs.size === 0 ? undefined : { macs: [...macs], broadcasts: [...broadcasts] };
};

/** Six 0xff bytes, then the MAC sixteen times. */
export const magicPacket = (mac: string) => {
  const bytes = Buffer.from(mac.replaceAll(":", ""), "hex");
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => bytes)]);
};

/**
 * Sends a magic packet for every card to every broadcast the target listed, and to the limited
 * broadcast, which reaches the LAN this machine is on when the target's network numbers changed.
 */
export const sendWakePackets = (target: WakeOnLanTarget) =>
  Effect.acquireUseRelease(
    Effect.callback<NodeDgram.Socket, Error>((resume) => {
      const socket = NodeDgram.createSocket("udp4");
      // Stays attached: a socket error with no listener would crash the server.
      socket.on("error", (error) => {
        socket.close();
        resume(Effect.fail(error));
      });
      socket.bind(() => {
        socket.setBroadcast(true);
        resume(Effect.succeed(socket));
      });
    }),
    (socket) => {
      const addresses = [...new Set([...target.broadcasts, "255.255.255.255"])];
      const sends = target.macs.flatMap((mac) => {
        const packet = magicPacket(mac);
        return addresses.flatMap((address) =>
          WAKE_PORTS.map((port) => ({ packet, address, port })),
        );
      });
      return Effect.forEach(sends, ({ packet, address, port }) =>
        Effect.callback<boolean>((resume) => {
          socket.send(packet, port, address, (error) => resume(Effect.succeed(!error)));
        }),
      ).pipe(Effect.map((sent) => sent.filter(Boolean).length));
    },
    (socket) => Effect.sync(() => socket.close()),
  );
