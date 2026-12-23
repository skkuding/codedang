module "database_security_groups" {
  source = "./modules/security-group"

  security_groups = {
    sg_db = {
      name        = "Codedang-SG-DB"
      tags_name   = "Codedang-SG-DB"
      description = "Allow DB inbound traffic"
      vpc_id      = aws_vpc.main.id
      # The database is publicly accessible because every client runs in the
      # on-premises cluster. Only the production nodes may connect.
      ingress = [
        {
          description = "PostgreSQL from production cluster nodes"
          from_port   = var.postgres_port
          to_port     = var.postgres_port
          protocol    = "tcp"
          cidr_blocks = [for ip in module.cluster_nodes.production_node_ips : "${ip}/32"]
        }
      ]
    }
  }
}
