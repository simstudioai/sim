#!/bin/bash
# sandbox-node-eks-al2023.sh
#
# When to use: EC2 user data for a dedicated node group that runs Sim's Kubernetes
# sandboxes under gVisor, on EKS with the VPC CNI, kube-proxy, IPv4 pods, and x86_64
# Amazon Linux 2023 nodes. Use it where Nitro Sandboxes are unavailable, such as AWS GovCloud (US).
#
# The VPC CNI applies a pod's NetworkPolicy seconds after the pod starts, and can briefly
# drop it later (aws/aws-network-policy-agent#803). This script therefore filters pod
# traffic in the node's own firewall, from the first packet. It registers gVisor only
# after the firewall is loaded, so sandboxes cannot start on a node without it.
#
# The rules apply to EVERY pod on the node that does not use the host network. Such a pod
# reaches only Services on port 53 (cluster DNS) and public IPv4 addresses, and accepts
# only TCP 49983 and 49984 from the VPC. Taint the node group so that only sandboxes and
# host-network DaemonSets run there. NodeLocal DNSCache is not supported on these nodes.
# Keep firewalld and nftables.service disabled: both flush rules they do not own.
#
# The launch template must also require IMDSv2 with a hop limit of 1. Managed node groups
# need this script wrapped as MIME multi-part user data; see the AWS GovCloud section of
# https://docs.sim.ai/platform/self-hosting/reference-architectures
set -euo pipefail

GVISOR_RELEASE=20261123.2
# sha512 of that release's x86_64 gvisor.tar.bz2. Update both together.
GVISOR_SHA512=bd0c27a0ad9489d5df82bce740512311db01755e2bc5be66564bbdf8febddf8eec46881a1d02fc79f7b2d167b6a320dc7596259df4d20f2e8dcf36db2273e967
# Other private ranges reachable from the VPC that RFC 1918 does not cover, comma-separated.
EXTRA_BLOCKED_CIDRS=""

imds() {
  local token
  token=$(curl -fsS -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' http://169.254.169.254/latest/api/token)
  curl -fsS -H "X-aws-ec2-metadata-token: $token" "http://169.254.169.254/latest/meta-data/$1"
}
mac=$(imds mac)
vpc_cidrs=$(imds "network/interfaces/macs/$mac/vpc-ipv4-cidr-blocks" | paste -sd, -)
[ -n "$vpc_cidrs" ]

nic=$(ip -4 route show default | awk '{ print $5; exit }')
case "$nic" in
  ens* | enp* | eth*) ;;
  *) echo "Unexpected network card name '$nic': add it to the firewall's nics." >&2; exit 1 ;;
esac

install -d -m 0755 /etc/sim-sandbox
cat > /etc/sim-sandbox/firewall.nft <<EOF
# Every other interface is a pod, so a renamed pod interface is still filtered.
define nics = { "ens*", "enp*", "eth*" }

table inet sim_sandbox
delete table inet sim_sandbox
table inet sim_sandbox {
  set vpc { type ipv4_addr; flags interval; auto-merge; elements = { $vpc_cidrs } }
  set blocked {
    type ipv4_addr; flags interval; auto-merge
    elements = {
      0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12,
      192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/3,
      $vpc_cidrs${EXTRA_BLOCKED_CIDRS:+, $EXTRA_BLOCKED_CIDRS}
    }
  }
  chain from_pod {
    ct state invalid drop
    ct direction reply ct state established,related accept
    # Cluster DNS: kube-proxy has already rewritten the Service address to a CoreDNS pod.
    ct status dnat meta l4proto { tcp, udp } ct original proto-dst 53 accept
    oifname != \$nics drop
    meta nfproto ipv6 drop
    ip daddr @blocked drop
    accept
  }
  chain to_pod {
    ct direction reply ct state established,related accept
    ct state related meta l4proto icmp accept
    # The sandbox agent, and the port Sim probes to check that NetworkPolicy blocks it.
    ip saddr @vpc tcp dport { 49983, 49984 } accept
    drop
  }
  chain forward {
    type filter hook forward priority -10; policy accept;
    iifname != \$nics goto from_pod
    oifname != \$nics goto to_pod
  }
  # The node itself: kubelet, NodePorts, the EKS Pod Identity agent.
  chain input {
    type filter hook input priority -10; policy accept;
    iifname "lo" accept
    iifname \$nics accept
    ct direction reply ct state established,related accept
    drop
  }
}
EOF

cat > /etc/systemd/system/sim-sandbox-firewall.service <<'EOF'
[Unit]
Description=Sim sandbox firewall
Before=containerd.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/sim-sandbox/firewall.nft

[Install]
WantedBy=multi-user.target
EOF
install -d /etc/systemd/system/containerd.service.d
cat > /etc/systemd/system/containerd.service.d/10-sim-sandbox-firewall.conf <<'EOF'
[Unit]
Requires=sim-sandbox-firewall.service
After=sim-sandbox-firewall.service
EOF

# Reloads the table if something on the node removes it.
cat > /etc/systemd/system/sim-sandbox-firewall-check.service <<'EOF'
[Unit]
Description=Restore the Sim sandbox firewall if it is missing

[Service]
Type=oneshot
ExecStart=/bin/sh -c '/usr/sbin/nft list table inet sim_sandbox > /dev/null 2>&1 || { echo "firewall table missing, reloading" >&2; exec /usr/sbin/nft -f /etc/sim-sandbox/firewall.nft; }'
EOF
cat > /etc/systemd/system/sim-sandbox-firewall-check.timer <<'EOF'
[Unit]
Description=Check the Sim sandbox firewall

[Timer]
OnBootSec=10
OnUnitActiveSec=10
AccuracySec=1

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now sim-sandbox-firewall.service sim-sandbox-firewall-check.timer
nft list chain inet sim_sandbox from_pod > /dev/null

workdir=$(mktemp -d)
cd "$workdir"
curl -fsSLO "https://storage.googleapis.com/gvisor/releases/release/$GVISOR_RELEASE/x86_64/gvisor.tar.bz2"
echo "$GVISOR_SHA512  gvisor.tar.bz2" | sha512sum -c -
command -v bzip2 > /dev/null || dnf install -y bzip2
tar -xjf gvisor.tar.bz2 -C /usr/local/bin
runsc --version

# Last on purpose: until this exists, a pod that asks for gVisor fails to start here.
install -d /etc/eks/nodeadm.d
cat > /etc/eks/nodeadm.d/10-gvisor.yaml <<'EOF'
apiVersion: node.eks.aws/v1alpha1
kind: NodeConfig
spec:
  containerd:
    config: |
      [plugins."io.containerd.cri.v1.runtime".containerd.runtimes.runsc]
      runtime_type = "io.containerd.runsc.v1"
EOF
