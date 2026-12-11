provider "aws" {
  region = "eu-central-1"
}

data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
}

resource "aws_key_pair" "default" {
  key_name   = "infra-lab"
  public_key = var.ssh_public_key
}

data "aws_vpc" "default" {
  default = true
}

resource "aws_security_group" "app_1" {
  name        = "app-1"
  description = "Security group of app-1"
  vpc_id      = data.aws_vpc.default.id
  tags        = { Name = "app-1" }
}

resource "aws_security_group_rule" "app_1_in_1" {
  type              = "ingress"
  security_group_id = aws_security_group.app_1.id
  protocol          = "tcp"
  from_port         = 22
  to_port           = 22
  cidr_blocks       = ["0.0.0.0/0"]
  description       = "SSH (launch wizard default)"
}

resource "aws_security_group_rule" "app_1_in_2" {
  type              = "ingress"
  security_group_id = aws_security_group.app_1.id
  protocol          = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_blocks       = ["0.0.0.0/0"]
  description       = "HTTP"
}

resource "aws_security_group_rule" "app_1_in_3" {
  type              = "ingress"
  security_group_id = aws_security_group.app_1.id
  protocol          = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_blocks       = ["0.0.0.0/0"]
  description       = "HTTPS"
}

resource "aws_security_group_rule" "app_1_egress" {
  type              = "egress"
  security_group_id = aws_security_group.app_1.id
  protocol          = "-1"
  from_port         = 0
  to_port           = 0
  cidr_blocks       = ["0.0.0.0/0"]
}

resource "aws_instance" "app_1" {
  ami                         = data.aws_ami.ubuntu.id
  instance_type               = "t3.medium"
  key_name                    = aws_key_pair.default.key_name
  associate_public_ip_address = true
  vpc_security_group_ids      = [aws_security_group.app_1.id]
  tags                        = { Name = "app-1" }
}
