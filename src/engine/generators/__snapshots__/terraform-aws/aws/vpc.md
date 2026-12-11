# AWS: vpc (10.0.0.0/16)

A reference for the console and the AWS CLI, generated from the model. Check it against what already exists in your account before running anything.

## VPC and subnets

Docs: https://docs.aws.amazon.com/vpc/latest/userguide/what-is-amazon-vpc.html

| Subnet | CIDR | Zone | Route table default route |
| --- | --- | --- | --- |
| public-a | 10.0.1.0/24 | eu-central-1a | 0.0.0.0/0 → internet gateway (public subnet) |
| public-b | 10.0.2.0/24 | eu-central-1b | 0.0.0.0/0 → internet gateway (public subnet) |
| private-a | 10.0.11.0/24 | eu-central-1a | 0.0.0.0/0 → NAT gateway (private subnet with outbound access) |
| private-b | 10.0.12.0/24 | eu-central-1b | 0.0.0.0/0 → NAT gateway (private subnet with outbound access) |

A subnet is "public" only because its route table sends 0.0.0.0/0 to an internet gateway. Internet gateway: attached. NAT gateways: public-a.

## Commands

```sh
set -eu

VPC_ID=$(aws ec2 create-vpc --cidr-block 10.0.0.0/16 --query Vpc.VpcId --output text)
SUBNET_PUBLIC_A=$(aws ec2 create-subnet --vpc-id "$VPC_ID" --cidr-block 10.0.1.0/24 --availability-zone eu-central-1a --query Subnet.SubnetId --output text)
SUBNET_PUBLIC_B=$(aws ec2 create-subnet --vpc-id "$VPC_ID" --cidr-block 10.0.2.0/24 --availability-zone eu-central-1b --query Subnet.SubnetId --output text)
SUBNET_PRIVATE_A=$(aws ec2 create-subnet --vpc-id "$VPC_ID" --cidr-block 10.0.11.0/24 --availability-zone eu-central-1a --query Subnet.SubnetId --output text)
SUBNET_PRIVATE_B=$(aws ec2 create-subnet --vpc-id "$VPC_ID" --cidr-block 10.0.12.0/24 --availability-zone eu-central-1b --query Subnet.SubnetId --output text)

IGW_ID=$(aws ec2 create-internet-gateway --query InternetGateway.InternetGatewayId --output text)
aws ec2 attach-internet-gateway --vpc-id "$VPC_ID" --internet-gateway-id "$IGW_ID"

PUBLIC_ROUTE_TABLE=$(aws ec2 create-route-table --vpc-id "$VPC_ID" --query RouteTable.RouteTableId --output text)
aws ec2 create-route --route-table-id "$PUBLIC_ROUTE_TABLE" --destination-cidr-block 0.0.0.0/0 --gateway-id "$IGW_ID"
aws ec2 associate-route-table --route-table-id "$PUBLIC_ROUTE_TABLE" --subnet-id "$SUBNET_PUBLIC_A"
aws ec2 associate-route-table --route-table-id "$PUBLIC_ROUTE_TABLE" --subnet-id "$SUBNET_PUBLIC_B"

EIP_PUBLIC_A=$(aws ec2 allocate-address --domain vpc --query AllocationId --output text)
NAT_PUBLIC_A=$(aws ec2 create-nat-gateway --subnet-id "$SUBNET_PUBLIC_A" --allocation-id "$EIP_PUBLIC_A" --query NatGateway.NatGatewayId --output text)
aws ec2 wait nat-gateway-available --nat-gateway-ids "$NAT_PUBLIC_A"

PRIVATE_ROUTE_TABLE=$(aws ec2 create-route-table --vpc-id "$VPC_ID" --query RouteTable.RouteTableId --output text)
aws ec2 create-route --route-table-id "$PRIVATE_ROUTE_TABLE" --destination-cidr-block 0.0.0.0/0 --nat-gateway-id "$NAT_PUBLIC_A"
aws ec2 associate-route-table --route-table-id "$PRIVATE_ROUTE_TABLE" --subnet-id "$SUBNET_PRIVATE_A"
aws ec2 associate-route-table --route-table-id "$PRIVATE_ROUTE_TABLE" --subnet-id "$SUBNET_PRIVATE_B"

# Security group of alb
SG_ALB=$(aws ec2 create-security-group --group-name alb --description "Security group of alb" --vpc-id "$VPC_ID" --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id "$SG_ALB" --protocol tcp --port 80 --cidr 0.0.0.0/0
aws ec2 authorize-security-group-ingress --group-id "$SG_ALB" --protocol tcp --port 443 --cidr 0.0.0.0/0

# Security group of rds
SG_RDS=$(aws ec2 create-security-group --group-name rds --description "Security group of rds" --vpc-id "$VPC_ID" --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id "$SG_RDS" --protocol tcp --port 5432 --cidr 10.0.0.0/16

# Security group of app-1
SG_APP_1=$(aws ec2 create-security-group --group-name app-1 --description "Security group of app-1" --vpc-id "$VPC_ID" --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id "$SG_APP_1" --protocol tcp --port 3000 --source-group "$SG_ALB"

# alb: alb-id13.eu-central-1.elb.amazonaws.com
# Set CERTIFICATE_ARN to an ACM certificate for the HTTPS listeners, and INSTANCE_<server> to the instance ids.
ALB_ALB=$(aws elbv2 create-load-balancer --name alb --type application --scheme internet-facing --subnets "$SUBNET_PUBLIC_A" "$SUBNET_PUBLIC_B" --security-groups "$SG_ALB" --query 'LoadBalancers[0].LoadBalancerArn' --output text)
TG_ALB_443=$(aws elbv2 create-target-group --name alb-443 --protocol HTTP --port 3000 --vpc-id "$VPC_ID" --target-type instance --health-check-path /health --query 'TargetGroups[0].TargetGroupArn' --output text)
aws elbv2 register-targets --target-group-arn "$TG_ALB_443" --targets Id="$INSTANCE_APP_1",Port=3000
aws elbv2 create-listener --load-balancer-arn "$ALB_ALB" --protocol HTTPS --port 443 --certificates CertificateArn="$CERTIFICATE_ARN" --default-actions Type=forward,TargetGroupArn="$TG_ALB_443"
aws elbv2 create-listener --load-balancer-arn "$ALB_ALB" --protocol HTTP --port 80 --default-actions 'Type=redirect,RedirectConfig={Protocol=HTTPS,Port=443,StatusCode=HTTP_301}'
TG_ALB_8443=$(aws elbv2 create-target-group --name alb-8443 --protocol HTTP --port 8080 --vpc-id "$VPC_ID" --target-type instance --health-check-path / --query 'TargetGroups[0].TargetGroupArn' --output text)
aws elbv2 register-targets --target-group-arn "$TG_ALB_8443" --targets Id="$INSTANCE_BASTION",Port=8080
aws elbv2 create-listener --load-balancer-arn "$ALB_ALB" --protocol HTTPS --port 8443 --certificates CertificateArn="$CERTIFICATE_ARN" --default-actions Type=forward,TargetGroupArn="$TG_ALB_8443"
TG_ALB_9000=$(aws elbv2 create-target-group --name alb-9000 --protocol HTTP --port 80 --vpc-id "$VPC_ID" --target-type instance --health-check-path / --query 'TargetGroups[0].TargetGroupArn' --output text)
aws elbv2 create-listener --load-balancer-arn "$ALB_ALB" --protocol HTTP --port 9000 --default-actions Type=forward,TargetGroupArn="$TG_ALB_9000"

# rds: rds.id17.eu-central-1.rds.amazonaws.com (publicly accessible: no)
# Set DB_PASSWORD first; the endpoint is printed by describe-db-instances once the instance is available.
aws rds create-db-subnet-group --db-subnet-group-name rds --db-subnet-group-description "Subnets of rds" --subnet-ids "$SUBNET_PRIVATE_A" "$SUBNET_PRIVATE_B"
aws rds create-db-instance --db-instance-identifier rds --db-instance-class db.t3.medium --engine mysql --engine-version 17 --master-username app --master-user-password "$DB_PASSWORD" --allocated-storage 20 --db-subnet-group-name rds --vpc-security-group-ids "$SG_RDS" --no-publicly-accessible
```

## Load balancers

Docs: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/introduction.html

### alb

DNS name: `alb-id13.eu-central-1.elb.amazonaws.com`

- HTTPS :443, certificate app.example.com: forwards to app-1:3000, health check /health
- HTTP :80: redirects to HTTPS (301)
- HTTPS :8443, certificate missing: forwards to bastion:8080, health check /
- HTTP :9000: forwards to an empty target group (503), health check /

## Managed databases

Docs: https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_VPC.WorkingWithRDSInstanceinaVPC.html

RDS runs the database engine for you. There is no SSH, no Docker and no ufw: the services on it are not in any compose file, and clients connect to the endpoint name.

- rds: `rds.id17.eu-central-1.rds.amazonaws.com` runs postgres; reachable only from inside the VPC
