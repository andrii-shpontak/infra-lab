variable "alb_8443_certificate_arn" {
  description = "ARN of the ACM certificate for alb:8443"
  type        = string
}

variable "ssh_public_key" {
  description = "Public SSH key that is allowed to log in to the servers"
  type        = string
}
