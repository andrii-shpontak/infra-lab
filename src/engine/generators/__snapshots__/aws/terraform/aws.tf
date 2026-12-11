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

resource "aws_vpc" "vpc" {
  cidr_block           = "10.0.0.0/16"
  enable_dns_hostnames = true
  tags                 = { Name = "vpc" }
}

resource "aws_subnet" "vpc_public_a" {
  vpc_id                  = aws_vpc.vpc.id
  cidr_block              = "10.0.1.0/24"
  availability_zone       = "eu-central-1a"
  map_public_ip_on_launch = true
  tags                    = { Name = "public-a" }
}

resource "aws_subnet" "vpc_public_b" {
  vpc_id                  = aws_vpc.vpc.id
  cidr_block              = "10.0.2.0/24"
  availability_zone       = "eu-central-1b"
  map_public_ip_on_launch = true
  tags                    = { Name = "public-b" }
}

resource "aws_subnet" "vpc_private_a" {
  vpc_id                  = aws_vpc.vpc.id
  cidr_block              = "10.0.11.0/24"
  availability_zone       = "eu-central-1a"
  map_public_ip_on_launch = false
  tags                    = { Name = "private-a" }
}

resource "aws_subnet" "vpc_private_b" {
  vpc_id                  = aws_vpc.vpc.id
  cidr_block              = "10.0.12.0/24"
  availability_zone       = "eu-central-1b"
  map_public_ip_on_launch = false
  tags                    = { Name = "private-b" }
}

resource "aws_internet_gateway" "vpc" {
  vpc_id = aws_vpc.vpc.id
  tags   = { Name = "vpc" }
}

resource "aws_eip" "vpc_public_a" {
  domain = "vpc"
  tags   = { Name = "vpc-public-a" }
}

resource "aws_nat_gateway" "vpc_public_a" {
  allocation_id = aws_eip.vpc_public_a.id
  subnet_id     = aws_subnet.vpc_public_a.id
  tags          = { Name = "vpc-public-a" }
  depends_on    = [aws_internet_gateway.vpc]
}

resource "aws_route_table" "vpc_public" {
  vpc_id = aws_vpc.vpc.id
  tags   = { Name = "vpc-public" }

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.vpc.id
  }
}

resource "aws_route_table_association" "vpc_public_a" {
  subnet_id      = aws_subnet.vpc_public_a.id
  route_table_id = aws_route_table.vpc_public.id
}

resource "aws_route_table_association" "vpc_public_b" {
  subnet_id      = aws_subnet.vpc_public_b.id
  route_table_id = aws_route_table.vpc_public.id
}

resource "aws_route_table" "vpc_nat_public_a" {
  vpc_id = aws_vpc.vpc.id
  tags   = { Name = "vpc-via-public-a" }

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.vpc_public_a.id
  }
}

resource "aws_route_table_association" "vpc_private_a" {
  subnet_id      = aws_subnet.vpc_private_a.id
  route_table_id = aws_route_table.vpc_nat_public_a.id
}

resource "aws_route_table_association" "vpc_private_b" {
  subnet_id      = aws_subnet.vpc_private_b.id
  route_table_id = aws_route_table.vpc_nat_public_a.id
}

resource "aws_security_group" "app_1" {
  name        = "app-1"
  description = "Security group of app-1"
  vpc_id      = aws_vpc.vpc.id
  tags        = { Name = "app-1" }
}

resource "aws_security_group_rule" "app_1_in_1" {
  type                     = "ingress"
  security_group_id        = aws_security_group.app_1.id
  protocol                 = "tcp"
  from_port                = 3000
  to_port                  = 3000
  source_security_group_id = aws_security_group.alb.id
  description              = "App from the load balancer"
}

resource "aws_security_group_rule" "app_1_egress" {
  type              = "egress"
  security_group_id = aws_security_group.app_1.id
  protocol          = "-1"
  from_port         = 0
  to_port           = 0
  cidr_blocks       = ["0.0.0.0/0"]
}

resource "aws_security_group" "alb" {
  name        = "alb"
  description = "Security group of alb"
  vpc_id      = aws_vpc.vpc.id
  tags        = { Name = "alb" }
}

resource "aws_security_group_rule" "alb_in_1" {
  type              = "ingress"
  security_group_id = aws_security_group.alb.id
  protocol          = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_blocks       = ["0.0.0.0/0"]
  description       = "HTTP"
}

resource "aws_security_group_rule" "alb_in_2" {
  type              = "ingress"
  security_group_id = aws_security_group.alb.id
  protocol          = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_blocks       = ["0.0.0.0/0"]
  description       = "HTTPS"
}

resource "aws_security_group_rule" "alb_egress" {
  type              = "egress"
  security_group_id = aws_security_group.alb.id
  protocol          = "-1"
  from_port         = 0
  to_port           = 0
  cidr_blocks       = ["0.0.0.0/0"]
}

resource "aws_security_group" "rds" {
  name        = "rds"
  description = "Security group of rds"
  vpc_id      = aws_vpc.vpc.id
  tags        = { Name = "rds" }
}

resource "aws_security_group_rule" "rds_in_1" {
  type              = "ingress"
  security_group_id = aws_security_group.rds.id
  protocol          = "tcp"
  from_port         = 5432
  to_port           = 5432
  cidr_blocks       = ["10.0.0.0/16"]
  description       = "Database from inside the VPC"
}

resource "aws_security_group_rule" "rds_egress" {
  type              = "egress"
  security_group_id = aws_security_group.rds.id
  protocol          = "-1"
  from_port         = 0
  to_port           = 0
  cidr_blocks       = ["0.0.0.0/0"]
}

resource "aws_instance" "app_1" {
  ami                         = data.aws_ami.ubuntu.id
  instance_type               = "t3.medium"
  key_name                    = aws_key_pair.default.key_name
  subnet_id                   = aws_subnet.vpc_private_a.id
  private_ip                  = "10.0.11.2"
  associate_public_ip_address = false
  vpc_security_group_ids      = [aws_security_group.app_1.id]
  tags                        = { Name = "app-1" }
}

resource "aws_lb" "alb" {
  name               = "alb"
  load_balancer_type = "application"
  internal           = false
  subnets            = [aws_subnet.vpc_public_a.id, aws_subnet.vpc_public_b.id]
  security_groups    = [aws_security_group.alb.id]
}

resource "aws_lb_target_group" "alb_443" {
  name        = "alb-443"
  port        = 3000
  protocol    = "HTTP"
  target_type = "instance"
  vpc_id      = aws_vpc.vpc.id

  health_check {
    path = "/health"
  }
}

resource "aws_lb_target_group_attachment" "alb_443_app_1" {
  target_group_arn = aws_lb_target_group.alb_443.arn
  target_id        = aws_instance.app_1.id
  port             = 3000
}

data "aws_acm_certificate" "alb_443" {
  domain      = "app.example.com"
  statuses    = ["ISSUED"]
  most_recent = true
}

resource "aws_lb_listener" "alb_443" {
  load_balancer_arn = aws_lb.alb.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = data.aws_acm_certificate.alb_443.arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.alb_443.arn
  }
}

resource "aws_db_subnet_group" "rds" {
  name       = "rds"
  subnet_ids = [aws_subnet.vpc_private_a.id, aws_subnet.vpc_private_b.id]
}

resource "aws_db_instance" "rds" {
  identifier                  = "rds"
  engine                      = "postgres"
  engine_version              = "17"
  instance_class              = "db.t3.medium"
  allocated_storage           = 10
  storage_encrypted           = true
  username                    = "app"
  manage_master_user_password = true
  db_subnet_group_name        = aws_db_subnet_group.rds.name
  vpc_security_group_ids      = [aws_security_group.rds.id]
  publicly_accessible         = false
  skip_final_snapshot         = true
}
