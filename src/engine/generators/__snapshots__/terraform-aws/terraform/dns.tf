resource "aws_route53_zone" "example_com" {
  name = "example.com"
}

resource "aws_route53_record" "example_com_app_cname" {
  zone_id = aws_route53_zone.example_com.zone_id
  name    = "app.example.com"
  type    = "CNAME"
  ttl     = 300
  records = [aws_lb.alb.dns_name]
}
