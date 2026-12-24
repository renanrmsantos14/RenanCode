/**
 * Container, VM, Kubernetes and hotspot networks reach only this machine's guests. Docker bridges are
 * `br-` plus 12 hex digits; host bridges such as `br0`, `br-lan` or Proxmox's `vmbr0` carry the LAN.
 * Windows hotspot adapters are named `Local Area Connection* 2`, with the asterisk in every language.
 */
const VIRTUAL_INTERFACE =
  /^(docker|br-[0-9a-f]{12}$|veth|virbr|vmnet|vboxnet|vEthernet|podman|cni|flannel|cali|tunl|kube-ipvs|lxcbr|lxdbr|bridge[1-9]\d\d)|\* \d+$/;

// VirtualBox and VMware host-only adapters on Windows. Their names are mutable; Linux bridges can inherit these MACs.
export const WINDOWS_HOST_ADAPTER_MAC = /^(0a:00:27|00:50:56:c0:00):/i;

/**
 * systemd-nspawn's `ve-*`/`vz-*` and NixOS containers' `vb-*` name host-side
 * veths after the machine. Windows aliases are user-renameable, so these
 * prefixes only apply to Linux interface discovery.
 */
const LINUX_CONTAINER_INTERFACE = /^(ve-|vb-|vz-)/;

export const isVirtualInterface = (name: string, platform: NodeJS.Platform): boolean =>
  VIRTUAL_INTERFACE.test(name) || (platform === "linux" && LINUX_CONTAINER_INTERFACE.test(name));
