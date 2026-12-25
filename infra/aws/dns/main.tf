terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 5.100.0"
    }
  }

  backend "s3" {
    bucket         = "codedang-tf-state"
    key            = "terraform/dns.tfstate"
    region         = "ap-northeast-2"
    encrypt        = true
    dynamodb_table = "terraform-state-lock"
  }
}

provider "aws" {
  region = "ap-northeast-2"
}

data "aws_route53_zone" "codedang" {
  name = "codedang.com"
}

# The active codedang.com zone belongs here with the records that depend on it.
resource "aws_route53_zone" "codedang" {
  name = "codedang.com"

  lifecycle {
    prevent_destroy = true
  }
}

import {
  to = aws_route53_zone.codedang
  id = "Z02931601ELG5RAXUQ69W"
}

data "terraform_remote_state" "storage" {
  backend = "s3"
  config = {
    bucket = "codedang-tf-state"
    key    = "terraform/db.tfstate"
    region = "ap-northeast-2"
  }
}

module "cluster_nodes" {
  source = "../modules/cluster-nodes"
}

locals {
  stage_cluster_ip = module.cluster_nodes.stage_node_ips
  prod_cluster_ip  = module.cluster_nodes.production_node_ips
}
