# Public IPv4 addresses of the on-premises Kubernetes nodes.
#
# The nodes hold these addresses directly, and pods reach the internet through
# node SNAT, so AWS also sees them as the source of cluster traffic. Projects
# that publish DNS records or allow cluster traffic read them from here.
#
# server8 (115.145.172.197) is an experimental host kept outside both clusters.
# Add it only when it joins a cluster.

output "production_node_ips" {
  description = "Public IPv4 addresses of the production cluster nodes"
  value = [
    "115.145.172.194", # server5
    "115.145.172.195", # server6
    "115.145.172.196", # server7
    "115.145.172.198", # server9
  ]
}

output "stage_node_ips" {
  description = "Public IPv4 addresses of the stage cluster nodes"
  value = [
    "115.145.160.238", # server1
    "115.145.160.239", # server2
    "115.145.160.240", # server3
  ]
}
